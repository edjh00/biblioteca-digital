import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, Minus, Plus, Check, AlertCircle } from 'lucide-react';
import type { LibraryBook, Position } from '@biblioteca/domain';
import { GlobalWorkerOptions, getDocument, TextLayer, type PDFDocumentProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import ePub, { type Rendition } from 'epubjs';
import { readBook, saveProgress, ProgressConflict } from './library';
import { pendingKey } from './api';
import 'pdfjs-dist/web/pdf_viewer.css';

GlobalWorkerOptions.workerSrc = workerUrl;
type Theme = 'light' | 'sepia' | 'dark';
type Pending = { position: Position; version: number };

function pendingProgress(book: LibraryBook): Pending | undefined {
  try {
    const raw = localStorage.getItem(pendingKey(book.id));
    const pending = raw ? JSON.parse(raw) as Pending : undefined;
    if (pending && Number.isSafeInteger(pending.version) && pending.version >= 0 && pending.position.format === book.format) return pending;
  } catch { /* The server remains the source when a local recovery record is unavailable. */ }
  return undefined;
}

export default function Reader({ book, onClose, onReopen }: {
  book: LibraryBook; onClose: () => void; onReopen: (book: LibraryBook) => void;
}) {
  const [data, setData] = useState<ArrayBuffer>();
  const [error, setError] = useState('');
  const [theme, setTheme] = useState<Theme>('light');
  const [pending] = useState(() => pendingProgress(book));
  const [recoveryKey] = useState(() => pendingKey(book.id));
  const [saveState, setSaveState] = useState(pending ? 'Progreso pendiente de sincronizar' : 'Guardado en tu cuenta');
  const [conflict, setConflict] = useState<LibraryBook>();
  const [start] = useState(() => pending?.position ?? book.progress?.position);
  const version = useRef(pending?.version ?? book.progress?.version ?? 0);
  const position = useRef<Position | undefined>(start);
  const queued = useRef<Position | undefined>(undefined);
  const saving = useRef(false);
  const blocked = useRef(false);
  const alive = useRef(true);
  const lastSaved = useRef(JSON.stringify(book.progress?.position));

  useEffect(() => {
    alive.current = true;
    let cancelled = false;
    void readBook(book.id).then(stored => stored.file.arrayBuffer()).then(buffer => {
      if (!cancelled) setData(buffer);
    }).catch(cause => { if (!cancelled) setError(cause instanceof Error ? cause.message : 'No se pudo abrir el libro.'); });
    return () => { cancelled = true; alive.current = false; };
  }, [book.id]);

  const persist = useCallback(async () => {
    if (saving.current || blocked.current) return;
    saving.current = true;
    while (queued.current && !blocked.current) {
      const next = queued.current;
      queued.current = undefined;
      if (JSON.stringify(next) === lastSaved.current) continue;
      try {
        try { localStorage.setItem(recoveryKey, JSON.stringify({ position: queued.current ?? next, version: version.current })); } catch { /* Try the server even if localStorage is full. */ }
        const updated = await saveProgress(book.id, next, version.current);
        version.current = updated.progress!.version;
        lastSaved.current = JSON.stringify(next);
        try {
          if (queued.current) localStorage.setItem(recoveryKey, JSON.stringify({ position: queued.current, version: version.current }));
          else localStorage.removeItem(recoveryKey);
        } catch { /* Best effort cleanup. */ }
        if (alive.current) setSaveState(queued.current ? 'Guardando…' : 'Guardado en tu cuenta');
      } catch (cause) {
        if (cause instanceof ProgressConflict) {
          blocked.current = true;
          if (alive.current) setConflict(cause.latest);
        } else {
          if (alive.current) setSaveState('Progreso pendiente de sincronizar. Reintentaremos al conectar.');
        }
        queued.current ??= next;
        break;
      }
    }
    saving.current = false;
  }, [book.id, recoveryKey]);

  const move = useCallback((next: Position) => {
    position.current = next;
    if (JSON.stringify(next) === lastSaved.current && !queued.current) return;
    queued.current = next;
    try { localStorage.setItem(recoveryKey, JSON.stringify({ position: next, version: version.current })); } catch { /* Best effort recovery. */ }
    if (alive.current) setSaveState('Guardando…');
    void persist();
  }, [persist, recoveryKey]);

  useEffect(() => {
    const retry = () => { void persist(); };
    const timer = window.setInterval(retry, 10_000);
    window.addEventListener('online', retry);
    window.addEventListener('pagehide', retry);
    return () => { clearInterval(timer); window.removeEventListener('online', retry); window.removeEventListener('pagehide', retry); };
  }, [persist]);

  return <div className={`reader reader-${theme}`}>
    <header className="reader-header">
      <button className="button ghost" onClick={onClose}><ArrowLeft size={18} /> Biblioteca</button>
      <div className="reader-title"><strong>{book.title}</strong><span>{book.author || 'Autor no indicado'}</span></div>
      {book.format === 'epub' && <label className="theme-control">Apariencia<select value={theme} onChange={event => setTheme(event.target.value as Theme)}><option value="light">Claro</option><option value="sepia">Sepia</option><option value="dark">Oscuro</option></select></label>}
    </header>
    {error ? <div className="reader-error" role="alert"><AlertCircle /><h2>No pudimos abrir este libro</h2><p>{error}</p><button className="button primary" onClick={onClose}>Volver a la biblioteca</button></div>
      : !data ? <p className="loading">Preparando tu lectura…</p>
      : book.format === 'pdf' ? <PdfReader data={data} initial={start?.format === 'pdf' ? start.page : 1} onMove={move} onError={setError} />
      : <EpubReader data={data} initial={start?.format === 'epub' ? start.cfi : undefined} theme={theme} onMove={move} onError={setError} />}
    <footer className="reader-footer" aria-live="polite"><Check size={14} /><span>{saveState}</span>{saveState.startsWith('Progreso pendiente') && <button className="text-button" onClick={() => void persist()}>Reintentar</button>}</footer>
    {conflict && <div className="modal-backdrop"><section className="modal" role="dialog" aria-modal="true" aria-labelledby="conflict-title"><span className="eyebrow">Avance actualizado</span><h2 id="conflict-title">Hay otro avance guardado</h2><p>Hay una posición más reciente guardada. Elige cuál quieres conservar.</p><div className="modal-actions"><button autoFocus className="button secondary" onClick={() => { try { localStorage.removeItem(recoveryKey); } catch { /* Best effort. */ } onReopen(conflict); }}>Recuperar avance guardado</button><button className="button primary" onClick={() => { version.current = conflict.progress?.version ?? 0; blocked.current = false; setConflict(undefined); if (position.current) { queued.current = position.current; void persist(); } }}>Conservar mi posición</button></div></section></div>}
  </div>;
}

function PdfReader({ data, initial, onMove, onError }: {
  data: ArrayBuffer; initial: number; onMove: (position: Position) => void; onError: (error: string) => void;
}) {
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [page, setPage] = useState(initial);
  const [zoom, setZoom] = useState(1);
  const [busy, setBusy] = useState(true);
  const [width, setWidth] = useState(800);
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const text = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const task = getDocument({ data: data.slice(0) });
    let cancelled = false;
    void task.promise.then(document => { if (!cancelled) { setPdf(document); setPage(Math.min(Math.max(1, initial), document.numPages)); } })
      .catch(() => { if (!cancelled) onError('El PDF no se pudo representar. Comprueba que no esté dañado.'); });
    return () => { cancelled = true; void task.destroy(); };
  }, [data, initial, onError]);

  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const observer = new ResizeObserver(entries => setWidth(Math.max(240, entries[0].contentRect.width - 48)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!pdf || !canvas.current || !text.current) return;
    let cancelled = false;
    let render: ReturnType<Awaited<ReturnType<PDFDocumentProxy['getPage']>>['render']> | undefined;
    let textLayer: TextLayer | undefined;
    setBusy(true);
    void (async () => {
      const documentPage = await pdf.getPage(page);
      if (cancelled || !canvas.current || !text.current) return;
      const base = documentPage.getViewport({ scale: 1 });
      const scale = Math.min(width, 960) / base.width * zoom;
      const viewport = documentPage.getViewport({ scale });
      const ratio = Math.min(devicePixelRatio || 1, 2);
      const element = canvas.current;
      element.width = Math.floor(viewport.width * ratio);
      element.height = Math.floor(viewport.height * ratio);
      element.style.width = `${viewport.width}px`;
      element.style.height = `${viewport.height}px`;
      const layer = text.current;
      layer.innerHTML = '';
      layer.style.setProperty('--scale-factor', String(scale));
      layer.style.setProperty('--total-scale-factor', String(scale));
      layer.style.width = `${viewport.width}px`;
      layer.style.height = `${viewport.height}px`;
      render = documentPage.render({ canvas: element, viewport, transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0] });
      await render.promise;
      if (cancelled) return;
      textLayer = new TextLayer({ textContentSource: documentPage.streamTextContent(), container: layer, viewport });
      await textLayer.render();
      if (!cancelled) { setBusy(false); onMove({ format: 'pdf', page }); }
    })().catch(cause => {
      if (!cancelled && cause?.name !== 'RenderingCancelledException') onError('Ocurrió un error al dibujar esta página.');
    });
    return () => { cancelled = true; render?.cancel(); textLayer?.cancel(); };
  }, [pdf, page, width, zoom, onMove, onError]);

  return <><div className="pdf-stage" ref={frame} aria-busy={busy}><div className="pdf-page"><canvas ref={canvas} aria-label={`Página ${page} del libro`} /><div className="textLayer" ref={text} /></div></div>
    <nav className="reading-controls" aria-label="Controles del PDF"><button aria-label="Página anterior" disabled={!pdf || page <= 1 || busy} onClick={() => setPage(value => value - 1)}><ChevronLeft /></button><label>Página <input aria-label="Número de página" type="number" min={1} max={pdf?.numPages ?? 1} value={page} onChange={event => { const value = Number(event.target.value); if (pdf && value >= 1 && value <= pdf.numPages) setPage(Math.floor(value)); }} /> de {pdf?.numPages ?? '…'}</label><button aria-label="Página siguiente" disabled={!pdf || page >= pdf.numPages || busy} onClick={() => setPage(value => value + 1)}><ChevronRight /></button><span className="control-divider" /><button aria-label="Reducir zoom" disabled={zoom <= .6} onClick={() => setZoom(value => Math.max(.6, value - .2))}><Minus size={18} /></button><span>{Math.round(zoom * 100)}%</span><button aria-label="Aumentar zoom" disabled={zoom >= 2} onClick={() => setZoom(value => Math.min(2, value + .2))}><Plus size={18} /></button></nav></>;
}

