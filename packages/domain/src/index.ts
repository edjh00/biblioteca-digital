// Decimal units: these values match the MB / GB shown in the interface.
export const LIMITS = Object.freeze({
  maxFileBytes: 50_000_000,
  maxLibraryBytes: 1_000_000_000,
  maxExpandedEpubBytes: 200_000_000,
  maxEpubEntries: 2_000,
});

export type BookFormat = 'pdf' | 'epub';
export type ReadingStatus = 'pending' | 'reading' | 'finished';
export type BookSource = 'upload' | 'openLibrary';
export type Position = { format: 'pdf'; page: number } | { format: 'epub'; cfi: string };
export type Progress = { position: Position; updatedAt: string; version: number };
export interface LibraryBook {
  id: string;
  title: string;
  author: string;
  format?: BookFormat;
  size: number;
  hash?: string;
  hasFile: boolean;
  source: BookSource;
  externalId?: string;
  externalUrl?: string;
  coverUrl?: string;
  firstPublishYear?: number;
  isbn?: string;
  addedAt: string;
  status: ReadingStatus;
  progress?: Progress;
}
export type ReadableBook = LibraryBook & { hasFile: true; format: BookFormat; hash: string };

export function validateFile(name: string, size: number): BookFormat {
  const extension = name.split('.').pop()?.toLowerCase();
  if (extension !== 'pdf' && extension !== 'epub') throw new Error('Selecciona un archivo PDF o EPUB.');
  if (size <= 0) throw new Error('El archivo está vacío.');
  if (size > LIMITS.maxFileBytes) throw new Error('El archivo supera el límite de 50 MB.');
  return extension;
}

export function assertCapacity(used: number, incoming: number) {
  if (used + incoming > LIMITS.maxLibraryBytes) throw new Error('No hay espacio suficiente. El límite de la biblioteca es 1 GB.');
}

export function formatBytes(bytes: number) {
  return bytes >= 1_000_000_000 ? `${(bytes / 1_000_000_000).toFixed(2)} GB` : `${(bytes / 1_000_000).toFixed(1)} MB`;
}
