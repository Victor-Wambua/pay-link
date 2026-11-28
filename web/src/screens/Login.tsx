import { useEffect, useRef, useState } from 'preact/hooks';
import { api, ApiError, type Boot } from '../api';
import { t } from '../strings';
import { ErrorNote, Field, errorText } from '../ui';

export function TryThis() {
  return (
    <section class="try" aria-labelledby="try-title">
      <h2 id="try-title">{t.tryThis.title}</h2>
      <p class="muted">{t.tryThis.lead}</p>
      <ol>
        {t.tryThis.steps.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ol>
    </section>
  );
}

export function Login(props: { boot: Boot; onDone: () => void }) {
  const { boot } = props;
  const users = boot.login_users;
  const [userId, setUserId] = useState(users[0]?.id ?? '');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pinRef = useRef<HTMLInputElement>(null);
  const user = users.find((u) => u.id === userId);

  async function submit(e: Event) {
    e.preventDefault();
    if (busy) return;
    if (!/^\d{6}$/.test(pin)) {
      setError(t.login.pinShort);
      pinRef.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api('POST', '/api/auth/login', { user_id: userId, pin }, { quietAuth: true });
      props.onDone();
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'wrong_pin' ? err.message : errorText(err));
      setPin('');
      pinRef.current?.focus();
    } finally {
      setBusy(false);
    }
  }

  if (boot.app.needs_setup || users.length === 0) {
    return (
      <main id="main" class="page">
        <h1 tabIndex={-1}>{t.login.title}</h1>
        <p class="notice notice-warn">{boot.app.needs_setup ? t.login.needsSetup : t.login.noUsers}</p>
      </main>
    );
  }
  return (
    <main id="main" class="page">
      <h1 tabIndex={-1}>{t.login.title}</h1>
      <p>{t.login.lead}</p>
      <form class="card login-card" onSubmit={submit} noValidate>
        <fieldset>
          <legend>{t.login.who}</legend>
          {users.map((u) => (
            <label class="choice" key={u.id}>
              <input type="radio" name="user" value={u.id} checked={u.id === userId} onChange={() => setUserId(u.id)} />
              <div>
                <b>{u.name}</b>
                <span>{u.role === 'owner' ? t.login.owner : t.login.assistant}</span>
              </div>
            </label>
          ))}
        </fieldset>
        <Field id="pin" label={t.login.pin} hint={t.login.pinHint} error={error}>
          {(aria) => (
            <input
              {...aria}
              ref={pinRef}
              class="pin"
              type="password"
              inputMode="numeric"
              pattern="[0-9]*"
              maxLength={6}
              autoComplete="current-password"
              enterKeyHint="go"
              value={pin}
              onInput={(e) => setPin((e.target as HTMLInputElement).value.replace(/\D/g, ''))}
            />
          )}
        </Field>
        {boot.app.demo && user && 'demo_pin' in user && user.demo_pin && (
          <p class="hint">{t.login.demoPin(user.demo_pin)}</p>
        )}
        <button class="btn btn-primary btn-block" type="submit" disabled={busy}>
          {t.login.submit}
        </button>
      </form>
      {boot.app.demo && <TryThis />}
    </main>
  );
}

export function Lock(props: { name: string; onDone: () => void; onSignOut: () => void }) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  async function submit(e: Event) {
    e.preventDefault();
    if (busy) return;
    if (!/^\d{6}$/.test(pin)) {
      setError(t.login.pinShort);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api('POST', '/api/auth/unlock', { pin }, { quietAuth: true });
      props.onDone();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401 && err.code === 'unauthenticated') props.onSignOut();
      setError(err instanceof ApiError && err.code === 'wrong_pin' ? err.message : errorText(err));
      setPin('');
      ref.current?.focus();
    } finally {
      setBusy(false);
    }
  }
  return (
    <main id="main" class="page">
      <h1 tabIndex={-1}>{t.login.lockedTitle}</h1>
      <p>{t.login.lockedLead}</p>
      <form class="card" onSubmit={submit} noValidate>
        <p>
          <b>{props.name}</b>
        </p>
        <Field id="pin" label={t.login.pin} hint={t.login.pinHint} error={error}>
          {(aria) => (
            <input
              {...aria}
              ref={ref}
              class="pin"
              type="password"
              inputMode="numeric"
              pattern="[0-9]*"
              maxLength={6}
              autoComplete="current-password"
              enterKeyHint="go"
              value={pin}
              onInput={(e) => setPin((e.target as HTMLInputElement).value.replace(/\D/g, ''))}
            />
          )}
        </Field>
        <button class="btn btn-primary btn-block" type="submit" disabled={busy}>
          {t.login.unlock}
        </button>
        <button class="btn btn-quiet btn-block mt3" type="button" onClick={props.onSignOut}>
          {t.login.signOutInstead}
        </button>
      </form>
      <ErrorNote error={null} />
    </main>
  );
}