function EpubReader({ data, initial, theme, onMove, onError }: {
  data: ArrayBuffer; initial?: string; theme: Theme; onMove: (position: Position) => void; onError: (error: string) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const rendition = useRef<Rendition | undefined>(undefined);
  const [ready, setReady] = useState(false);
  const [fontSize, setFontSize] = useState(100);
  const [chapter, setChapter] = useState('Preparando capítulos…');

  useEffect(() => {
    if (!container.current) return;
    let cancelled = false;
    const book = ePub(data.slice(0));
    // Apply the policy before EPUB.js serializes each chapter into its sandboxed frame.
    book.spine.hooks.content.register((document: Document) => {
      const meta = document.createElement('meta');
      meta.setAttribute('http-equiv', 'Content-Security-Policy');
      meta.setAttribute('content', "default-src 'none'; img-src blob: data:; style-src 'unsafe-inline' blob: data:; font-src blob: data:; script-src 'none'; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'");
      document.head?.prepend(meta);
      document.querySelectorAll('script,iframe,object,embed,form,base').forEach(element => element.remove());
      document.querySelectorAll('*').forEach(element => {
        for (const attribute of Array.from(element.attributes)) {
          if (/^on/i.test(attribute.name) || /^(?:javascript|https?|\/\/):?/i.test(attribute.value.trim()) && /^(?:src|href|xlink:href|action)$/i.test(attribute.name)) element.removeAttribute(attribute.name);
        }
      });
    });
    const view = book.renderTo(container.current, { width: '100%', height: '100%', spread: 'none', flow: 'paginated', allowScriptedContent: false });
    rendition.current = view;
    view.themes.register('light', { body: { color: '#26342e', background: '#ffffff' } });
    view.themes.register('sepia', { body: { color: '#493d2a', background: '#f4ecd9' } });
    view.themes.register('dark', { body: { color: '#e4e7e4', background: '#1c2521' } });
    view.on('relocated', (location: { start: { cfi: string; displayed: { page: number; total: number } }; atStart: boolean; atEnd: boolean }) => {
      if (cancelled) return;
      setChapter(`Sección · ${location.start.displayed.page} de ${location.start.displayed.total}`);
      onMove({ format: 'epub', cfi: location.start.cfi });
    });
    void view.display(initial).then(() => { if (!cancelled) setReady(true); }).catch(() => {
      if (!cancelled) onError('No se pudo abrir este EPUB o recuperar su ubicación.');
    });
    return () => { cancelled = true; rendition.current = undefined; view.destroy(); book.destroy(); };
  }, [data, initial, onMove, onError]);

  useEffect(() => { if (ready) rendition.current?.themes.select(theme); }, [theme, ready]);
  useEffect(() => { if (ready) rendition.current?.themes.fontSize(`${fontSize}%`); }, [fontSize, ready]);
  const navigate = (direction: 'prev' | 'next') => { void rendition.current?.[direction]().catch(() => onError('No se pudo abrir la siguiente sección.')); };

  return <><div className="epub-stage" ref={container} aria-label="Contenido del EPUB" /><nav className="reading-controls" aria-label="Controles del EPUB"><button disabled={!ready} aria-label="Página anterior" onClick={() => navigate('prev')}><ChevronLeft /></button><span>{chapter}</span><button disabled={!ready} aria-label="Página siguiente" onClick={() => navigate('next')}><ChevronRight /></button><span className="control-divider" /><button disabled={fontSize <= 80 || !ready} aria-label="Reducir letra" onClick={() => setFontSize(value => value - 10)}><Minus size={18} /></button><span>Aa {fontSize}%</span><button disabled={fontSize >= 180 || !ready} aria-label="Aumentar letra" onClick={() => setFontSize(value => value + 10)}><Plus size={18} /></button></nav></>;
}
