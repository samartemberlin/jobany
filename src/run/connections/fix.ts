export type Service = 'Trello' | 'Claude' | 'Google';

const run = (service: Service) => `Run: connect ${service.toLowerCase()}`;

export const refused = (service: Service) =>
  `refused the saved sign-in. ${run(service)}`;

export const missing = (service: Service, secrets: string[]) =>
  `missing secret ${secrets.join(', ')}. ${run(service)}`;

/** No answer, or one that says nothing about the sign-in. */
export function noAnswer(status: number | null): string {
  if (status === null) return "didn't answer. Try again later.";
  if (status === 403)
    return "answered 403. Try again later; if it stays, ask Jobany's owner.";
  return `didn't answer properly (status ${status}). Try again later.`;
}
