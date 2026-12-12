import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LIMITS, validateFile, type LibraryBook } from '../packages/domain/src/index';
import { addBook, deleteBook, listBooks, readBook, saveProgress, editBook, ProgressConflict } from '../apps/web/src/local-library';

beforeEach(async () => {
  vi.stubGlobal('localStorage', { removeItem: vi.fn() });
  for (const book of await listBooks()) await deleteBook(book.id);
});

function book(overrides: Partial<LibraryBook> = {}): LibraryBook {
  return { id: crypto.randomUUID(), title: 'Un libro', author: 'Una autora', format: 'pdf', hash: crypto.randomUUID(),
    size: 10, addedAt: new Date().toISOString(), status: 'pending', ...overrides };
}
const file = new Blob(['%PDF-demo']);

describe('importación y almacenamiento', () => {
  it('conserva archivo y metadatos después de cerrar y reabrir la base', async () => {
    const original = book();
    await addBook(original, file);
    expect(await listBooks()).toEqual([original]);
    expect(await (await readBook(original.id)).file.text()).toBe('%PDF-demo');
  });
  it('deduplica dos importaciones simultáneas sin cobrar espacio dos veces', async () => {
    const first = book({ hash: 'same-content' });
    const second = book({ hash: 'same-content', title: 'Otro nombre' });
    const results = await Promise.all([addBook(first, file), addBook(second, file)]);
    expect(results.filter(result => result.duplicate)).toHaveLength(1);
    expect(await listBooks()).toHaveLength(1);
  });
  it('permite otra edición con el mismo título y distinto contenido', async () => {
    await addBook(book(), file);
    await addBook(book(), file);
    expect(await listBooks()).toHaveLength(2);
  });
  it('no excede la cuota cuando dos importaciones compiten por el espacio restante', async () => {
    const results = await Promise.allSettled([
      addBook(book({ size: 600_000_000 }), file), addBook(book({ size: 600_000_000 }), file),
    ]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect((await listBooks()).reduce((sum, item) => sum + item.size, 0)).toBeLessThanOrEqual(LIMITS.maxLibraryBytes);
  });
  it('eliminar libera el espacio y borra el avance junto con el archivo', async () => {
    const original = book({ size: LIMITS.maxLibraryBytes });
    await addBook(original, file);
    await saveProgress(original.id, { format: 'pdf', page: 2 }, 0);
    await deleteBook(original.id);
    await expect(readBook(original.id)).rejects.toThrow('ya no está');
    await expect(addBook(book({ size: LIMITS.maxLibraryBytes }), file)).resolves.toMatchObject({ duplicate: false });
  });
  it('editar la ficha no reemplaza el progreso ni el contenido', async () => {
    const original = book();
    await addBook(original, file);
    await saveProgress(original.id, { format: 'pdf', page: 2 }, 0);
    await editBook(original.id, { title: ' Nuevo título ', author: 'Autora', status: 'finished' });
    expect(await readBook(original.id)).toMatchObject({ title: 'Nuevo título', progress: { position: { page: 2 } }, status: 'finished' });
  });
});

describe('continuidad de lectura', () => {
  it('persiste la posición y rechaza una escritura de otra pestaña con versión antigua', async () => {
    const original = book();
    await addBook(original, file);
    const saved = await saveProgress(original.id, { format: 'pdf', page: 4 }, 0);
    expect(saved.status).toBe('reading');
    await expect(saveProgress(original.id, { format: 'pdf', page: 2 }, 0)).rejects.toBeInstanceOf(ProgressConflict);
    expect((await readBook(original.id)).progress?.position).toEqual({ format: 'pdf', page: 4 });
  });
  it('permite volver a una página anterior con la versión vigente', async () => {
    const original = book();
    await addBook(original, file);
    await saveProgress(original.id, { format: 'pdf', page: 4 }, 0);
    await saveProgress(original.id, { format: 'pdf', page: 2 }, 1);
    expect((await readBook(original.id)).progress).toMatchObject({ position: { page: 2 }, version: 2 });
  });
  it('rechaza posiciones incompatibles y páginas inválidas', async () => {
    const original = book();
    await addBook(original, file);
    await expect(saveProgress(original.id, { format: 'pdf', page: -1 }, 0)).rejects.toThrow('no es válida');
    await expect(saveProgress(original.id, { format: 'epub', cfi: 'epubcfi(/6/2)' }, 0)).rejects.toThrow('no es válida');
  });
});

describe('límites de importación', () => {
  it('acepta el límite exacto y extensiones en mayúsculas', () => expect(validateFile('LIBRO.PDF', 50_000_000)).toBe('pdf'));
  it('rechaza archivos que superan el límite por un byte', () => expect(() => validateFile('libro.epub', 50_000_001)).toThrow('50 MB'));
  it('rechaza archivos vacíos y formatos no admitidos', () => {
    expect(() => validateFile('libro.pdf', 0)).toThrow('vacío');
    expect(() => validateFile('libro.mobi', 100)).toThrow('PDF o EPUB');
  });
});
