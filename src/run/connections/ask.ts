/** `status` is null if there was no answer; `body` is null if it isn't JSON. */
export type Answer = { status: number | null; body: unknown };

/** A 403 with a web page comes from a firewall on the way, not from the service. */
export const isRefusal = ({ status, body }: Answer): boolean =>
  status === 401 || (status === 403 && body !== null);

export type Ask = (url: string, init?: RequestInit) => Promise<Answer>;

/** Never throws: an error of fetch can quote a header, and so a key. */
export function askWith(fetchImpl: typeof fetch, timeoutMs = 20_000): Ask {
  return async (url, init) => {
    let status: number | null = null;
    try {
      const res = await fetchImpl(url, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
      status = res.status;
      return { status, body: await res.json() };
    } catch {
      return { status, body: null };
    }
  };
}
