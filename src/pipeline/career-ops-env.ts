// career-ops is third-party code, and fetch-jd.mjs reads untrusted pages: it gets no Trello, model or other secret,
// only what it needs to run, and memory settings if the host sets them.
const PASSED_ENV = ['PATH', 'HOME', 'LANG', 'NODE_OPTIONS', 'MALLOC_ARENA_MAX'];

export type ParentEnv = Record<string, string | undefined>;

export function careerOpsEnv(
  parent: ParentEnv,
  extra: Record<string, string> = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of PASSED_ENV) {
    const v = parent[name];
    if (v !== undefined) env[name] = v;
  }
  return { ...env, ...extra };
}
