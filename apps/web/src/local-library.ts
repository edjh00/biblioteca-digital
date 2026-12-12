import { assertCapacity, type LibraryBook, type Position, type ReadingStatus } from '@biblioteca/domain';

type StoredBook = LibraryBook & { file: Blob };
const DB_NAME = 'biblioteca-local-v1';
const STORE = 'books';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(STORE, { keyPath: 'id' });
      store.createIndex('hash', 'hash', { unique: true });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('No se pudo abrir la biblioteca en este navegador.'));
    request.onblocked = () => reject(new Error('Cierra otras pestañas de la biblioteca y vuelve a intentarlo.'));
  });
}

function result<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transaction<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => Promise<T>): Promise<T> {
  const db = await openDatabase();
  const tx = db.transaction(STORE, mode);
  const complete = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('No se pudo guardar el cambio.'));
    tx.onerror = () => reject(tx.error);
  });
  // Attach a handler immediately so an aborted request cannot create an unhandled rejection.
  void complete.catch(() => undefined);
  try {
    const value = await action(tx.objectStore(STORE));
    await complete;
    return value;
  } catch (error) {
    try { tx.abort(); } catch { /* Already completed or aborted. */ }
    await complete.catch(() => undefined);
    if (error instanceof DOMException && error.name === 'QuotaExceededError') {
      throw new Error('El navegador no tiene espacio suficiente. Libera espacio o elimina un libro.');
    }
    throw error;
  } finally { db.close(); }
}

function metadata({ file: _file, ...book }: StoredBook): LibraryBook { return book; }

export async function listBooks(): Promise<LibraryBook[]> {
  return transaction('readonly', async store => (await result<StoredBook[]>(store.getAll())).map(metadata)
    .sort((a, b) => b.addedAt.localeCompare(a.addedAt)));
}

export async function findDuplicate(hash: string): Promise<LibraryBook | undefined> {
  return transaction('readonly', async store => {
    const book = await result<StoredBook | undefined>(store.index('hash').get(hash));
    return book ? metadata(book) : undefined;
  });
}

export async function addBook(book: LibraryBook, file: Blob): Promise<{ book: LibraryBook; duplicate: boolean }> {
  return transaction('readwrite', async store => {
    const existing = book.hash ? await result<StoredBook | undefined>(store.index('hash').get(book.hash)) : undefined;
    if (existing) return { book: metadata(existing), duplicate: true };
    const books = await result<StoredBook[]>(store.getAll());
    assertCapacity(books.reduce((total, item) => total + item.size, 0), book.size);
    await result(store.add({ ...book, file }));
    return { book, duplicate: false };
  });
}

export async function readBook(id: string): Promise<StoredBook> {
  return transaction('readonly', async store => {
    const book = await result<StoredBook | undefined>(store.get(id));
    if (!book) throw new Error('Este libro ya no está en la biblioteca.');
    return book;
  });
}

export async function deleteBook(id: string) {
  await transaction('readwrite', async store => { await result(store.delete(id)); });
  localStorage.removeItem(`biblioteca-progress:${id}`);
}

export async function editBook(id: string, changes: { title: string; author: string; status: ReadingStatus }) {
  return transaction('readwrite', async store => {
    const book = await result<StoredBook | undefined>(store.get(id));
    if (!book) throw new Error('Este libro ya no está disponible.');
    const updated = { ...book, ...changes, title: changes.title.trim(), author: changes.author.trim() };
    if (!updated.title) throw new Error('Escribe un título para el libro.');
    await result(store.put(updated));
    return metadata(updated);
  });
}

export class ProgressConflict extends Error {
  constructor(public latest: LibraryBook) { super('El avance cambió en otra pestaña.'); }
}

export async function saveProgress(id: string, position: Position, expectedVersion: number): Promise<LibraryBook> {
  return transaction('readwrite', async store => {
    const book = await result<StoredBook | undefined>(store.get(id));
    if (!book) throw new Error('El libro fue eliminado.');
    if ((book.progress?.version ?? 0) !== expectedVersion) throw new ProgressConflict(metadata(book));
    if (position.format !== book.format || (position.format === 'pdf' && (!Number.isInteger(position.page) || position.page < 1))
      || (position.format === 'epub' && !position.cfi.startsWith('epubcfi('))) throw new Error('La posición de lectura no es válida.');
    const updated: StoredBook = { ...book,
      status: book.status === 'pending' ? 'reading' : book.status,
      progress: { position, version: expectedVersion + 1, updatedAt: new Date().toISOString() },
    };
    await result(store.put(updated));
    return metadata(updated);
  });
}
