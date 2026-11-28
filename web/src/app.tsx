import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { api, onAuthProblem, type Boot } from './api';
import { go, isPublic, match, useRoute } from './router';
import { LinkDetail } from './screens/LinkDetail';
import { LinkNew } from './screens/LinkNew';
import { Links } from './screens/Links';
import { Lock, Login } from './screens/Login';
import { Pay } from './screens/Pay';
import { PaymentDetail, Payments } from './screens/Payments';
import { Receipt } from './screens/Receipt';
import { Today } from './screens/Today';
import { Verify } from './screens/Verify';
import { t } from './strings';
import { A, Failed, Loading, useOnline } from './ui';

function Banners(props: { boot: Boot | null; online: boolean }) {
  const kind = props.boot?.app.gateway_kind;
  const mock = kind === 'mock' && props.boot?.app.demo;
  if (!mock && kind !== 'sandbox' && kind !== 'unknown' && props.online) return null;
  return (
    <aside class="banners" aria-label={t.banner.region}>
      {mock && <p class="banner">{t.banner.mock}</p>}
      {kind === 'sandbox' && (
        <p class="banner banner-strong" role="note">
          {t.banner.sandbox}
        </p>
      )}
      {kind === 'unknown' && (
        <p class="banner banner-strong" role="alert">
          {t.banner.unknown}
        </p>
      )}
      {!props.online && (
        <p class="banner banner-offline" role="status">
          {t.banner.offline}
        </p>
      )}
    </aside>
  );
}

function Logo() {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <path
        d="M6 2h20a2 2 0 0 1 2 2v20l-12 6-12-6V4a2 2 0 0 1 2-2z"
        fill="none"
        stroke="currentColor"
        stroke-width="2.4"
        stroke-linejoin="round"
      />
      <circle cx="16" cy="9" r="2.6" fill="none" stroke="currentColor" stroke-width="2.4" />
    </svg>
  );
}

function PublicTop() {
  return (
    <header class="top">
      <A href="/verify" class="brand" aria-label={`${t.appName}: ${t.nav.verify}`}>
        <Logo />
        {t.appName}
      </A>
    </header>
  );
}

function Nav(props: { role: 'owner' | 'assistant'; path: string }) {
  const items: [string, string][] = [
    ...(props.role === 'owner' ? ([['/today', t.nav.today]] as [string, string][]) : []),
    ['/links', t.nav.links],
    ['/payments', t.nav.payments],
    ['/verify', t.nav.verify],
  ];
  return (
    <nav class="nav" aria-label={t.nav.main}>
      {items.map(([href, label]) => (
        <A
          key={href}
          href={href}
          aria-current={props.path === href || props.path.startsWith(`${href}/`) ? 'page' : undefined}
        >
          {label}
        </A>
      ))}
    </nav>
  );
}

