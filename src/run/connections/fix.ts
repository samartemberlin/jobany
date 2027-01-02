import { MIN_LENGTH } from '../../record/redact.ts';

export type Service = 'Trello' | 'Claude' | 'Google';

const run = (service: Service) => `Run: connect ${service.toLowerCase()}`;

export const refused = (service: Service) =>
  `refused the saved sign-in. ${run(service)}`;

export const missing = (service: Service, secrets: string[]) =>
  `missing secret ${secrets.join(', ')}. ${run(service)}`;

/** What is wrong with the saved keys of a service before anyone is asked, or null. */
export function keyProblem(
  service: Service,
  values: Record<string, string>,
): string | null {
  const empty = Object.keys(values).filter((name) => values[name] === '');
  if (empty.length > 0) return missing(service, empty);
  // A key with a space or line break was saved wrongly. fetch would throw on it, which looks like no answer.
  // One that is too short can't be kept out of the log.
  const isDamaged = Object.values(values).some(
    (v) => v.length < MIN_LENGTH || !/^[\x21-\x7e]*$/.test(v),
  );
  return isDamaged ? refused(service) : null;
}

/** No answer, or one that says nothing about the sign-in. */
export function noAnswer(status: number | null): string {
  if (status === null) return "didn't answer. Try again later.";
  if (status === 403)
    return "answered 403. Try again later; if it stays, ask Jobany's owner.";
  return `didn't answer properly (status ${status}). Try again later.`;
}
