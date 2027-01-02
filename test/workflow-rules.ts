// biome-ignore-all lint/suspicious/noTemplateCurlyInString: GitHub's own syntax
import { load } from 'js-yaml';

type Group = Record<string, unknown>;
type Step = { uses?: string; run?: string; with?: Group; env?: Group };
type Job = {
  uses?: string;
  steps?: Step[];
  secrets?: unknown;
  permissions?: unknown;
  concurrency?: unknown;
  'timeout-minutes'?: unknown;
};
type Workflow = {
  on: { workflow_call?: { secrets?: Record<string, { required?: boolean }> } };
  permissions?: unknown;
  concurrency?: unknown;
  jobs: Record<string, Job>;
};

const ONE_SECRET = /^\$\{\{ secrets\.([A-Z_]+) \}\}$/;
const INSTALLS =
  /\b(npm|npx|pnpm|yarn|pip3?|pipx|uvx?|apt|apt-get|curl|wget)\b/;

const isMap = (v: unknown): v is Group =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** All texts in a piece of YAML, at any depth. */
function textsIn(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  return typeof v === 'object' && v !== null
    ? Object.values(v).flatMap(textsIn)
    : [];
}

/** Splits off the values that may hold a secret: the env of a script, and what a called workflow gets. */
function splitSecrets(workflow: Workflow) {
  const allowed: unknown[] = [];
  const jobs = Object.values(workflow.jobs).map((job) => {
    const { secrets, ...rest } = job;
    if (isMap(secrets)) allowed.push(...Object.values(secrets));
    const steps = job.steps?.map((step) => {
      if (!step.run || step.uses || INSTALLS.test(step.run)) return step;
      // An env that is one expression could hand over every secret at once.
      if (step.env !== undefined && !isMap(step.env)) return step;
      const { env, ...others } = step;
      allowed.push(...Object.values(env ?? {}));
      return others;
    });
    return { ...rest, steps, secrets: isMap(secrets) ? null : secrets };
  });
  const mentions = (v: unknown) =>
    textsIn(v).filter((t) => /\bsecrets\b/i.test(t));
  return {
    elsewhere: [
      ...mentions({ ...workflow, jobs }),
      ...jobs.flatMap((j) => (j.secrets ? ['secrets: inherit'] : [])),
    ],
    allowed: mentions(allowed),
  };
}

/** What is wrong with a workflow file. Empty if all is well. */
export function workflowProblems(content: string): string[] {
  const workflow = load(content) as Workflow;
  // A list or a single word is valid too, but would slip past these rules.
  if (!isMap(workflow.on)) return ['write the triggers as keys'];

  const problems: string[] = [];
  const rule = (ok: boolean, text: string) => {
    if (!ok) problems.push(text);
  };
  const jobs = Object.values(workflow.jobs);
  const steps = jobs.flatMap((job) => job.steps ?? []);
  const reusable = 'workflow_call' in workflow.on;

  rule(!('pull_request_target' in workflow.on), 'pull_request_target');
  rule(
    JSON.stringify(workflow.permissions) === '{"contents":"read"}',
    'top-level permissions must be contents: read',
  );
  for (const { permissions } of jobs)
    rule(
      permissions === undefined ||
        (isMap(permissions) &&
          Object.entries(permissions).every(
            ([k, v]) => ['contents', 'actions'].includes(k) && v === 'read',
          )),
      'a job may only have contents: read and actions: read',
    );
  for (const { uses } of [...jobs, ...steps])
    rule(
      uses === undefined ||
        uses.startsWith('./') ||
        /^[^@]+@[0-9a-f]{40}$/.test(uses),
      `not pinned to a full commit: ${uses}`,
    );

  const { elsewhere, allowed } = splitSecrets(workflow);
  for (const text of elsewhere)
    rule(
      false,
      `a secret outside the env of the script that needs it: ${text}`,
    );
  const declared = workflow.on.workflow_call?.secrets ?? {};
  for (const text of allowed) {
    const name = ONE_SECRET.exec(text)?.[1];
    if (!name) rule(false, `not one secret by its name: ${text}`);
    else if (reusable)
      rule(
        declared[name]?.required === false,
        `must be declared with required: false: ${name}`,
      );
    else rule(name === 'GITHUB_TOKEN', `a secret in our own checks: ${name}`);
  }

  if (reusable) checkReusable(workflow, jobs, rule);
  return problems;
}

/** Rules for workflows that a person's private repo calls. */
function checkReusable(
  workflow: Workflow,
  jobs: Job[],
  rule: (ok: boolean, text: string) => void,
) {
  rule(Object.keys(workflow.on).length === 1, 'must only be called');
  rule(
    [workflow, ...jobs].every((part) => part.concurrency === undefined),
    'concurrency belongs to the caller',
  );
  for (const job of jobs) {
    // A job that calls another workflow has no steps, and GitHub allows it no time limit.
    if (job.uses) continue;
    rule(typeof job['timeout-minutes'] === 'number', 'a job has no time limit');
    const steps = job.steps ?? [];
    rule(
      steps.every((s) => !s.run?.includes('${{')),
      'values reach scripts only through env',
    );
    const checkouts = steps
      .filter((s) => s.uses?.toLowerCase().startsWith('actions/checkout@'))
      .map((s) => s.with);
    rule(
      JSON.stringify(checkouts) === JSON.stringify(CHECKOUTS),
      'a job must check out the config and its own code like check-connections.yml',
    );
  }
}

const CHECKOUTS = [
  { path: 'private', 'persist-credentials': false },
  {
    repository: '${{ job.workflow_repository }}',
    ref: '${{ job.workflow_sha }}',
    path: 'jobany',
    'persist-credentials': false,
  },
];
