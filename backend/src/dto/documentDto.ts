import type { DocumentStatus } from '@prisma/client';

export interface UploadDocumentDto {
  thesis_id: string;
  status: DocumentStatus;
}

export interface DomainContextDto {
  thesis_id: string;
  field: string;
  topic: string;
  technologies: string[];
  methodology: string;
  key_objectives: string[];
  summary: string;
}

export interface DocumentStatusDto extends UploadDocumentDto {
  total_pages: number | null;
  domain_context: DomainContextDto | null;
}
