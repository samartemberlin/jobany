import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/** Fixed port registered with Trello allowed origins and Google redirect URIs. */
export const FIXED_PORT = 43282;

export type ServerContext<T> = {
  readonly port: number;
  resolve(value: T): void;
  reject(err: Error): void;
};

/**
 * Starts an HTTP server on 127.0.0.1, enforces the Host header on every
 * request, fires a timeout, and resolves or rejects when the handler calls
 * ctx.resolve/reject.
 */
export async function withLocalServer<T>(opts: {
  /** 0 = OS-assigned (for tests); omit = FIXED_PORT. */
  port?: number;
  timeoutMs: number;
  timeoutMessage: string;
  onListening(port: number): void;
  handler(
    url: URL,
    req: IncomingMessage,
    res: ServerResponse,
    ctx: ServerContext<T>,
  ): void;
}): Promise<T> {
  const listenPort = opts.port !== undefined ? opts.port : FIXED_PORT;
  const server = createServer();

  await new Promise<void>((res, rej) => {
    server.once('error', (err: NodeJS.ErrnoException) => {
      rej(
        err.code === 'EADDRINUSE'
          ? new Error(
              `Port ${listenPort} is already in use. Close any other connect sessions and try again.`,
            )
          : err,
      );
    });
    server.listen(listenPort, '127.0.0.1', res);
  });

  const actualPort = (server.address() as AddressInfo).port;

  return new Promise<T>((resolve, reject) => {
    const close = () => {
      server.close();
      server.closeAllConnections();
    };

    const timer = setTimeout(() => {
      close();
      reject(new Error(opts.timeoutMessage));
    }, opts.timeoutMs);

    const ctx: ServerContext<T> = {
      port: actualPort,
      resolve(value) {
        clearTimeout(timer);
        close();
        resolve(value);
      },
      reject(err) {
        clearTimeout(timer);
        close();
        reject(err);
      },
    };

    server.on('request', (req: IncomingMessage, res: ServerResponse) => {
      if (req.headers.host !== `127.0.0.1:${actualPort}`) {
        res.writeHead(400).end();
        return;
      }
      let url: URL;
      try {
        // Any page can send an address that doesn't parse, such as `//[`.
        url = new URL(req.url ?? '/', `http://127.0.0.1:${actualPort}`);
      } catch {
        res.writeHead(400).end();
        return;
      }
      opts.handler(url, req, res, ctx);
    });

    opts.onListening(actualPort);
  });
}
