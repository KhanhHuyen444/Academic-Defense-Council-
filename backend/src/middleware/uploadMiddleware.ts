import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync } from 'node:fs';
import { lstat, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Request, RequestHandler } from 'express';
import multer from 'multer';
import { uploadConfig, uploadTempDir } from '../config/uploadConfig.js';
import { claimTemporaryFile, UploadError, type UploadLocals } from '../types/document.js';
import { validateFields, validatePdfName, validatePdfSignature } from '../utils/validation.js';

function mapError(error: unknown): UploadError {
  if (error instanceof UploadError) return error;
  if (error instanceof multer.MulterError) {
    switch (error.code) {
      case 'LIMIT_FILE_SIZE': return new UploadError('FILE_TOO_LARGE', 413);
      case 'LIMIT_FILE_COUNT': return new UploadError('TOO_MANY_FILES');
      case 'LIMIT_FIELD_VALUE': return new UploadError('INVALID_TITLE');
      default: return new UploadError('UNEXPECTED_FIELD');
    }
  }
  if (error instanceof Error && 'code' in error) return new UploadError('FILE_STORAGE_ERROR', 500);
  return new UploadError('INVALID_MULTIPART');
}

export function createUploadMiddleware(directory = uploadTempDir): RequestHandler<
  Record<string, string>, unknown, unknown, Request['query'], UploadLocals
> {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const dir = lstatSync(directory);
  if (!dir.isDirectory() || (process.platform !== 'win32' && (dir.mode & 0o077))) {
    throw new Error('Upload directory must be private');
  }

  const paths = new WeakMap<Request, string>();
  const parse = multer({
    limits: uploadConfig.limits,
    preservePath: true, // Reject path components before Busboy can silently strip them.
    defParamCharset: 'utf8',
    storage: multer.diskStorage({
      destination: directory,
      filename(req, _file, cb) {
        const name = randomUUID() + '.part';
        paths.set(req, join(directory, name));
        cb(null, name);
      },
    }),
    fileFilter(_req, file, cb) {
      try {
        validatePdfName(file.originalname, file.mimetype);
      } catch (error) {
        return cb(mapError(error));
      }
      cb(null, true);
    },
  }).single(uploadConfig.fileField);

  return (req, res, next) => {
    if (!req.is('multipart/form-data')) return next(new UploadError('UNSUPPORTED_MEDIA_TYPE', 415));

    const cleanup = async (parserFailed = false) => {
      const path = paths.get(req);
      if (!path) return;
      // Multer has already finished abort cleanup before its callback. Only
      // remove a leftover (e.g. a partial file from a storage write error).
      if (parserFailed) {
        try { await lstat(path); } catch (error) {
          if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
            paths.delete(req);
            return;
          }
          throw error;
        }
      }
      await rm(path, { force: true });
      paths.delete(req);
    };
    let claimed = false;
    const cleanupSafely = () => cleanup().catch(() => console.error('Temporary upload cleanup failed'));

    const validate = async (error: unknown) => {
      if (error) throw error;
      if (!req.file) throw new UploadError('FILE_REQUIRED');
      const title = validateFields(req.body);
      await validatePdfSignature(req.file.path);
      res.locals.upload = {
        title, file_name: req.file.originalname, temporaryPath: req.file.path,
        [claimTemporaryFile]() {
          if (claimed || res.destroyed || req.aborted) throw new UploadError('INVALID_MULTIPART');
          claimed = true;
          return async moved => {
            if (!moved) await cleanupSafely();
            paths.delete(req);
          };
        },
      };
    };
    parse(req, res, (error?: unknown) => {
      void validate(error).then(
        () => {
          if (res.destroyed || req.aborted) return cleanup();
          // While parsing or validating, the completion callbacks own cleanup.
          res.once('close', () => {
            if (!claimed) void cleanupSafely();
          });
          next();
        },
        async (failure: unknown) => {
          await cleanup(Boolean(error));
          if (!res.destroyed) next(mapError(failure));
        },
      ).catch(() => {
        if (!res.destroyed) next(new UploadError('FILE_STORAGE_ERROR', 500));
        else console.error('Temporary upload cleanup failed');
      });
    });
  };
}
