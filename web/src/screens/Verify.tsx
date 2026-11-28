import { useEffect, useRef, useState } from 'preact/hooks';
import { api, ApiError, type VerifyResult } from '../api';
import { kes, whenYear } from '../format';
import { t } from '../strings';
import { ErrorNote, Field, errorText } from '../ui';

export function Verify(props: { code: string | null }) {
  const [code, setCode] = useState(props.code ?? '');
  const [result, setResult] = useState<VerifyResult | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const resultRef = useRef<HTMLHeadingElement>(null);
  const ran = useRef<string | null>(null);

  async function check(raw: string) {
    const clean = raw.replace(/[\s-]/g, '');
    if (!clean) {
      setFieldError(t.verify.empty);
      document.getElementById('code')?.focus();
      return;
    }
    if (clean.length !== 10) {
      setFieldError(t.verify.short);
      document.getElementById('code')?.focus();
      return;
    }
    setFieldError(null);
    setError(null);
    setBusy(true);
    setResult(null);
    setNotFound(false);
    try {
      setResult(await api<VerifyResult>('GET', `/api/pub/verify/${encodeURIComponent(raw)}`));
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setNotFound(true);
      else if (e instanceof ApiError && e.status === 429) setError(t.verify.tooMany);
      else setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  // A code in the address (from a scanned receipt) is checked straight away.
  useEffect(() => {
    if (props.code && ran.current !== props.code) {
      ran.current = props.code;
      setCode(props.code);
      void check(props.code);
    }
  }, [props.code]);

  useEffect(() => {
    if (result || notFound) resultRef.current?.focus();
  }, [result, notFound]);

  return (
    <main id="main" class="page page-public">
      <h1 tabIndex={-1}>{t.verify.heading}</h1>
      <p>{t.verify.lead}</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void check(code);
        }}
        noValidate
      >
        <Field id="code" label={t.verify.code} hint={t.verify.codeHint} error={fieldError}>
          {(aria) => (
            <input
              {...aria}
              class="mono"
              type="text"
              inputMode="text"
              autoCapitalize="characters"
              autoComplete="off"
              autoCorrect="off"
              spellcheck={false}
              enterKeyHint="go"
              maxLength={14}
              value={code}
              onInput={(e) => setCode((e.target as HTMLInputElement).value)}
            />
          )}
        </Field>
        <ErrorNote error={error} />
        <button type="submit" class="btn btn-primary btn-block" disabled={busy}>
          {busy ? t.verify.checking : t.verify.submit}
        </button>
      </form>
      <div aria-live="polite">
        {result && (
          <section class="notice notice-ok mt4" aria-labelledby="genuine-h">
            <h2 id="genuine-h" tabIndex={-1} ref={resultRef}>
              {t.verify.genuine}
            </h2>
            <p>{t.verify.genuineBody}</p>
            <dl class="dl">
              <dt>{t.verify.seller}</dt>
              <dd>{result.seller_name}</dd>
              <dt>{t.verify.description}</dt>
              <dd>{result.description}</dd>
              <dt>{t.verify.amount}</dt>
              <dd>{kes(result.amount)}</dd>
              <dt>{t.verify.paidAt}</dt>
              <dd>{whenYear(result.paid_at)}</dd>
              <dt>{t.verify.mpesa}</dt>
              <dd class="mono">{result.mpesa_receipt}</dd>
            </dl>
          </section>
        )}
        {notFound && (
          <section class="notice notice-bad mt4" aria-labelledby="nf-h">
            <h2 id="nf-h" tabIndex={-1} ref={resultRef}>
              {t.verify.notFound}
            </h2>
            <p>{t.verify.notFoundBody}</p>
          </section>
        )}
      </div>
    </main>
  );
}
