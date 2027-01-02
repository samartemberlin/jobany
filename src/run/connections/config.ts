import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ConfigError, loadConfig, loadSettings } from '../../config/load.ts';

/** `lines` is what the user should know about the config; `ok` is false if it is broken. */
export type ConfigState = { boardId: string; ok: boolean; lines: string[] };

/** The prompts are about a person, and their errors can quote them. */
export function describe(e: ConfigError): string[] {
  if (!e.file.startsWith('prompts/'))
    return e.message.split('\n').map((line) => `config/${line}`);
  const place = e.line === null ? e.file : `${e.file}:${e.line}`;
  return [
    `config/${place}: this needs fixing. Details aren't shown here, because they can be personal.`,
  ];
}

export function readConfig(dir: string): ConfigState {
  if (!existsSync(join(dir, 'settings.yml')))
    return {
      boardId: '',
      ok: true,
      lines: ['there is no config/settings.yml yet, so no board was checked.'],
    };

  let boardId: string | null = null;
  const lines: string[] = [];
  try {
    boardId = loadSettings(dir).board_id.trim();
    loadConfig(dir);
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    lines.push(...describe(e));
  }
  const ok = lines.length === 0;
  if (boardId === null)
    lines.push('no board was checked, because config/settings.yml is broken.');
  else if (!boardId)
    lines.push(
      'board_id in config/settings.yml is empty, so no board was checked.',
    );
  return { boardId: boardId ?? '', ok, lines };
}
