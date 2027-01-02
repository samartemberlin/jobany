import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ServerContext } from './server.ts';
import { withLocalServer } from './server.ts';

// The fragment is never sent to the server; this page extracts it with JS.
// The nonce in the path prevents other pages from planting their own token.
// Origin header on every POST is automatically set by the browser.
// The hash is read into a variable first: replaceState clears it.
// Risk: the fragment is briefly visible before replaceState clears it.
function callbackPage(origin: string, nonce: string): string {
  const send = `'${origin}/trello/${nonce}/receive'`;
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>Jobany – Trello sign-in</title></head>
<body><p id="s">Completing Trello sign-in…</p><script>
(function(){
'use strict';
var h=location.hash.slice(1);
history.replaceState(null,'','/');
var p={};
function d(t){try{return decodeURIComponent(t);}catch(e){return t;}}
h.split('&').forEach(function(e){var eq=e.indexOf('=');if(eq>=0)p[d(e.slice(0,eq))]=d(e.slice(eq+1));});
var s=document.getElementById('s');
function send(body){fetch(${send},{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}).then(function(r){return r.json();}).then(function(j){if(body.token)s.textContent=j.status==='ok'?'Token received. Return to the terminal.':'Error: '+j.status;}).catch(function(){if(body.token)s.textContent='Error sending token.';});}
if(p.error){s.textContent='Trello sign-in refused: '+p.error;send({error:p.error});return;}
if(!p.token){s.textContent='No token received.';send({error:'no token'});return;}
send({token:p.token});
})();
</script></body></html>`;
}

export type TrelloOpts = {
  key: string;
  open: (url: string) => void;
  port?: number;
  timeoutMs?: number;
  validateEndpoint?: string;
};

export async function signInTrello(
  o: TrelloOpts,
): Promise<{ token: string; account: string }> {
  const timeoutMs = o.timeoutMs ?? 5 * 60 * 1000;
  const validateEndpoint =
    o.validateEndpoint ?? 'https://api.trello.com/1/members/me?fields=username';
  const nonce = randomBytes(32).toString('hex');

  const token = await withLocalServer<string>({
    port: o.port,
    timeoutMs,
    timeoutMessage:
      'Timed out waiting for Trello sign-in (5 minutes). Try again.',
    onListening(port) {
      const origin = `http://127.0.0.1:${port}`;
      const returnUrl = `${origin}/trello/${nonce}`;
      const authorizeUrl = new URL('https://trello.com/1/authorize');
      for (const [k, v] of Object.entries({
        key: o.key,
        expiration: 'never',
        scope: 'read,write',
        response_type: 'token',
        name: 'Jobany',
        return_url: returnUrl,
        callback_method: 'fragment',
      })) {
        authorizeUrl.searchParams.set(k, v);
      }
      o.open(authorizeUrl.toString());
    },
    handler(
      url: URL,
      req: IncomingMessage,
      res: ServerResponse,
      ctx: ServerContext<string>,
    ) {
      const origin = `http://127.0.0.1:${ctx.port}`;
      const callbackPath = `/trello/${nonce}`;
      const receivePath = `/trello/${nonce}/receive`;

      const reply = (status: number, body?: string) => {
        res
          .writeHead(status, body ? { 'Content-Type': 'application/json' } : {})
          .end(body ?? '');
      };

      if (req.method === 'GET' && url.pathname === callbackPath) {
        res
          .writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
          })
          .end(callbackPage(origin, nonce));
        return;
      }

      if (req.method === 'POST' && url.pathname === receivePath) {
        if (req.headers.origin !== origin) {
          reply(403);
          return;
        }

        let body = '';
        let truncated = false;
        req.on('data', (chunk: Buffer) => {
          if (body.length + chunk.length > 10_240) truncated = true;
          else body += chunk;
        });
        req.on('end', () => {
          if (truncated) {
            reply(400, JSON.stringify({ status: 'error' }));
            ctx.reject(new Error('Trello sign-in refused.'));
            return;
          }
          type Payload = { token?: unknown; error?: unknown };
          let payload: Payload;
          try {
            const parsed: unknown = JSON.parse(body);
            if (
              parsed === null ||
              typeof parsed !== 'object' ||
              Array.isArray(parsed)
            ) {
              throw new Error('not an object');
            }
            payload = parsed as Payload;
          } catch {
            reply(400, JSON.stringify({ status: 'error' }));
            ctx.reject(new Error('Trello sign-in refused.'));
            return;
          }

          if (payload.error) {
            reply(200, JSON.stringify({ status: 'ok' }));
            ctx.reject(new Error('Trello sign-in refused.'));
            return;
          }
          if (typeof payload.token !== 'string' || !payload.token) {
            reply(400, JSON.stringify({ status: 'error' }));
            ctx.reject(new Error('Trello sign-in refused.'));
            return;
          }
          reply(200, JSON.stringify({ status: 'ok' }));
          ctx.resolve(payload.token);
        });
        return;
      }

      reply(404);
    },
  });

  // The token must not appear in the request URL.
  const v = await fetch(validateEndpoint, {
    headers: {
      Authorization: `OAuth oauth_consumer_key="${o.key}", oauth_token="${token}"`,
    },
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);

  if (!v?.ok) {
    await v?.body?.cancel();
    throw new Error('Trello token validation failed. Try signing in again.');
  }

  const me = await v.json().catch(() => null);
  if (typeof me?.username !== 'string') {
    throw new Error('Trello token validation failed. Try signing in again.');
  }
  return { token, account: me.username };
}
