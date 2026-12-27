export const claimTemporaryFile = Symbol('claimTemporaryFile');

// Invalid service/DB output is distinct from client-side UploadError.
export class DocumentMetadataError extends Error {
  readonly code = 'INVALID_DOCUMENT_METADATA';

  constructor() {
    super('INVALID_DOCUMENT_METADATA');
  }
}

export interface ValidatedUpload {
  title: string;
  file_name: string;
  temporaryPath: string; // Internal only. Never serialize this object as an API response.
  [claimTemporaryFile]?: () => (moved: boolean) => Promise<void>;
}

export type UploadLocals = { upload: ValidatedUpload };

export type UploadErrorCode =
  | 'FILE_REQUIRED' | 'TITLE_REQUIRED' | 'INVALID_TITLE' | 'INVALID_FILE_NAME'
  | 'UNEXPECTED_FIELD' | 'TOO_MANY_FILES' | 'INVALID_MULTIPART'
  | 'FILE_TOO_LARGE' | 'UNSUPPORTED_MEDIA_TYPE' | 'INVALID_PDF'
  | 'FILE_STORAGE_ERROR';

export class UploadError extends Error {
  constructor(readonly code: UploadErrorCode, readonly status: 400 | 413 | 415 | 422 | 500 = 400) {
    super(code);
  }
}
