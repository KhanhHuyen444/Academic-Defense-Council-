import { link, lstat, mkdir, realpath, unlink } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { uploadRoot } from '../config/uploadConfig.js';
import { isValidUuid } from '../utils/validation.js';

type StorageCode = 'INVALID_THESIS_ID' | 'UNSAFE_PATH' | 'SOURCE_MISSING' | 'IDENTITY_UNVERIFIED'
  | 'DOCUMENT_EXISTS' | 'CROSS_DEVICE' | 'STORAGE_IO' | 'PUBLISHED_CLEANUP_FAILED';

export class StorageError extends Error {
  constructor(readonly code: StorageCode, cause?: unknown) {
    super(code, { cause });
  }
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

async function io<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof StorageError) throw error;
    throw new StorageError('STORAGE_IO', error);
  }
}

async function checkDirectory(path: string) {
  const info = await lstat(path);
  if (!info.isDirectory() || await realpath(path) !== path ||
      (process.platform !== 'win32' && (info.mode & 0o077) !== 0)) {
    throw new StorageError('UNSAFE_PATH');
  }
}

async function regularFile(path: string) {
  try {
    const info = await lstat(path, { bigint: true });
    if (!info.isFile() || info.nlink !== 1n) throw new StorageError('UNSAFE_PATH');
    if (info.ino === 0n) throw new StorageError('IDENTITY_UNVERIFIED');
    const { dev, ino, size, birthtimeNs, mtimeNs, ctimeNs } = info;
    return Object.freeze({ dev, ino, size, birthtimeNs, mtimeNs, ctimeNs });
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return null;
    throw error;
  }
}

type Identity = NonNullable<Awaited<ReturnType<typeof regularFile>>>;
export type StoredFile = Readonly<{ thesisId: string; relativePath: string; identity: Identity }>;

function sameFile(a: Identity, b: Identity) {
  // Link count changes can update ctime and birthtime on systems that
  // substitute ctime for an unavailable creation time.
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size &&
    a.mtimeNs === b.mtimeNs;
}

function pdfName(id: string) {
  if (!isValidUuid(id)) throw new StorageError('INVALID_THESIS_ID');
  return id.toLowerCase() + '.pdf';
}

// The configured root's parent must be trusted. Only the backend may write here.
export function createFileStorage(base = uploadRoot) {
  const root = resolve(base);
  const tmp = join(root, 'tmp');
  const documents = join(root, 'documents');
  const issued = new WeakSet<StoredFile>();

  async function checkPaths() {
    await checkDirectory(root);
    await checkDirectory(documents);
  }

  return {
    initialize: () => io(async () => {
      for (const dir of [root, tmp, documents]) {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await checkDirectory(dir);
      }
    }),

    // Input is the closed, validated temporary file from uploadMiddleware.
    store: (temporaryPath: string, thesisId: string) => io(async () => {
      const name = pdfName(thesisId);
      const part = basename(temporaryPath);
      const source = join(tmp, part);
      if (temporaryPath !== source || !part.endsWith('.part') || !isValidUuid(part.slice(0, -5))) {
        throw new StorageError('UNSAFE_PATH');
      }
      await checkPaths();
      await checkDirectory(tmp);
      const before = await regularFile(source);
      if (!before) throw new StorageError('SOURCE_MISSING');
      // link creates the final name exclusively. Never check-then-rename.
      try {
        await link(source, join(documents, name));
      } catch (error) {
        if (hasCode(error, 'EEXIST')) throw new StorageError('DOCUMENT_EXISTS', error);
        if (hasCode(error, 'EXDEV')) throw new StorageError('CROSS_DEVICE', error);
        throw error;
      }
      try {
        await unlink(source);
      } catch (error) {
        // A disconnect may already have removed the temporary name.
        if (!hasCode(error, 'ENOENT')) throw new StorageError('PUBLISHED_CLEANUP_FAILED', error);
      }
      try {
        const identity = await regularFile(join(documents, name));
        if (!identity || !sameFile(before, identity)) throw new StorageError('IDENTITY_UNVERIFIED');
        const receipt = Object.freeze({ thesisId: thesisId.toLowerCase(), relativePath: 'documents/' + name, identity });
        issued.add(receipt);
        return receipt;
      } catch (error) {
        // The destination already exists; never delete an unverified publication.
        throw new StorageError('IDENTITY_UNVERIFIED', error);
      }
    }),

    exists: (thesisId: string) => io(async () => {
      const name = pdfName(thesisId);
      await checkPaths();
      return (await regularFile(join(documents, name))) !== null;
    }),

    // Only a receipt from this instance authorizes compensation. The directory
    // still needs exclusive backend write access: lstat + unlink is not atomic.
    remove: (receipt: StoredFile) => io(async () => {
      const path = join(documents, pdfName(receipt.thesisId));
      if (!issued.has(receipt)) throw new StorageError('IDENTITY_UNVERIFIED');
      await checkPaths();
      const current = await regularFile(path);
      if (!current) return false;
      if (!sameFile(current, receipt.identity) || current.ctimeNs !== receipt.identity.ctimeNs ||
          current.birthtimeNs !== receipt.identity.birthtimeNs) {
        throw new StorageError('IDENTITY_UNVERIFIED');
      }
      try {
        await unlink(path);
        return true;
      } catch (error) {
        if (hasCode(error, 'ENOENT')) return false;
        throw error;
      }
    }),
  };
}
