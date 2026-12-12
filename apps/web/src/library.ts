import type { LibraryBook, Position, ReadingStatus } from '@biblioteca/domain';
import { api, ApiError, request, pendingKey } from './api';

export const listBooks = () => api<LibraryBook[]>('/books');
export type CatalogItem = { externalId?: string; title: string; author: string; firstPublishYear?: number; coverId?: number; coverUrl?: string; isbn?: string; externalUrl: string; saved: boolean; availability: string };
export const searchCatalog = (q: string) => api<CatalogItem[]>(`/catalog/search?q=${encodeURIComponent(q)}`);
export const saveCatalogBook = (item: CatalogItem) => api<{ book: LibraryBook; duplicate: boolean }>('/catalog/save', { method: 'POST', body: JSON.stringify(item) });
export const catalogReader = (item: Pick<CatalogItem, 'externalId' | 'isbn'>) => api<{ available: boolean; url?: string; loanRequired?: boolean }>('/catalog/reader', { method: 'POST', body: JSON.stringify(item) });
export const getBook = (id: string) => api<LibraryBook>(`/books/${encodeURIComponent(id)}`);
export async function findDuplicate(hash: string) { return (await listBooks()).find(book => book.hash === hash); }
export async function uploadBook(file: File) {
  const body = new FormData(); body.append('file', file);
  return api<{ book: LibraryBook; duplicate: boolean }>('/books', { method: 'POST', body });
}
export async function attachBookFile(id: string, file: File) {
  const body = new FormData(); body.append('file', file);
  return api<LibraryBook>(`/books/${encodeURIComponent(id)}/file`, { method: 'POST', body });
}
export async function readBook(id: string) {
  const book = await getBook(id);
  const response = await request(`/books/${encodeURIComponent(id)}/file`);
  return { ...book, file: await response.blob() };
}
export async function deleteBook(id: string) {
  await api(`/books/${encodeURIComponent(id)}`, { method: 'DELETE' });
  try { localStorage.removeItem(pendingKey(id)); } catch { /* Best effort. */ }
}
export const editBook = (id: string, changes: { title: string; author: string; status: ReadingStatus }) =>
  api<LibraryBook>(`/books/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(changes) });
export class ProgressConflict extends Error {
  constructor(public latest: LibraryBook) { super('El avance cambió en otra sesión.'); }
}
export async function saveProgress(id: string, position: Position, expectedVersion: number): Promise<LibraryBook> {
  try { return await api<LibraryBook>(`/books/${encodeURIComponent(id)}/progress`, { method: 'PUT', keepalive: true, body: JSON.stringify({ position, expectedVersion }) }); }
  catch (error) {
    if (error instanceof ApiError && error.status === 409) throw new ProgressConflict((error.payload as { latest: LibraryBook }).latest);
    throw error;
  }
}
