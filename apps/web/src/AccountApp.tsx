import { useEffect, useState } from 'react';
import { Feather } from 'lucide-react';
import App from './App';
import { api, ApiError, setAccount, type Account } from './api';

export default function AccountApp() {
  const [user, setUser] = useState<Account>();
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState('');
  const [register, setRegister] = useState(false);
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const accept = (account?: Account) => { setAccount(account?.id); setUser(account); };
  useEffect(() => {
    let alive = true;
    void api<Account>('/auth/me').then(value => { if (alive) accept(value); }).catch(cause => {
      if (alive && (!(cause instanceof ApiError) || cause.status !== 401)) setError(cause.message);
    }).finally(() => { if (alive) setChecking(false); });
    const expired = () => { accept(); setError('Tu sesión terminó o cambió en otra pestaña. Vuelve a iniciar sesión.'); };
    window.addEventListener('biblioteca:session-expired', expired);
    return () => { alive = false; window.removeEventListener('biblioteca:session-expired', expired); };
  }, []);
  const logout = async () => {
    await api('/auth/logout', { method: 'POST' });
    accept(); setPassword(''); setError('');
  };
  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); setBusy(true); setError('');
    try {
      setAccount();
      accept(await api<Account>(register ? '/auth/register' : '/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }));
      setPassword('');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'No se pudo acceder a tu cuenta.'); }
    finally { setBusy(false); }
  };
  if (checking) return <p className="loading">Abriendo tu biblioteca…</p>;
  if (user) return <App key={user.id} account={user} onLogout={logout} />;
  return <main className="auth-page"><section className="auth-intro"><div className="inkie-lockup"><span className="brand-mark"><Feather size={25} strokeWidth={1.7} /></span><span className="inkie-wordmark">Inkie<span className="inkie-period">.</span><small>TINTA EN RED</small></span></div><span className="eyebrow">TU ESPACIO DE LECTURA</span><h1>Tus libros.<br />Tu próximo capítulo.</h1><p>Una biblioteca personal para guardar tus historias y volver a donde las dejaste.</p><ul><li>PDF y EPUB en un espacio privado</li><li>Hasta 1 GB para tu colección</li><li>Tu avance, vinculado a tu cuenta</li></ul><p className="auth-local-note">Si usaste la versión anterior, tus libros locales siguen en este navegador. Podrás importarlos después de entrar.</p></section><section className="auth-card"><span className="eyebrow">TU ESPACIO INKIE</span><h2>{register ? 'Crea tu espacio' : 'Qué bueno volver'}</h2><p>{register ? 'Crea una cuenta para empezar tu colección.' : 'Entra para continuar con tus lecturas.'}</p><form onSubmit={submit}><label>Correo electrónico<input type="email" autoComplete="email" required maxLength={254} value={email} onChange={event => setEmail(event.target.value)} /></label><label>Contraseña<input type="password" autoComplete={register ? 'new-password' : 'current-password'} required minLength={12} maxLength={128} value={password} onChange={event => setPassword(event.target.value)} /></label><span className="auth-hint">Entre 12 y 128 caracteres.</span>{error && <p role="alert" className="notice notice-error">{error}</p>}<button className="button primary" disabled={busy} type="submit">{busy ? 'Un momento…' : register ? 'Crear cuenta' : 'Iniciar sesión'}</button></form><button className="text-button" disabled={busy} onClick={() => { setRegister(!register); setError(''); }}>{register ? 'Ya tengo una cuenta' : 'Crear una cuenta'}</button></section></main>;
}
