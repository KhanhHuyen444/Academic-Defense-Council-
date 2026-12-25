import { DocumentStatus } from '@prisma/client';
import type { DocumentStatusDto, UploadDocumentDto } from '../dto/documentDto.js';
import type { CreateResult, StatusResult } from '../services/documentService.js';
import { DocumentMetadataError } from '../types/document.js';
import { readDomainContext } from '../utils/domainContextValidation.js';
import { isValidUuid } from '../utils/validation.js';

const statuses = new Set<string>(Object.values(DocumentStatus));

export function mapUploadDocument(result: CreateResult): UploadDocumentDto {
  if (!result || !isValidUuid(result.id) || !statuses.has(result.status)) {
    throw new DocumentMetadataError();
  }
  return { thesis_id: result.id, status: result.status };
}

export function mapDocumentStatus(result: StatusResult): DocumentStatusDto {
  const base = mapUploadDocument(result);
  const pages = result.totalPages;
  if (pages !== null && (!Number.isSafeInteger(pages) || pages <= 0)) {
    throw new DocumentMetadataError();
  }
  return {
    ...base,
    total_pages: pages,
    domain_context: readDomainContext(result.domainContext, base.thesis_id),
  };
}
