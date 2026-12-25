import { open } from 'node:fs/promises';
import { extname } from 'node:path';
import { uploadConfig } from '../config/uploadConfig.js';
import { UploadError } from '../types/document.js';

// The contract does not restrict UUIDs to a particular version.
export function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && value.length === 36 &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value) &&
    value !== '00000000-0000-0000-0000-000000000000';
}

export function validateTitle(value: unknown): string {
  if (value === undefined) throw new UploadError('TITLE_REQUIRED');
  if (typeof value !== 'string') throw new UploadError('INVALID_TITLE');
  const title = value.trim();
  const length = Array.from(title).length;
  if (length < uploadConfig.minTitle || length > uploadConfig.maxTitle ||
      /[\x00-\x1f\x7f]/.test(title)) throw new UploadError('INVALID_TITLE');
  return title;
}

export function validateFields(body: unknown): string {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new UploadError('INVALID_MULTIPART');
  }
  const keys = Object.keys(body);
  if (!keys.length) throw new UploadError('TITLE_REQUIRED');
  if (keys.length !== 1 || keys[0] !== uploadConfig.titleField || !('title' in body) ||
      Array.isArray(body.title)) throw new UploadError('UNEXPECTED_FIELD');
  return validateTitle(body.title);
}

export function validatePdfName(name: string, mime: string): void {
  if (!name || name !== name.trim() || Buffer.byteLength(name) > 255 ||
      /[<>:"/\\|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069\ufffd]|%2f|%5c|%00/i.test(name) ||
      /^(?:\.|(?:con|prn|aux|nul|com[1-9]|lpt[1-9]) *\.)/i.test(name)) {
    throw new UploadError('INVALID_FILE_NAME');
  }
  if (extname(name).toLowerCase() !== '.pdf' || mime !== 'application/pdf') {
    throw new UploadError('UNSUPPORTED_MEDIA_TYPE', 415);
  }
}

// Header screening only. Structural parsing belongs to the ingestion stage.
export async function validatePdfSignature(path: string): Promise<void> {
  const handle = await open(path, 'r');
  try {
    const header = Buffer.alloc(5);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    if (bytesRead !== 5 || !header.equals(Buffer.from('%PDF-'))) {
      throw new UploadError('INVALID_PDF', 422);
    }
  } finally {
    await handle.close();
  }
}
