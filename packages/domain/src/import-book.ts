import { LIMITS, validateFile, type LibraryBook } from './index.js';
import { unzipSync, strFromU8, Unzip, UnzipInflate } from 'fflate';

export async function fingerprint(buffer: ArrayBuffer) {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function xml(text: string, parse: ParseXml) {
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error('El EPUB contiene declaraciones XML no admitidas.');
  const document = parse(text);
  if (document.getElementsByTagName('parsererror').length) throw new Error('La estructura del EPUB no es válida.');
  return document;
}

export function unpackEpub(buffer: ArrayBuffer): Record<string, Uint8Array> {
  const bytes = new Uint8Array(buffer);
  let total = 0;
  let count = 0;
  const expected = new Map<string, number>();
  // Read the central directory without inflating any entries.
  unzipSync(bytes, { filter(entry) {
    count++;
    total += entry.originalSize;
    if (count > LIMITS.maxEpubEntries || total > LIMITS.maxExpandedEpubBytes) {
      throw new Error('El EPUB supera el límite de contenido descomprimido (200 MB o 2000 entradas).');
    }
    if (expected.has(entry.name) || entry.name.startsWith('/') || entry.name.includes('\\') || entry.name.includes(':') || entry.name.split('/').includes('..')) throw new Error('El EPUB contiene rutas duplicadas o no válidas.');
    expected.set(entry.name, entry.originalSize);
    return false;
  } });
  const archive: Record<string, Uint8Array> = Object.create(null);
  let actualTotal = 0;
  let completed = 0;
  const seen = new Set<string>();
  const stream = new Unzip(file => {
    if (!expected.has(file.name) || seen.has(file.name)) throw new Error('La estructura del ZIP no coincide con su índice.');
    seen.add(file.name);
    const parts: Uint8Array[] = [];
    let actualSize = 0;
    const keep = file.name === 'mimetype' || file.name === 'META-INF/container.xml' || file.name.endsWith('.opf');
    file.ondata = (error, chunk, final) => {
      if (error) throw new Error('No se pudo descomprimir el EPUB.');
      actualTotal += chunk.byteLength;
      actualSize += chunk.byteLength;
      if (actualTotal > LIMITS.maxExpandedEpubBytes || actualSize > expected.get(file.name)!) throw new Error('El contenido descomprimido supera los límites del EPUB.');
      if (keep) parts.push(chunk);
      if (final) {
        if (actualSize !== expected.get(file.name)) throw new Error('El EPUB contiene una entrada incompleta.');
        completed++;
        const content = new Uint8Array(keep ? actualSize : 0);
        let offset = 0;
        for (const part of parts) { content.set(part, offset); offset += part.byteLength; }
        archive[file.name] = content;
      }
    };
    file.start();
  });
  stream.register(UnzipInflate);
  // Bound output allocations even if ZIP size declarations have been forged.
  for (let offset = 0; offset < bytes.length; offset += 16_384) stream.push(bytes.subarray(offset, offset + 16_384), offset + 16_384 >= bytes.length);
  if (completed !== expected.size) throw new Error('El EPUB está incompleto.');
  return archive;
}

export type ParseXml = (text: string) => Document;
const browserXml: ParseXml = text => new DOMParser().parseFromString(text, 'application/xml');

export function inspectEpub(buffer: ArrayBuffer, parse: ParseXml = browserXml): { title: string; author: string } {
  const archive = unpackEpub(buffer);
  if (!archive.mimetype || strFromU8(archive.mimetype).trim() !== 'application/epub+zip') throw new Error('El archivo no es un EPUB válido.');
  if (archive['META-INF/encryption.xml'] || archive['META-INF/rights.xml']) throw new Error('Solo se admiten EPUB sin DRM ni contenido cifrado.');
  const container = archive['META-INF/container.xml'];
  if (!container) throw new Error('Falta el contenedor del EPUB.');
  const path = xml(strFromU8(container), parse).getElementsByTagNameNS('*', 'rootfile')[0]?.getAttribute('full-path');
  if (!path || !archive[path]) throw new Error('No se encuentra el índice del EPUB.');
  const opf = xml(strFromU8(archive[path]), parse);
  const version = opf.documentElement.getAttribute('version') ?? '';
  if (!version.startsWith('2.') && !version.startsWith('3.')) throw new Error('Solo se admiten EPUB 2 y EPUB 3.');
  if (Array.from(opf.getElementsByTagNameNS('*', 'meta')).some(meta =>
    (meta.getAttribute('property') === 'rendition:layout' && meta.textContent?.trim() === 'pre-paginated') ||
    (meta.getAttribute('name') === 'fixed-layout' && meta.getAttribute('content') === 'true')) ||
    Array.from(opf.getElementsByTagNameNS('*', 'itemref')).some(item => item.getAttribute('properties')?.includes('rendition:layout-pre-paginated'))) {
    throw new Error('Los EPUB de maquetación fija estarán disponibles en una etapa posterior.');
  }
  const manifest = Array.from(opf.getElementsByTagNameNS('*', 'item'));
  if (manifest.some(item => /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(item.getAttribute('href') ?? ''))) throw new Error('El EPUB debe incluir sus recursos dentro del archivo.');
  for (const item of manifest) {
    const href = item.getAttribute('href');
    if (!href) throw new Error('El EPUB contiene un recurso sin ruta.');
    const resourcePath = decodeURIComponent(new URL(href, `https://epub.invalid/${path}`).pathname.slice(1));
    if (!(resourcePath in archive)) throw new Error('El EPUB está incompleto: falta un recurso del libro.');
  }
  const ids = new Set(manifest.map(item => item.getAttribute('id')));
  if (Array.from(opf.getElementsByTagNameNS('*', 'itemref')).some(item => !ids.has(item.getAttribute('idref')))) throw new Error('El EPUB tiene un índice de capítulos no válido.');
  if (!opf.getElementsByTagNameNS('*', 'spine')[0] || !opf.getElementsByTagNameNS('*', 'itemref').length) throw new Error('El EPUB no contiene capítulos para leer.');
  if (manifest.some(item => /scripted|remote-resources/.test(item.getAttribute('properties') ?? '') ||
    /^(audio|video)\//.test(item.getAttribute('media-type') ?? '') || item.hasAttribute('media-overlay'))) {
    throw new Error('Este EPUB incluye contenido interactivo o multimedia no compatible.');
  }
  return {
    title: opf.getElementsByTagNameNS('*', 'title')[0]?.textContent?.trim() ?? '',
    author: opf.getElementsByTagNameNS('*', 'creator')[0]?.textContent?.trim() ?? '',
  };
}

export async function prepareBook(file: File, buffer: ArrayBuffer, hash: string, parse: ParseXml = browserXml): Promise<LibraryBook> {
  const format = validateFile(file.name, file.size);
  let title = file.name.replace(/\.(pdf|epub)$/i, '');
  let author = '';
  if (format === 'pdf') {
    if (!new TextDecoder().decode(buffer.slice(0, 5)).startsWith('%PDF-')) throw new Error('El archivo no contiene un PDF válido.');
    try {
      const { PDFDocument } = await import('pdf-lib');
      const pdf = await PDFDocument.load(new Uint8Array(buffer));
      if (!pdf.getPageCount()) throw new Error('Sin páginas');
      title = pdf.getTitle()?.trim() || title;
      author = pdf.getAuthor()?.trim() || '';
    } catch (error) {
      if (error instanceof Error && /encrypt/i.test(error.message)) throw new Error('Solo se admiten PDF sin contraseña ni cifrado.');
      throw new Error('No se pudo validar el PDF. Puede estar dañado o no ser compatible.');
    }
  } else {
    const metadata = inspectEpub(buffer, parse);
    title = metadata.title || title;
    author = metadata.author;
  }
  return { id: crypto.randomUUID(), title: title.slice(0, 300), author: author.slice(0, 200), format, size: file.size, hash, hasFile: true, source: 'upload',
    addedAt: new Date().toISOString(), status: 'pending' };
}
