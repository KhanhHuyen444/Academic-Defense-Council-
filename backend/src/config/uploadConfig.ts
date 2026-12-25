import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

// Both src/config and dist/config are two levels below the backend root.
export const uploadRoot = fileURLToPath(new URL('../../uploads/', import.meta.url));
export const uploadTempDir = join(uploadRoot, 'tmp');
export const uploadConfig = {
  fileField: 'file',
  titleField: 'title',
  minTitle: 1,
  maxTitle: 255,
  limits: {
    fileSize: 20 * 1024 * 1024,
    files: 1,
    fields: 1,
    parts: 2,
    fieldSize: 4096,
    fieldNameSize: 32,
    fieldNestingDepth: 0,
  },
} as const;
