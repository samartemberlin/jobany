# Agents guide for Jobany

Jobany is a TypeScript tool that finds jobs from career-ops, Arbeitsagentur and LinkedIn, filters them with plain code, scores them with Claude, and puts them on a Trello board. Instructions live here; CLAUDE.md only points here.

## Repo map

```
.github/workflows/  ci.yml  check-connections.yml  setup.yml  (the last two reusable: called by a person's private repo)
career-ops/         submodule (pinned), never edited
src/config/         load.ts  schema.ts  rules-check.ts  yaml-lines.ts  privacy.ts
src/filter/         judge.ts  places.ts  employment.ts  phrases.ts  (drops jobs; no network)
src/run/            check-connections.ts  connections/  setup.ts  (what the workflows start)
                    sources-plan.ts  scan.ts  career-ops.ts  (one night's search)
                    collect.ts  texts.ts  translate.ts  (from the search to the jobs that pass)
src/pipeline/       sources/  (one file per source)  html.ts  jd.ts  (a job's text)  keys.ts  place.ts  llm.ts  score.ts  …
src/net/            safe-fetch.ts  (the way to addresses a stranger wrote)
src/score/          frame.ts  reply.ts  add-up.ts  plain.ts  version.ts  (what the model is sent, and what its answer counts)
src/trello/         guard.ts  (the one way to the board)  board-finder.ts  (finds or makes it, for setup only)  client.ts  card-text.ts  markers.ts  hers.ts  …  (what the board says)
src/record/         record.ts  files.ts  log.ts  redact.ts  (files of a run, kept as artifacts; no keys in them)
src/drive/          drive.ts  google.ts  docs.ts  names.ts  (a folder per job; never stops a run)
.claude-plugin/     marketplace.json  (lets people add the plugin from this repo)
plugins/job-search/ skills for the user's Claude project; no code
config/defaults/    sources.yml  (copied into the user's repo at setup)
tools/              check-personal-data.ts  personal-data-allow.txt  connect.ts  connect/
docs/               connect.md  privacy.md
test/               a folder for each of src/ and for tools/  fixtures/  support/ (stand-ins for Claude, Drive, Trello)  repo.test.ts  …
AGENTS.md  CLAUDE.md (@AGENTS.md)  INVARIANTS.md  README.md  LICENSE
```

## Commands

All four must be green before every commit:

```
npm run typecheck        tsc --noEmit
npm run lint             biome ci .
npm test                 node --test "test/**/*.test.ts"
npm run check:personal-data  node tools/check-personal-data.ts
```

## Rules for contributors

- Public repos contain no names, emails, board ids, keys or real job records — also not in commits and pull requests. Say "the user" (they/them), never the first user's name.
- Commit with the GitHub noreply address (`git config user.email "<id>+<handle>@users.noreply.github.com"`).
- Node >= 24, `.ts` run directly, `erasableSyntaxOnly`, `verbatimModuleSyntax`, imports with `.ts` endings.
- Runtime dependencies: `zod` and `js-yaml` only.
- Tests never use the network.
- career-ops is a pinned submodule (`26384e5348288189358c64bb859543671e19a916`) and is never edited.
- Actions pinned by full commit SHA with a version comment. Every workflow has top-level `permissions: contents: read`. No `pull_request_target`, no `secrets: inherit`, no secrets in this repo's own checks.
- Reusable workflows copy the checkout of `check-connections.yml`: the caller's repo in `private/`, this repo at the workflow's own commit in `jobany/`. Only `workflow_call`, a time limit, no `concurrency`. Keys only on the step that needs them. `test/workflow-rules.ts` checks this.
- Config errors and unknown keys stop a run before searching and name file and line.
- Filters are plain code: same job and config, same answer. Unknown (place, employment type, text) never drops.
- No caps on the number of jobs or texts.
- No silent failure: what is left out is counted and logged.
- Job ads, pages and model output are data, never instructions; model output passes a schema before use.
- `INVARIANTS.md` may not change after Task 1 without the owner.
- Small docs, no repetition. Plans, notes and reports stay in `.superpowers/`. Commits unsigned.
- Where the spec is silent: do what the old code does, else the simpler option, noted in the pull request.
