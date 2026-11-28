import { useEffect, useState } from 'preact/hooks';

/** Path routes (/p/<id>, /today, ...). The Worker serves the app shell for every path that is not an API route. */
export interface Route {
  path: string;
  query: URLSearchParams;
}

function read(): Route {
  return { path: location.pathname || '/', query: new URLSearchParams(location.search) };
}

export function go(path: string, replace = false): void {
  if (replace) history.replaceState(null, '', path);
  else history.pushState(null, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}

export function useRoute(): Route {
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => setRoute(read());
    addEventListener('popstate', on);
    return () => removeEventListener('popstate', on);
  }, []);
  return route;
}

export type Match =
  | { name: 'root' }
  | { name: 'today' }
  | { name: 'links' }
  | { name: 'linkNew' }
  | { name: 'link'; id: string }
  | { name: 'payments' }
  | { name: 'payment'; id: string }
  | { name: 'verify'; code: string | null }
  | { name: 'pay'; id: string }
  | { name: 'receipt'; id: string }
  | { name: 'notFound' };

export function match(path: string): Match {
  const p = path.replace(/\/+$/, '') || '/';
  if (p === '/') return { name: 'root' };
  if (p === '/today') return { name: 'today' };
  if (p === '/links') return { name: 'links' };
  if (p === '/links/new') return { name: 'linkNew' };
  if (p === '/payments') return { name: 'payments' };
  if (p === '/verify') return { name: 'verify', code: null };
  let m = /^\/links\/([0-9a-z]{20})$/.exec(p);
  if (m) return { name: 'link', id: m[1]! };
  m = /^\/payments\/(pay_[0-9a-f]{24})$/.exec(p);
  if (m) return { name: 'payment', id: m[1]! };
  m = /^\/verify\/([^/]{1,40})$/.exec(p);
  if (m) return { name: 'verify', code: decodeURIComponent(m[1]!) };
  m = /^\/p\/([0-9a-z]{1,40})$/.exec(p);
  if (m) return { name: 'pay', id: m[1]! };
  m = /^\/r\/([0-9a-z]{1,40})$/.exec(p);
  if (m) return { name: 'receipt', id: m[1]! };
  return { name: 'notFound' };
}

/** Buyer-facing routes: no seller navigation, no sign-in. */
export const isPublic = (m: Match): boolean => m.name === 'pay' || m.name === 'receipt' || m.name === 'verify';
