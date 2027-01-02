import { spawnSync } from 'node:child_process';

/** The host is part of the name, so GH_HOST can't send a secret elsewhere. */
export const ghRepo = (repo: string): string => `github.com/${repo}`;

function ghSet(args: string[], input: string, bin = 'gh'): void {
  const r = spawnSync(bin, args, { input, encoding: 'utf8' });
  if (r.status === 0 && !r.error) return;
  // A gh that stops before reading its input also causes EPIPE here: its own
  // message comes first.
  const why = r.stderr?.trim() || r.error?.message || 'unknown error';
  throw new Error(`gh ${args.slice(0, 3).join(' ')}: ${why}`);
}

/** The value goes through stdin, never through the process arguments. */
export function setSecret(
  repo: string,
  name: string,
  value: string,
  ghBin?: string,
): void {
  ghSet(['secret', 'set', name, '--repo', ghRepo(repo)], value, ghBin);
}

export function setVariable(
  repo: string,
  name: string,
  value: string,
  ghBin?: string,
): void {
  ghSet(
    ['variable', 'set', name, '--repo', ghRepo(repo), '--body', value],
    '',
    ghBin,
  );
}
