// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { File } from 'node:buffer';
import { zipSync, strToU8, unzipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { inspectEpub, prepareBook, unpackEpub } from '../apps/web/src/import-book';

function epub(extra: Record<string, Uint8Array> = {}, metadata = ''): ArrayBuffer {
  return new Uint8Array(zipSync({
    mimetype: strToU8('application/epub+zip'),
    'META-INF/container.xml': strToU8('<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>'),
    'book.opf': strToU8(`<package version="3.0"><metadata><title>Una historia</title><creator>Autora</creator>${metadata}</metadata><manifest><item id="c1" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>`),
    'chapter.xhtml': strToU8('<html><body><p>Hola</p></body></html>'), ...extra,
  })).buffer;
}

describe('validación del contenido', () => {
  it('lee metadatos de un EPUB válido', () => expect(inspectEpub(epub())).toEqual({ title: 'Una historia', author: 'Autora' }));
  it('rechaza EPUB con cifrado', () => expect(() => inspectEpub(epub({ 'META-INF/encryption.xml': strToU8('<encryption/>') }))).toThrow('sin DRM'));
  it('rechaza EPUB de maquetación fija', () => expect(() => inspectEpub(epub({}, '<meta property="rendition:layout">pre-paginated</meta>'))).toThrow('maquetación fija'));
  it('rechaza rutas que salen del archivo', () => expect(() => inspectEpub(epub({ '../outside': strToU8('invalid') }))).toThrow('rutas'));
  it('rechaza un ZIP truncado', () => { const data = epub(); expect(() => inspectEpub(data.slice(0, data.byteLength - 40))).toThrow(); });
  it('rechaza contenido multimedia declarado', () => {
    const files = unzipSync(new Uint8Array(epub()));
    files['book.opf'] = strToU8('<package version="3.0"><manifest><item id="c1" href="chapter.xhtml" media-type="audio/mpeg"/></manifest><spine><itemref idref="c1"/></spine></package>');
    expect(() => inspectEpub(new Uint8Array(zipSync(files)).buffer)).toThrow('multimedia');
  });
  it('corta la extracción de un ZIP con tamaños falsificados', () => {
    const bytes = new Uint8Array(epub({ 'large.txt': strToU8('x'.repeat(100_000)) }));
    const view = new DataView(bytes.buffer);
    for (let offset = 0; offset < bytes.length - 46; offset++) {
      if (view.getUint32(offset, true) === 0x02014b50 && view.getUint32(offset + 24, true) === 100_000) view.setUint32(offset + 24, 1, true);
    }
    expect(() => unpackEpub(bytes.buffer)).toThrow();
  });
  it('rechaza un archivo con extensión PDF pero contenido distinto', async () => {
    const file = new File(['texto'], 'fake.pdf');
    await expect(prepareBook(file as unknown as globalThis.File, await file.arrayBuffer(), 'hash')).rejects.toThrow('PDF válido');
  });
  it('acepta un PDF real y extrae su título', async () => {
    const document = await PDFDocument.create(); document.addPage(); document.setTitle('Título real');
    const file = new File([await document.save()], 'real.pdf');
    await expect(prepareBook(file as unknown as globalThis.File, await file.arrayBuffer(), 'hash')).resolves.toMatchObject({ title: 'Título real', format: 'pdf' });
  });
});
