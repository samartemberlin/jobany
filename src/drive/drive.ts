// Jobany's folders in Google Drive: one per job, named as on the board. Jobany sees only files it made itself.
import type { Job } from '../pipeline/keys.ts';
import {
  DOC,
  type DriveFile,
  FOLDER,
  type GoogleOptions,
  googleFiles,
  type NewFile,
  quoted,
  RequestError,
} from './google.ts';
import {
  folderName,
  freeName,
  monthFolder,
  propertyValue,
  REVIEW_NAME,
} from './names.ts';

export type Failed = { error: string };
export type Folder = { url: string; id: string };

/** No method throws: Drive never stops a run. */
export interface Drive {
  /** Makes what is missing of the tree. Without a configured root it finds Jobany's or makes one. */
  ensureTree(): Promise<{ rootId: string } | Failed>;
  /** `column` is the run column the card was made in, `title` the card's title. Finds the job's folder if there is one. */
  createJobFolder(
    job: Pick<Job, 'key'>,
    column: string,
    title: string,
  ): Promise<Folder | Failed>;
  /** Returns the document of that name if the folder has one. */
  addDoc(
    folderId: string,
    name: string,
    html: string,
  ): Promise<{ url: string } | Failed>;
  /** Null: there is none. */
  folderOf(key: string): Promise<Folder | null | Failed>;
  docNames(folderId: string): Promise<string[] | Failed>;
  /** Job folders made since then that hold no "AI review". */
  foldersWithoutReview(
    since: Date,
  ): Promise<{ key: string; id: string }[] | Failed>;
}

const ROOT = 'Job search';
/** Hidden properties: a folder of the tree, and the folder of a job. */
const TREE = 'jobanyFolder';
const KEY = 'jobanyKey';

const has = (property: string, value: string): string =>
  `mimeType=${quoted(FOLDER)} and appProperties has { key=${quoted(property)} and value=${quoted(propertyValue(property, value))} }`;
const inside = (folderId: string): string => `${quoted(folderId)} in parents`;
const isDoc = (f: DriveFile): boolean => f.mimeType === DOC;
const folder = (f: DriveFile): Folder => ({ url: f.webViewLink, id: f.id });

/** Runs `make` once per name, also for callers at the same time. A failure isn't remembered. */
function once<T>() {
  const known = new Map<string, Promise<T>>();
  return (name: string, make: () => Promise<T>): Promise<T> => {
    const before = known.get(name);
    if (before) return before;
    const made = make().catch((e) => {
      known.delete(name);
      throw e;
    });
    known.set(name, made);
    return made;
  };
}

export function googleDrive(
  o: GoogleOptions & { rootId: string },
): Drive & { status(): 'ok' | 'renew' | 'down' } {
  const files = googleFiles(o);
  const now = o.now ?? (() => new Date());
  const tree = once<DriveFile>();
  const jobs = once<DriveFile>();
  const docs = once<DriveFile>();
  const namesIn = once<Set<string>>();

  const findOrMake = async (name: string, tag: string, parent?: string) => {
    const query = [has(TREE, tag), ...(parent ? [inside(parent)] : [])];
    const q = query.join(' and ');
    const [found] = await files.list(q);
    if (found) return found;
    const meta: NewFile = {
      name,
      mimeType: FOLDER,
      ...(parent && { parents: [parent] }),
      appProperties: { [TREE]: propertyValue(TREE, tag) },
    };
    return files.create(meta, q);
  };

  /** A folder of the tree. Found by its hidden name, so the user may rename it. */
  const subfolder = (parent: DriveFile, name: string): Promise<DriveFile> =>
    tree(`${parent.id}/${name}`, () =>
      findOrMake(folderName(name), name, parent.id),
    );

  /** The configured root, or the one `ensureTree` found. Never a new one in its place. */
  const root = (): Promise<DriveFile> =>
    tree('root', async () => {
      if (!o.rootId)
        throw new Error(
          'drive_root_id in settings.yml is empty. Run the setup workflow.',
        );
      const fix =
        'Put the id of the folder made by setup there, or empty it and run the setup workflow.';
      const found = await files.get(o.rootId).catch((e) => {
        if (e instanceof RequestError && e.status === 404)
          throw new Error(
            `drive_root_id in settings.yml names no folder Jobany can see. ${fix}`,
          );
        throw e;
      });
      if (found.trashed)
        throw new Error(
          'The folder of drive_root_id in settings.yml is in the trash of Google Drive. Restore it.',
        );
      if (found.appProperties[TREE] !== ROOT || !found.ownedByMe)
        throw new Error(
          `drive_root_id in settings.yml isn't the "${ROOT}" folder Jobany made. ${fix}`,
        );
      return found;
    });

  async function makeJobFolder(key: string, column: string, title: string) {
    const top = await root();
    const query = has(KEY, key);
    const [found] = await files.list(query);
    if (found) return found;

    const all = await subfolder(top, 'Jobs');
    const month = monthFolder(column, now());
    const parent = month
      ? await subfolder(await subfolder(all, month), column)
      : await subfolder(all, 'Copied');
    const taken = await namesIn(parent.id, async () => {
      const inRun = await files.list(inside(parent.id));
      return new Set(inRun.map((f) => f.name));
    });
    const name = freeName(folderName(title), key, taken);
    taken.add(name);
    const stored = propertyValue(KEY, key);
    try {
      return await files.create(
        {
          name,
          mimeType: FOLDER,
          parents: [parent.id],
          appProperties: { [KEY]: stored },
          // A hash can't be turned back into the key.
          ...(stored !== key && { description: key }),
        },
        query,
      );
    } catch (e) {
      taken.delete(name);
      throw e;
    }
  }

  return {
    status: files.status,

    ensureTree: () =>
      files.attempt(async () => {
        const top = o.rootId
          ? await root()
          : await tree('root', () => findOrMake(ROOT, ROOT));
        for (const name of ['Originals', 'Base', 'Jobs'])
          await subfolder(top, name);
        return { rootId: top.id };
      }),

    createJobFolder: ({ key }, column, title) =>
      files.attempt(async () =>
        folder(await jobs(key, () => makeJobFolder(key, column, title))),
      ),

    addDoc: (folderId, name, html) =>
      files.attempt(async () => {
        const meta: NewFile = { name, mimeType: DOC, parents: [folderId] };
        const query = `${inside(folderId)} and mimeType=${quoted(DOC)} and name=${quoted(name)}`;
        const doc = await docs(`${folderId}/${name}`, async () => {
          const [found] = await files.list(query);
          return found ?? files.create(meta, query, html);
        });
        return { url: doc.webViewLink };
      }),

    folderOf: (key) =>
      files.attempt(async () => {
        const [found] = await files.list(has(KEY, key));
        return found ? folder(found) : null;
      }),

    docNames: (folderId) =>
      files.attempt(async () =>
        (await files.list(inside(folderId))).filter(isDoc).map((f) => f.name),
      ),

    foldersWithoutReview: (since) =>
      files.attempt(async () => {
        const made = await files.list(
          `createdTime >= ${quoted(since.toISOString())}`,
        );
        const reviewed = new Set(
          made
            .filter((f) => isDoc(f) && f.name.startsWith(REVIEW_NAME))
            .flatMap((f) => f.parents),
        );
        return made.flatMap(({ id, mimeType, description = '', ...f }) => {
          const stored = f.appProperties[KEY];
          if (mimeType !== FOLDER || !stored || reviewed.has(id)) return [];
          const isWhole = propertyValue(KEY, description) === stored;
          return [{ key: isWhole ? description : stored, id }];
        });
      }),
  };
}
