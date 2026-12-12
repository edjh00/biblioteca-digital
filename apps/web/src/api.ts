export interface Account { id: string; email: string; usedBytes: number; quotaBytes: number }
let accountId: string | undefined;
export function setAccount(id?: string) { accountId = id; }
export function pendingKey(bookId: string) { return `biblioteca-progress:${accountId ?? 'anonymous'}:${bookId}`; }

export class ApiError extends Error {
  constructor(message: string, public status: number, public payload?: unknown) { super(message); }
}
export async function request(path: string, options: RequestInit = {}): Promise<Response> {
  const headers = new Headers(options.headers);
  headers.set('X-Biblioteca-Request', '1');
  if (accountId) headers.set('X-Biblioteca-User', accountId);
  if (options.body && !(options.body instanceof FormData)) headers.set('Content-Type', 'application/json');
  let response: Response;
  try { response = await fetch(`/api${path}`, { ...options, headers, credentials: 'same-origin' }); }
  catch { throw new ApiError('No se pudo conectar con el servidor. Comprueba la conexión y reintenta.', 0); }
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    if (response.status === 401 && !path.startsWith('/auth/')) window.dispatchEvent(new Event('biblioteca:session-expired'));
    throw new ApiError(payload.message || 'El servidor no pudo completar la solicitud. Reintenta en unos momentos.', response.status, payload);
  }
  return response;
}
export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await request(path, options);
  return response.status === 204 ? undefined as T : response.json();
}