export function App() {
  const route = useRoute();
  const m = match(route.path);
  const online = useOnline();
  const [boot, setBoot] = useState<Boot | null>(null);
  const [bootError, setBootError] = useState<unknown>(null);
  const [updateKey, setUpdateKey] = useState(0);

  const loadBoot = useCallback(async () => {
    try {
      setBoot(await api<Boot>('GET', '/api/session', undefined, { quietAuth: true }));
      setBootError(null);
    } catch (e) {
      setBootError(e);
    }
  }, []);

  useEffect(() => {
    onAuthProblem({
      unauthenticated: () => void loadBoot(),
      locked: () => void loadBoot(),
    });
    void loadBoot();
  }, [loadBoot]);

  // A new title for every view, and focus on its heading, so a screen reader announces where it is.
  const key = `${m.name}:${'id' in m ? m.id : ''}:${boot?.session?.locked ? 'locked' : boot?.session ? 'in' : 'out'}`;
  const first = useRef(true);
  useEffect(() => {
    const names: Record<string, string> = {
      root: t.titles.login,
      today: t.titles.today,
      links: t.titles.links,
      linkNew: t.titles.linkNew,
      link: t.titles.link,
      payments: t.titles.payments,
      payment: t.titles.payment,
      verify: t.titles.verify,
      pay: t.titles.pay,
      receipt: t.titles.receipt,
      notFound: t.titles.notFound,
    };
    const base =
      boot?.session && !boot.session.locked && !isPublic(m)
        ? (names[m.name] ?? t.appName)
        : (names[m.name] ?? t.appName);
    document.title = `${base} | ${t.appName}`;
    if (first.current) {
      first.current = false;
      return;
    }
    document.querySelector<HTMLElement>('#main h1')?.focus();
  }, [key]);

  const signOut = async () => {
    try {
      await api('POST', '/api/auth/logout', {}, { quietAuth: true });
    } catch {
      // Already signed out.
    }
    await loadBoot();
    go('/', true);
  };

  const skip = (
    <a class="skip" href="#main">
      {t.nav.skip}
    </a>
  );

  // Buyer-facing pages: no seller navigation, no sign-in.
  if (isPublic(m)) {
    return (
      <>
        {skip}
        <Banners boot={boot} online={online} />
        <PublicTop />
        {m.name === 'pay' && <Pay id={m.id} online={online} />}
        {m.name === 'receipt' && <Receipt id={m.id} />}
        {m.name === 'verify' && <Verify code={m.code} />}
      </>
    );
  }

  if (!boot) {
    return (
      <main id="main" class="page">
        <h1 class="sr-only" tabIndex={-1}>
          {t.appName}
        </h1>
        {bootError ? <Failed error={bootError} onRetry={() => void loadBoot()} /> : <Loading />}
      </main>
    );
  }

  const session = boot.session;
  if (!session) {
    return (
      <>
        {skip}
        <Banners boot={boot} online={online} />
        <PublicTop />
        <Login
          boot={boot}
          onDone={async () => {
            await loadBoot();
            setUpdateKey((k) => k + 1);
            go(m.name === 'root' ? '/' : route.path, true);
          }}
        />
      </>
    );
  }
  if (session.locked) {
    return (
      <>
        {skip}
        <Banners boot={boot} online={online} />
        <PublicTop />
        <Lock name={session.user.name} onDone={loadBoot} onSignOut={signOut} />
      </>
    );
  }

  const role = session.user.role;
  if (m.name === 'root') {
    queueMicrotask(() => go(role === 'owner' ? '/today' : '/links', true));
  }
  const ownerOnly = m.name === 'today' && role !== 'owner';
  if (ownerOnly) queueMicrotask(() => go('/links', true));

  return (
    <>
      {skip}
      <Banners boot={boot} online={online} />
      <header class="top">
        <A href="/" class="brand">
          <Logo />
          {t.appName}
        </A>
        <div class="top-actions">
          <span class="who">
            {t.nav.signedInAs(session.user.name, role === 'owner' ? t.nav.owner : t.nav.assistant)}
          </span>
          <button
            type="button"
            class="btn btn-quiet btn-small"
            onClick={async () => {
              await api('POST', '/api/auth/lock', {});
              await loadBoot();
            }}
          >
            {t.nav.lock}
          </button>
          <button type="button" class="btn btn-quiet btn-small" onClick={signOut}>
            {t.nav.signOut}
          </button>
        </div>
      </header>
      <Nav role={role} path={route.path} />
      <div key={updateKey}>
        {m.name === 'today' && role === 'owner' && <Today boot={boot} />}
        {m.name === 'links' && <Links boot={boot} role={role} />}
        {m.name === 'linkNew' && <LinkNew boot={boot} online={online} from={route.query.get('from')} />}
        {m.name === 'link' && <LinkDetail id={m.id} role={role} />}
        {m.name === 'payments' && <Payments />}
        {m.name === 'payment' && <PaymentDetail id={m.id} role={role} />}
        {m.name === 'verify' && <Verify code={m.code} />}
        {m.name === 'notFound' && (
          <main id="main" class="page">
            <h1 tabIndex={-1}>{t.notFound.heading}</h1>
            <p>{t.notFound.body}</p>
            <A href="/" class="btn btn-secondary">
              {t.notFound.home}
            </A>
          </main>
        )}
      </div>
    </>
  );
}
