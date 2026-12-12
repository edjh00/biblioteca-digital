import { zipSync, strToU8 } from 'fflate';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

export async function demoFile(format: 'pdf' | 'epub'): Promise<File> {
  if (format === 'pdf') {
    const pdf = await PDFDocument.create();
    pdf.setTitle('Un lugar para tus historias');
    pdf.setAuthor('Biblioteca Digital');
    const font = await pdf.embedFont(StandardFonts.TimesRoman);
    const sections = [
      ['Un lugar para tus historias', 'Este libro de ejemplo fue creado para probar tu biblioteca.', 'Cada lectura comienza con una pagina y un poco de curiosidad.'],
      ['El placer de volver', 'Cierra este libro y vuelve a abrirlo.', 'Tu biblioteca recordara esta pagina en este navegador.'],
      ['Tu siguiente lectura', 'Ahora puedes importar tus propios archivos PDF y EPUB.', 'Este texto de demostracion se distribuye bajo CC0.'],
    ];
    sections.forEach((lines, index) => {
      const page = pdf.addPage([595, 842]);
      page.drawText(lines[0], { x: 60, y: 700, size: 27, font, color: rgb(.08, .24, .2) });
      lines.slice(1).forEach((line, lineIndex) => page.drawText(line, { x: 60, y: 630 - lineIndex * 30, size: 14, font }));
      page.drawText(String(index + 1), { x: 292, y: 55, size: 12, font });
    });
    return new File([new Uint8Array(await pdf.save())], 'un-lugar-para-tus-historias.pdf', { type: 'application/pdf' });
  }
  const chapter = (title: string, text: string) => strToU8(`<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" lang="es"><head><title>${title}</title><style>body{font-family:Georgia,serif;line-height:1.8;padding:1.5em}h1{font-weight:normal;line-height:1.2}p{margin:1.3em 0}</style></head><body><h1>${title}</h1>${text}</body></html>`);
  const archive = zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8('<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
    'EPUB/package.opf': strToU8('<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" unique-identifier="id" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:biblioteca-demo-1</dc:identifier><dc:title>El arte de hacer una pausa</dc:title><dc:creator>Biblioteca Digital</dc:creator><dc:language>es</dc:language><dc:rights>CC0</dc:rights><meta property="dcterms:modified">2026-12-08T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="uno.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="dos.xhtml" media-type="application/xhtml+xml"/><item id="c3" href="tres.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/><itemref idref="c3"/></spine></package>'),
    'EPUB/nav.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contenido</title></head><body><nav epub:type="toc"><ol><li><a href="uno.xhtml">Un pequeño comienzo</a></li><li><a href="dos.xhtml">Encontrar el ritmo</a></li><li><a href="tres.xhtml">Volver a las palabras</a></li></ol></nav></body></html>'),
    'EPUB/uno.xhtml': chapter('Un pequeño comienzo', '<p>Hay un momento del día en que todo puede esperar. La taza descansa sobre la mesa, el ruido queda al otro lado de la ventana y un libro abre una puerta pequeña.</p><p>No hace falta disponer de una tarde entera. A veces bastan unas páginas para encontrar una idea que nos acompañe durante horas.</p><p>Esta biblioteca nace para cuidar ese momento: reunir tus historias y recordar dónde las dejaste.</p><p>Este es un texto original de demostración, disponible bajo CC0. Usa los controles inferiores para pasar al siguiente capítulo.</p>'),
    'EPUB/dos.xhtml': chapter('Encontrar el ritmo', '<p>Leer también es aprender a detenerse. Una frase puede pedir una segunda mirada; un párrafo, unos minutos de silencio.</p><p>Puedes cambiar el tamaño de la letra o elegir un fondo sepia. Las palabras se acomodan al espacio y tu posición sigue siendo parte del libro.</p><p>Prueba a cerrar el lector aquí. Cuando vuelvas, la biblioteca recuperará la última ubicación guardada en este navegador.</p>'),
    'EPUB/tres.xhtml': chapter('Volver a las palabras', '<p>Una biblioteca personal se construye lentamente. Un libro que alguien recomendó, otro que esperó su momento, uno más al que siempre queremos volver.</p><p>Ahora puedes importar tus propios PDF y EPUB y comenzar tu colección.</p><p>Que siempre encuentres una historia que merezca una pausa.</p>'),
  });
  return new File([new Uint8Array(archive)], 'el-arte-de-hacer-una-pausa.epub', { type: 'application/epub+zip' });
}
