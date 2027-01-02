// Text from a posting or the model inside Jobany's comment: no links, no pictures, no Markdown, nobody notified.
import { oneLine } from './frame.ts';

const LINK = /!?\[([^[\]]*)\](?:\((?:[^()]|\([^()]*\))*\)|\[[^[\]]*\])/g;
// With https:// or the like, or with www.
const ADDRESS =
  /(?<![a-z0-9])[a-z][a-z0-9+.-]{0,20}:\/\/\S+|(?<![\p{L}\p{N}])www\.\S+/giu;
// Trello may also link an address without either. With a path, port or query any domain counts; alone only one whose
// end is in one letter case, so "Berlin.Wir" stays. "Node.js" is the one common word that looks like a domain.
const DOMAIN =
  /(?<![\p{L}\p{N}-]|[\p{L}\p{N}-]\.)[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.(?!js\b)(?:\p{L}[\p{L}\p{N}-]+(?:[/?#]\S*|:\d\S*)|(?:[a-z]{2,}|[A-Z]{2,})(?![\p{L}\p{N}-]))/gu;

/** One line of plain text. Markdown links and images become their text, web addresses "(link)". */
export function plain(s: string, max = Infinity): string {
  const text = oneLine(s)
    // First everything that disappears: what is left is then checked as it will stand there.
    .replace(/\\|`/g, '')
    .replace(/(?<=[\p{L}\p{N}])\*(?=[\p{L}\p{N}])/gu, '∗') // "Kund*innen", with a star Markdown doesn't know
    .replaceAll('*', '')
    .replace(/(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, '')
    .replace(LINK, '$1')
    .replace(LINK, '$1') // an image inside a link
    .replace(/~~+/g, '') // only now: what disappeared above can bring two together
    .replace(ADDRESS, '(link)')
    .replace(DOMAIN, '(link)')
    // What is left can't form a link in any other way.
    .replaceAll('[', '(')
    .replaceAll(']', ')')
    .replace(/<(?=\S)/g, '< ')
    .replace(/&(?=#?\w+;)/g, '& ')
    .replace(/@(?=\S)/g, '@ ');
  return oneLine(text, max);
}
