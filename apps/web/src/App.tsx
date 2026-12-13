import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { BookOpen, Feather, Library, Search, Plus, HardDrive, Upload, MoreHorizontal, X, CheckCircle2, Clock3, BookMarked, ArrowUpRight, FileText } from 'lucide-react';
import { formatBytes, LIMITS, validateFile, type LibraryBook, type ReadingStatus } from '@biblioteca/domain';
import { uploadBook, attachBookFile, deleteBook, editBook, getBook, listBooks, saveProgress, searchCatalog, saveCatalogBook, catalogReader, type CatalogItem } from './library';
import type { Account } from './api';
import * as localLibrary from './local-library';

const Reader = lazy(() => import('./Reader'));
const statusNames: Record<ReadingStatus, string> = { pending: 'Por leer', reading: 'Leyendo', finished: 'Terminado' };
type Notice = { message: string; book?: LibraryBook; error?: boolean };

export default function App({ account, onLogout }: { account: Account; onLogout: () => Promise<void> }) {
  const [localBooks, setLocalBooks] = useState<LibraryBook[]>([]);
  useEffect(() => { void localLibrary.listBooks().then(setLocalBooks).catch(() => undefined); }, []);
  const [books, setBooks] = useState<LibraryBook[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | ReadingStatus>('all');
  const [format, setFormat] = useState('all');
  const [active, setActive] = useState<LibraryBook>();
  const [session, setSession] = useState(0);
  const [editing, setEditing] = useState<LibraryBook>();
  const [notice, setNotice] = useState<Notice>();
  const [busy, setBusy] = useState('');
  const [dragging, setDragging] = useState(false);
  const [catalogMode, setCatalogMode] = useState(false);
  const [catalogQuery, setCatalogQuery] = useState('');
  const [catalogResults, setCatalogResults] = useState<CatalogItem[]>([]);
  const [attachTarget, setAttachTarget] = useState<string>();
  const [readerEmbed, setReaderEmbed] = useState<{ url: string; title: string; loanRequired: boolean }>();
  const input = useRef<HTMLInputElement>(null);
  const importing = useRef(false);

  const refresh = useCallback(async () => {
    try { setBooks(await listBooks()); } catch (cause) { setNotice({ message: message(cause), error: true }); }
    finally { setLoaded(true); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => { const reload = () => { if (!document.hidden) void refresh(); }; document.addEventListener('visibilitychange', reload); return () => document.removeEventListener('visibilitychange', reload); }, [refresh]);

  const importFile = async (file: File) => {
    if (importing.current) return;
    importing.current = true;
    setBusy('Comprobando archivo…');
    setNotice(undefined);
    try {
      validateFile(file.name, file.size);
      setBusy('Subiendo y validando tu libro…');
      const saved = attachTarget ? { book: await attachBookFile(attachTarget, file), duplicate: false } : await uploadBook(file);
      setAttachTarget(undefined);
      setNotice({ message: saved.duplicate ? 'Este libro ya está en tu biblioteca.' : 'Tu libro está listo para leer.', book: saved.book });
      await refresh();
    } catch (cause) { setNotice({ message: message(cause), error: true }); }
    finally { importing.current = false; setBusy(''); setAttachTarget(undefined); if (input.current) input.current.value = ''; }
  };
  const example = async (type: 'pdf' | 'epub') => {
    try { const { demoFile } = await import('./demo'); await importFile(await demoFile(type)); } catch (cause) { setNotice({ message: message(cause), error: true }); }
  };
  const open = (book: LibraryBook) => { if (!book.hasFile) { if (book.externalId) void openCatalogReader({ externalId: book.externalId, isbn: book.isbn, title: book.title, externalUrl: book.externalUrl ?? 'https://openlibrary.org' }); return; } void getBook(book.id).then(fresh => { setSession(value => value + 1); setActive(fresh); }).catch(cause => setNotice({ message: message(cause), error: true })); };
  const remainingLocal = localBooks.filter(local => !books.some(book => book.hash === local.hash));
  const migrateLocal = async () => {
    if (importing.current) return;
    importing.current = true;
    let copied = 0;
    try {
      for (const book of remainingLocal) {
        setBusy(`Importando libros locales: ${copied + 1} de ${remainingLocal.length}…`);
        const stored = await localLibrary.readBook(book.id);
        const saved = await uploadBook(new File([stored.file], `libro.${book.format}`));
        if (!saved.duplicate) {
          if (book.progress) await saveProgress(saved.book.id, book.progress.position, 0);
          await editBook(saved.book.id, { title: book.title, author: book.author, status: book.status });
        }
        copied++;
      }
      setNotice({ message: `Se importaron ${copied} libros a tu cuenta. Los originales locales se conservaron.` });
    } catch (cause) { setNotice({ message: `Se importaron ${copied} libros. ${message(cause)} Los originales locales se conservaron.`, error: true }); }
    finally { importing.current = false; setBusy(''); await refresh(); }
  };
  const used = books.reduce((sum, book) => sum + book.size, 0);
  const reading = books.filter(book => book.status === 'reading').sort((a, b) => (b.progress?.updatedAt ?? '').localeCompare(a.progress?.updatedAt ?? ''));
  const term = query.trim().toLocaleLowerCase();
  const filtered = books.filter(book => (filter === 'all' || book.status === filter) && (format === 'all' || book.format === format) && `${book.title} ${book.author}`.toLocaleLowerCase().includes(term));
  const searchCatalogItems = async (event: React.FormEvent) => { event.preventDefault(); if (catalogQuery.trim().length < 2) return; setBusy('Buscando en Open Library…'); try { setCatalogResults(await searchCatalog(catalogQuery)); } catch (cause) { setNotice({ message: message(cause), error: true }); } finally { setBusy(''); } };
  const saveCatalogItem = async (item: CatalogItem) => { if (!item.externalId) return; setBusy('Guardando ficha…'); try { const saved = await saveCatalogBook(item); setNotice({ message: saved.duplicate ? 'Esta ficha ya está en tu biblioteca.' : 'Ficha guardada. Puedes consultar Open Library cuando quieras.', book: saved.book }); await refresh(); setCatalogResults(items => items.map(result => result.externalId === item.externalId ? { ...result, saved: true } : result)); } catch (cause) { setNotice({ message: message(cause), error: true }); } finally { setBusy(''); } };
  const openCatalogReader = async (item: Pick<CatalogItem, 'externalId' | 'isbn'> & { title: string; externalUrl: string }) => { if (!item.externalId) return; setBusy('Comprobando si se puede leer…'); try { const result = await catalogReader(item); if (result.available && result.url) setReaderEmbed({ url: result.url, title: item.title, loanRequired: !!result.loanRequired }); else setNotice({ message: `Open Library no ofrece una lectura en línea para «${item.title}» en este momento.` }); } catch (cause) { setNotice({ message: message(cause), error: true }); } finally { setBusy(''); } };

  if (active) return <Suspense fallback={<p className="loading">Abriendo el lector…</p>}><Reader key={`${active.id}:${session}`} book={active} onReopen={open} onClose={() => { setActive(undefined); void refresh(); }} /></Suspense>;

  return <div className="app-shell" onDragOver={event => { event.preventDefault(); if (!busy) setDragging(true); }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false); }} onDrop={event => { event.preventDefault(); setDragging(false); const file = event.dataTransfer.files[0]; if (file) void importFile(file); }}>
    <aside className="sidebar">
      <a className="brand" href="#" onClick={event => { event.preventDefault(); setFilter('all'); setQuery(''); setFormat('all'); setCatalogMode(false); }}><span className="brand-mark"><Feather size={22} strokeWidth={1.7} /></span><span className="inkie-wordmark">Inkie<span className="inkie-period">.</span><span className="brand-caption">TINTA EN RED</span></span></a>
      <span className="sidebar-label">MI ESPACIO</span>
      <nav aria-label="Biblioteca personal">
        {([{ id: 'all', label: 'Todos los libros', icon: Library }, { id: 'reading', label: 'Leyendo', icon: BookOpen }, { id: 'pending', label: 'Por leer', icon: Clock3 }, { id: 'finished', label: 'Terminados', icon: CheckCircle2 }] as const).map(item => <button key={item.id} className={`nav-item ${filter === item.id ? 'selected' : ''}`} onClick={() => setFilter(item.id)} aria-current={filter === item.id ? 'page' : undefined}><item.icon size={19} strokeWidth={1.7} /><span>{item.label}</span><span className="nav-count">{item.id === 'all' ? books.length : books.filter(book => book.status === item.id).length}</span></button>)}
      </nav>
      <div className="sidebar-bottom"><div className="storage-label"><HardDrive size={16} /><span>Almacenamiento de tu cuenta</span></div><div className="storage-track" role="progressbar" aria-label="Almacenamiento usado" aria-valuenow={used} aria-valuemin={0} aria-valuemax={LIMITS.maxLibraryBytes}><span style={{ width: `${used / LIMITS.maxLibraryBytes * 100}%` }} /></div><p>{formatBytes(used)} <span>de 1 GB</span></p><div className="local-note">Tus libros se guardan de forma privada en el servidor.</div></div>
    </aside>
    <div className="workspace">
      <header className="topbar"><span><strong className="topbar-brand">Inkie</strong><span className="topbar-slash">/</span> <strong>{catalogMode ? 'Descubrir libros' : filter === 'all' ? 'Todos los libros' : statusNames[filter]}</strong></span><div className="account-menu"><span title={account.email}>{account.email}</span><button className="text-button" disabled={!!busy} onClick={() => { void onLogout().catch(cause => setNotice({ message: message(cause), error: true })); }}>Cerrar sesión</button></div></header>
      <main>
        <section className="welcome"><div><span className="eyebrow">INKIE · TINTA EN RED</span><h1>Tus historias,<br />siempre a mano.</h1><p>Guarda tus libros y retoma cada lectura<br className="mobile-break" /> justo donde la dejaste.</p><div className="welcome-actions"><button disabled={!!busy} className="button primary" onClick={() => { setAttachTarget(undefined); input.current?.click(); }}><Plus size={19} /> Importar un libro</button><button disabled={!!busy} className="button secondary" onClick={() => setCatalogMode(value => !value)}><Search size={17} /> {catalogMode ? 'Cerrar catálogo' : 'Explorar libros'}</button></div></div><div className="hero-art" aria-hidden="true"><div className="art-orbit" /><div className="art-book art-book-back"><span>EL PLACER<br />DE LEER</span></div><div className="art-book art-book-front"><span className="art-book-small">UNA PÁGINA A LA VEZ</span><div className="art-line" /><span>Historias<br /><i>por descubrir.</i></span><div className="art-sun" /><span className="art-book-footer">INKIE · TINTA EN RED</span></div><span className="art-star">✳</span></div></section>
        <div className="library-summary"><span><BookMarked size={17} /> <strong>{books.length}</strong> {books.length === 1 ? 'libro en tu biblioteca' : 'libros en tu biblioteca'}</span><span><BookOpen size={17} /> <strong>{reading.length}</strong> en lectura</span><span><CheckCircle2 size={17} /> <strong>{books.filter(book => book.status === 'finished').length}</strong> terminados</span></div>
        {catalogMode && <section className="collection"><div className="section-title"><h2>Explorar Open Library</h2></div><p>Busca información bibliográfica. La disponibilidad puede cambiar; la lectura o préstamo ocurre en Open Library.</p><form className="library-tools" onSubmit={event => void searchCatalogItems(event)}><label className="search"><Search size={18} /><input minLength={2} maxLength={120} required value={catalogQuery} onChange={event => setCatalogQuery(event.target.value)} placeholder="Título o autor…" /></label><button className="button primary" disabled={!!busy}>Buscar</button></form><div className="book-grid">{catalogResults.map((item, index) => <article className="book-card" key={`${item.externalId ?? item.title}-${index}`}>{item.coverUrl ? <img className="book-cover" src={item.coverUrl} alt={`Portada de ${item.title}`} loading="lazy" /> : <div className="book-cover cover-0"><BookOpen className="cover-symbol" /></div>}<h3>{item.title}</h3><p className="book-author">{item.author || 'Autor no indicado'}{item.firstPublishYear ? ` · ${item.firstPublishYear}` : ''}</p><div className="book-meta"><span>{item.availability === 'readable' ? 'Lectura disponible' : item.availability === 'borrowable' ? 'Préstamo posible' : 'Disponibilidad por confirmar'}</span></div><div className="modal-actions"><button disabled={!!busy || !item.externalId} className="button primary" onClick={() => void openCatalogReader(item)}>Leer aquí</button><button disabled={!!busy || item.saved || !item.externalId} className="button secondary" onClick={() => void saveCatalogItem(item)}>{item.saved ? 'Guardado' : 'Guardar ficha'}</button><a className="text-button" href={item.externalUrl} target="_blank" rel="noopener noreferrer">Ver en Open Library ↗</a></div></article>)}</div></section>}        {notice && <div className={`notice ${notice.error ? 'notice-error' : ''}`} role={notice.error ? 'alert' : 'status'}><span>{notice.message}</span>{notice.book && <button className="text-button" onClick={() => open(notice.book!)}>Abrir libro</button>}<button className="icon-button" aria-label="Cerrar aviso" onClick={() => setNotice(undefined)}><X size={17} /></button></div>}
        {remainingLocal.length > 0 && <div className="notice"><span>Tienes {remainingLocal.length} libros locales que aún no están en esta cuenta. Se copiarán sus archivos y su avance.</span><button disabled={!!busy} className="text-button" onClick={() => void migrateLocal()}>Importar libros locales</button></div>}
        {busy && <div className="notice" role="status"><span className="spinner" />{busy}</div>}
        {reading.length > 0 && filter === 'all' && !query && format === 'all' && <section className="continue-section"><div className="section-title"><h2>Retoma tu lectura</h2><span>Un capítulo más</span></div><button className="continue-card" onClick={() => open(reading[0])}><div className="mini-cover"><BookOpen size={26} /></div><div><span className="eyebrow">CONTINUAR LEYENDO</span><h3>{reading[0].title}</h3><p>{reading[0].progress?.position.format === 'pdf' ? `Página ${reading[0].progress.position.page}` : 'Tu última ubicación guardada'} · {reading[0].author || 'Autor no indicado'}</p></div><ArrowUpRight size={24} /></button></section>}
        <section className="collection"><div className="section-title"><h2>{filter === 'all' ? 'Tu colección' : filter === 'pending' ? 'Tus próximas lecturas' : filter === 'reading' ? 'En lectura' : 'Libros terminados'}</h2><span>{filtered.length} {filtered.length === 1 ? 'libro' : 'libros'}</span></div><div className="library-tools"><label className="search"><Search size={18} /><input type="search" placeholder="Buscar por título o autor…" value={query} onChange={event => setQuery(event.target.value)} aria-label="Buscar por título o autor" /></label><select aria-label="Filtrar por formato" value={format} onChange={event => setFormat(event.target.value)}><option value="all">Todos los formatos</option><option value="pdf">PDF</option><option value="epub">EPUB</option></select></div>
          {!loaded ? <p className="loading">Abriendo tu biblioteca…</p> : books.length === 0 ? <div className="empty-state"><span className="empty-icon"><Library size={31} strokeWidth={1.4} /></span><h3>Una biblioteca que empieza contigo</h3><p>Importa tu primer libro y haz espacio para una buena historia.<br />También puedes arrastrar un archivo hasta aquí.</p><button className="button secondary" disabled={!!busy} onClick={() => input.current?.click()}><Upload size={17} /> Elegir un archivo</button><span className="file-hint">PDF y EPUB sin DRM · Hasta 50 MB por archivo</span><div className="demo-links"><span>¿Quieres probar primero?</span><button disabled={!!busy} onClick={() => void example('epub')}>EPUB de ejemplo</button><span>·</span><button disabled={!!busy} onClick={() => void example('pdf')}>PDF de ejemplo</button></div></div>
          : filtered.length === 0 ? <div className="empty-state compact"><Search size={26} /><h3>No encontramos libros</h3><p>Prueba con otro título o cambia los filtros.</p><button className="button secondary" onClick={() => { setQuery(''); setFormat('all'); setFilter('all'); }}>Ver todos los libros</button></div>
          : <div className="book-grid">{filtered.map(book => <article className="book-card" key={book.id}><button className={`book-cover cover-${parseInt((book.hash ?? book.id).slice(0, 2), 16) % 4}`} onClick={() => open(book)} aria-label={`${book.hasFile ? 'Leer' : 'Ver'} ${book.title}`}><span className="cover-format">{(book.format ?? 'FICHA').toUpperCase()}</span><BookOpen className="cover-symbol" size={30} strokeWidth={1} /><span className="cover-title">{book.title}</span><span className="cover-author">{book.author || 'Tu colección personal'}</span><span className="cover-rule" /></button><div className="book-heading"><h3><button onClick={() => open(book)}>{book.title}</button></h3><button className="icon-button" aria-label={`Editar ${book.title}`} onClick={() => setEditing(book)}><MoreHorizontal size={20} /></button></div><p className="book-author">{book.author || 'Autor no indicado'}</p><div className="book-meta"><span className={`status status-${book.status}`}>{statusNames[book.status]}</span><span>{book.hasFile ? formatBytes(book.size) : 'Sin archivo'}</span></div>{!book.hasFile && <button className="text-button" onClick={() => { setAttachTarget(book.id); input.current?.click(); }}>Añadir PDF o EPUB</button>}</article>)}</div>}
        </section><footer className="page-footer"><Feather size={16} /><span>Menos ruido. Más historias.</span><span className="footer-detail">Inkie · Tu biblioteca privada en red</span></footer>
      </main>
    </div>
    <input ref={input} type="file" accept=".pdf,.epub" className="sr-only" aria-label="Seleccionar libro PDF o EPUB" disabled={!!busy} onChange={event => { const file = event.target.files?.[0]; if (file) void importFile(file); }} />
    {dragging && <div className="drop-overlay"><Upload size={42} /><h2>Suelta tu próxima lectura aquí</h2><p>Un archivo PDF o EPUB de hasta 50 MB</p></div>}
    {readerEmbed && <BookReaderDialog embed={readerEmbed} onClose={() => setReaderEmbed(undefined)} />}
    {editing && <EditDialog book={editing} onClose={() => setEditing(undefined)} onSaved={async () => { setEditing(undefined); await refresh(); }} onError={cause => setNotice({ message: message(cause), error: true })} />}
  </div>;
}

function BookReaderDialog({ embed, onClose }: { embed: { url: string; title: string; loanRequired: boolean }; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} className="modal reader-dialog" style={{ width: 'min(1100px, 95vw)', height: 'min(850px, 92vh)', maxWidth: 'none' }} onCancel={onClose} onClose={onClose}>
    <div className="modal-heading"><span className="eyebrow">OPEN LIBRARY BOOKREADER</span><button className="icon-button" aria-label="Cerrar lector" onClick={onClose}><X size={20} /></button></div>
    <h2>{embed.title}</h2>
    {embed.loanRequired && <p>Este libro requiere préstamo. Inicia sesión en Open Library dentro del lector si te lo solicita.</p>}
    <iframe title={`Lector de ${embed.title}`} src={embed.url} style={{ width: '100%', height: 'calc(100% - 115px)', border: '1px solid #dfe5dc', borderRadius: 8 }} allow="fullscreen" allowFullScreen referrerPolicy="no-referrer" />
    <p className="reader-external"><a href={embed.url.replace('?ui=embed', '')} target="_blank" rel="noopener noreferrer">Si no carga el lector, abrirlo en Open Library ↗</a></p>
  </dialog>;
}

function EditDialog({ book, onClose, onSaved, onError }: { book: LibraryBook; onClose: () => void; onSaved: () => Promise<void>; onError: (cause: unknown) => void }) {
  const [title, setTitle] = useState(book.title);
  const [author, setAuthor] = useState(book.author);
  const [status, setStatus] = useState(book.status);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  const submit = async (remove = false) => {
    setBusy(true);
    try { if (remove) await deleteBook(book.id); else await editBook(book.id, { title, author, status }); await onSaved(); }
    catch (cause) { onError(cause); onClose(); } finally { setBusy(false); }
  };
  return <dialog ref={ref} className="modal edit-dialog" onCancel={onClose} onClose={onClose}><form onSubmit={event => { event.preventDefault(); void submit(); }}><div className="modal-heading"><span className="eyebrow">FICHA DEL LIBRO</span><button type="button" className="icon-button" aria-label="Cerrar ficha" onClick={onClose}><X size={20} /></button></div><h2>Un lugar en tu biblioteca</h2><label>Título<input autoFocus required maxLength={300} value={title} onChange={event => setTitle(event.target.value)} /></label><label>Autor<input maxLength={200} value={author} onChange={event => setAuthor(event.target.value)} placeholder="Autor no indicado" /></label><label>Estado<select value={status} onChange={event => setStatus(event.target.value as ReadingStatus)}>{Object.entries(statusNames).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label><p className="file-detail"><FileText size={16} /> {book.format ? book.format.toUpperCase() : 'Ficha de catálogo'} · {book.hasFile ? formatBytes(book.size) : 'Sin archivo'}</p>{removing ? <div className="delete-confirm"><p>Se eliminarán este libro y su avance de tu cuenta. Esta acción no se puede deshacer.</p><button disabled={busy} type="button" className="button danger" onClick={() => void submit(true)}>Confirmar eliminación</button><button type="button" className="text-button" onClick={() => setRemoving(false)}>Cancelar</button></div> : <div className="modal-actions"><button disabled={busy} className="text-button danger-text" type="button" onClick={() => setRemoving(true)}>Eliminar libro</button><button disabled={busy} className="button primary" type="submit">Guardar cambios</button></div>}</form></dialog>;
}

function message(cause: unknown) { return cause instanceof Error ? cause.message : 'Ocurrió un error. Vuelve a intentarlo.'; }
