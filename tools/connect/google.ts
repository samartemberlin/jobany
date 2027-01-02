import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ServerContext } from './server.ts';
import { withLocalServer } from './server.ts';

export const GOOGLE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const CALLBACK_PATH = '/google/callback';

export type GoogleOpts = {
  clientId: string;
  clientSecret: string;
  open: (url: string) => void;
  port?: number;
  timeoutMs?: number;
  tokenEndpoint?: string;
  validateEndpoint?: string;
};

export async function signInGoogle(
  o: GoogleOpts,
): Promise<{ refreshToken: string; account: string }> {
  const timeoutMs = o.timeoutMs ?? 5 * 60 * 1000;
  const tokenEndpoint =
    o.tokenEndpoint ?? 'https://oauth2.googleapis.com/token';
  const validateEndpoint =
    o.validateEndpoint ??
    'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)';

  const verifier = randomBytes(48).toString('base64url');
  const state = randomBytes(16).toString('hex');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  let redirectUri = '';

  const code = await withLocalServer<string>({
    port: o.port,
    timeoutMs,
    timeoutMessage:
      'Timed out waiting for Google sign-in (5 minutes). Try again.',
    onListening(port) {
      redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`;
      const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      for (const [k, v] of Object.entries({
        client_id: o.clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: GOOGLE_SCOPE,
        access_type: 'offline',
        prompt: 'consent select_account',
        state,
        code_challenge_method: 'S256',
        code_challenge: challenge,
      })) {
        authUrl.searchParams.set(k, v);
      }
      o.open(authUrl.toString());
    },
    handler(
      url: URL,
      req: IncomingMessage,
      res: ServerResponse,
      ctx: ServerContext<string>,
    ) {
      if (req.method !== 'GET' || url.pathname !== CALLBACK_PATH) {
        res.writeHead(404).end();
        return;
      }
      if (url.searchParams.get('state') !== state) {
        res.writeHead(400).end();
        return;
      }
      const error = url.searchParams.get('error');
      if (error) {
        res
          .writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
          .end('Google sign-in refused. You can close this tab.');
        ctx.reject(new Error('Google sign-in refused.'));
        return;
      }
      const authCode = url.searchParams.get('code');
      if (!authCode) {
        res.writeHead(400).end();
        return;
      }
      res
        .writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
        .end('Signed in to Google. You can close this tab.');
      ctx.resolve(authCode);
    },
  });

  function postToken(params: Record<string, string>): Promise<Response | null> {
    return fetch(tokenEndpoint, {
      method: 'POST',
      body: new URLSearchParams(params),
      signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
  }

  // Exchange authorization code for tokens (PKCE).
  const r = await postToken({
    code,
    client_id: o.clientId,
    client_secret: o.clientSecret,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
    code_verifier: verifier,
  });

  if (!r?.ok) {
    await r?.body?.cancel();
    throw new Error('Google token exchange failed. Try signing in again.');
  }

  type TokenResp = {
    access_token?: string;
    refresh_token?: string;
    scope?: string;
  };
  let j: TokenResp;
  try {
    j = (await r.json()) as TokenResp;
  } catch {
    throw new Error('Google token exchange failed. Try signing in again.');
  }

  if (!j.refresh_token) {
    throw new Error(
      'Google sign-in: no refresh token received. The app may not have offline access enabled.',
    );
  }

  // Exact scope comparison.
  const grantedScopes = new Set((j.scope ?? '').split(/\s+/).filter(Boolean));
  if (!grantedScopes.has(GOOGLE_SCOPE)) {
    throw new Error(
      'Google sign-in: the required scope was not granted. Try signing in again.',
    );
  }

  // Exchange the refresh token for a fresh access token and validate with it,
  // proving the refresh token itself is usable before we store it.
  const rv = await postToken({
    client_id: o.clientId,
    client_secret: o.clientSecret,
    refresh_token: j.refresh_token,
    grant_type: 'refresh_token',
  });

  if (!rv?.ok) {
    await rv?.body?.cancel();
    throw new Error('Google token validation failed. Try signing in again.');
  }

  type RefreshResp = { access_token?: string };
  let rj: RefreshResp;
  try {
    rj = (await rv.json()) as RefreshResp;
  } catch {
    throw new Error('Google token validation failed. Try signing in again.');
  }

  if (!rj.access_token) {
    throw new Error('Google token validation failed. Try signing in again.');
  }

  const vr = await fetch(validateEndpoint, {
    headers: { Authorization: `Bearer ${rj.access_token}` },
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);

  if (!vr?.ok) {
    await vr?.body?.cancel();
    throw new Error('Google token validation failed. Try signing in again.');
  }

  const about = await vr.json().catch(() => null);
  const account = about?.user?.emailAddress;
  if (typeof account !== 'string') {
    throw new Error('Google token validation failed. Try signing in again.');
  }
  return { refreshToken: j.refresh_token, account };
}
