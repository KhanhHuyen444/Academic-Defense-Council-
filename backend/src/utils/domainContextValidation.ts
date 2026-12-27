import type { DomainContextDto } from '../dto/documentDto.js';
import { DocumentMetadataError } from '../types/document.js';
import { isValidUuid } from './validation.js';

const required = ['thesis_id', 'field', 'topic', 'technologies', 'methodology', 'key_objectives', 'summary'];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringList(value: unknown): value is string[] {
  if (!Array.isArray(value)) return false;
  // Unlike Array.every, iteration checks missing elements of sparse arrays.
  for (const item of value) {
    if (typeof item !== 'string') return false;
  }
  return true;
}

export function readDomainContext(value: unknown, documentId: string): DomainContextDto | null {
  if (value === null) return null;
  if (!isObject(value) || !required.every(key => Object.hasOwn(value, key))) {
    throw new DocumentMetadataError();
  }
  const { thesis_id, field, topic, technologies, methodology, key_objectives, summary } = value;
  if (!isValidUuid(thesis_id) ||
      thesis_id.toLowerCase() !== documentId.toLowerCase() ||
      typeof field !== 'string' || typeof topic !== 'string' ||
      !isStringList(technologies) || !isStringList(key_objectives) ||
      typeof methodology !== 'string' || typeof summary !== 'string') {
    throw new DocumentMetadataError();
  }

  return {
    thesis_id, field, topic, technologies: [...technologies],
    methodology, key_objectives: [...key_objectives], summary,
  };
}
