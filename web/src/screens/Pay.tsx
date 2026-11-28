import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { checkPhoneInput, groupPartial, groupPhone, normalisePhone } from '../../../shared/phone';
import { api, ApiError, newKey, type PublicLink, type PublicPayment } from '../api';
import { kes, mmss, whenYear } from '../format';
import { t } from '../strings';
import { Banners } from '../banners';
import { A, ErrorNote, Field, Loading, Money, errorText, useNow, useVisible } from '../ui';

const TERMINAL = ['paid', 'failed', 'cancelled', 'needs_review', 'paid_twice', 'seller_confirmed'];

/** Remembers the payment this page started, so a reload or a lost tab shows the same payment and never starts another. */
interface Saved {
  payment_id: string;
  checkout_key: string;
  at: number;
}
const SAVE_MS = 60 * 60_000;

function readSaved(linkId: string): Saved | null {
  try {
    const raw = localStorage.getItem(`pl.pay.${linkId}`);
    if (!raw) return null;
    const v = JSON.parse(raw) as Saved;
    return Date.now() - v.at < SAVE_MS ? v : null;
  } catch {
    return null;
  }
}
function writeSaved(linkId: string, v: Saved | null): void {
  try {
    if (v) localStorage.setItem(`pl.pay.${linkId}`, JSON.stringify(v));
    else localStorage.removeItem(`pl.pay.${linkId}`);
  } catch {
    // Storage blocked: the page still works, it just cannot recover after a reload.
  }
}

export function Pay(props: { id: string; online: boolean }) {
  const [link, setLink] = useState<PublicLink | null>(null);
  const [linkError, setLinkError] = useState<unknown>(null);
  const [payment, setPayment] = useState<PublicPayment | null>(null);
  // The number typed on this page, kept in memory only so "Try again" does not make the buyer type it again.
  const memo = useRef({ phone: '' });

  const loadLink = useCallback(async () => {
    try {
      setLink(await api<PublicLink>('GET', `/api/pub/links/${props.id}`));
      setLinkError(null);
    } catch (e) {
      setLinkError(e);
    }
  }, [props.id]);

  useEffect(() => {
    void loadLink();
    const saved = readSaved(props.id);
    if (saved) {
      api<PublicPayment>('GET', `/api/pub/payments/${saved.payment_id}`).then(setPayment, (e) => {
        if (e instanceof ApiError && e.status === 404) writeSaved(props.id, null);
      });
    }
  }, [props.id, loadLink]);

  if (linkError) {
    const notFound = linkError instanceof ApiError && linkError.status === 404;
    return (
      <>
        <Banners app={null} online={props.online} />
        <main id="main" class="page page-public">
          <h1 tabIndex={-1}>{notFound ? t.buyer.stop_notFound : t.errors.generic}</h1>
          <p>{notFound ? t.buyer.stop_notFoundBody : errorText(linkError)}</p>
          {!notFound && (
            <button type="button" class="btn btn-secondary" onClick={() => void loadLink()}>
              {t.errors.tryAgain}
            </button>
          )}
        </main>
      </>
    );
  }
  if (!link) {
    return (
      <>
        <Banners app={null} online={props.online} />
        <main id="main" class="page page-public">
          <h1 class="sr-only" tabIndex={-1}>
            {t.titles.pay}
          </h1>
          <Loading />
        </main>
      </>
    );
  }
  if (payment) {
    return (
      <Status
        link={link}
        payment={payment}
        setPayment={setPayment}
        onRestart={() => {
          writeSaved(props.id, null);
          setPayment(null);
          void loadLink();
        }}
        online={props.online}
      />
    );
  }
  return <Checkout link={link} reload={loadLink} onStarted={setPayment} online={props.online} memo={memo.current} />;
}

function Tag(props: { link: PublicLink }) {
  const { link } = props;
  return (
    <section class="tag" aria-labelledby="tag-for">
      <p class="tag-seller">{t.buyer.seller}</p>
      <p class="tag-name">{link.seller_name}</p>
      <h1 class="tag-for" id="tag-for" tabIndex={-1}>
        {link.description}
      </h1>
      <p class="tag-price">
        {link.amount_mode === 'fixed' ? <Money value={link.total ?? 0} size="xl" /> : null}
        {link.amount_mode === 'open' && (
          <span class="tag-sub">{t.buyer.openAmountHint(kes(link.min_amount ?? 0), kes(link.max_amount ?? 0))}</span>
        )}
      </p>
      {link.amount_mode === 'fixed' && link.quantity > 1 && (
        <p class="tag-sub">
          {kes(link.unit_amount ?? 0)} x {link.quantity}
        </p>
      )}
      {link.expires_at && <p class="tag-sub">{t.buyer.expiresAt(whenYear(link.expires_at))}</p>}
      <p class="unverified">
        <b>{t.buyer.unverified}.</b> {t.buyer.unverifiedNote}
      </p>
    </section>
  );
}

function StopCard(props: { link: PublicLink; reload: () => void }) {
  const a = props.link.availability;
  const title = t.buyer[`stop_${a}` as 'stop_expired'] as string;
  const body = t.buyer[`stop_${a}Body` as 'stop_expiredBody'] as string;
  const wait =
    a === 'claimed' && props.link.retry_after
      ? t.buyer.stop_claimedWait(Math.max(1, Math.ceil(props.link.retry_after / 60)))
      : null;
  return (
    <div class="notice notice-warn" role="status">
      <h2>{title}</h2>
      <p>{body}</p>
      {wait && <p>{wait}</p>}
      {a === 'claimed' && (
        <button type="button" class="btn btn-secondary" onClick={props.reload}>
          {t.buyer.checkAgain}
        </button>
      )}
    </div>
  );
}

function Checkout(props: {
  link: PublicLink;
  reload: () => void;
  onStarted: (p: PublicPayment) => void;
  online: boolean;
  memo: { phone: string };
}) {
  const { link } = props;
  const sandbox = link.sandbox;
  // In the sandbox nothing is carried over: the buyer types their own number every time.
  const [phone, setPhone] = useState(sandbox ? '' : props.memo.phone);
  const [amount, setAmount] = useState('');
  const [optIn, setOptIn] = useState(false);
  const [scenario, setScenario] = useState('');
  // The acknowledgement is never remembered: it is plain state, so every page load starts unticked.
  const [ack, setAck] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [general, setGeneral] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // One key per attempt: tapping twice, or the same request retried, finds the same payment.
  const key = useRef(newKey());
  const grouped = useMemo(() => {
    const n = normalisePhone(phone);
    return n ? groupPhone(n) : null;
  }, [phone]);

  const validatePhone = (): string | null => {
    const c = checkPhoneInput(phone.replace(/[\s-]/g, ''));
    if (c.state === 'valid') return null;
    if (c.state === 'empty') return t.buyer.phoneEmpty;
    if (c.state === 'invalid') return c.hint === 'start' ? t.buyer.phoneStart : t.buyer.phoneLength;
    return t.buyer.phoneMore;
  };

  async function submit(e: Event) {
    e.preventDefault();
    if (busy) return;
    const found: Record<string, string> = {};
    const pe = validatePhone();
    if (pe) found.phone = pe;
    if (link.amount_mode === 'open' && !/^\d+$/.test(amount.trim())) found.amount = t.buyer.amountEmpty;
    if (sandbox && !ack) found.sandbox_ack = t.buyer.sandboxAckNeeded;
    setErrors(found);
    setGeneral(null);
    const first = ['phone', 'amount', 'sandbox_ack'].find((f) => found[f]);
    if (first) {
      document.getElementById(first)?.focus();
      return;
    }
    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        checkout_key: key.current,
        phone: phone.replace(/[\s-]/g, ''),
        opt_in: optIn,
      };
      if (link.amount_mode === 'open') body.amount = amount.trim();
      if (sandbox) body.sandbox_ack = ack;
      if (scenario) body.scenario = scenario;
      const p = await api<PublicPayment>('POST', `/api/pub/links/${link.id}/pay`, body);
      writeSaved(link.id, { payment_id: p.id, checkout_key: key.current, at: Date.now() });
      props.onStarted(p);
    } catch (err) {
      if (err instanceof ApiError && err.field && ['phone', 'amount', 'sandbox_ack'].includes(err.field)) {
        setErrors({ [err.field]: err.message });
        document.getElementById(err.field)?.focus();
      } else {
        setGeneral(errorText(err));
        // The link may have changed (paid, switched off): show its new state.
        if (err instanceof ApiError && err.code.startsWith('link_')) props.reload();
      }
    } finally {
      setBusy(false);
    }
  }

  const [reporting, setReporting] = useState(false);

  return (
    <>
      <Banners app={link.app} online={props.online} />
      <main id="main" class="page page-public">
        <Tag link={link} />
        {link.availability !== 'ok' ? (
          <StopCard link={link} reload={props.reload} />
        ) : (
          <form onSubmit={submit} noValidate>
            {sandbox && (
              <div class="notice notice-warn">
                <h2>{t.buyer.sandboxTitle}</h2>
                <p>{t.buyer.sandboxBody}</p>
                {link.total !== null && <p>{t.buyer.sandboxStandIn(kes(link.total))}</p>}
              </div>
            )}
            {link.amount_mode === 'open' && (
              <Field
                id="amount"
                label={t.buyer.openAmount}
                hint={t.buyer.openAmountHint(kes(link.min_amount ?? 0), kes(link.max_amount ?? 0))}
                error={errors.amount}
              >
                {(aria) => (
                  <input
                    {...aria}
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    autoComplete="off"
                    enterKeyHint="next"
                    value={amount}
                    onInput={(e) => setAmount((e.target as HTMLInputElement).value.replace(/[^\d]/g, ''))}
                  />
                )}
              </Field>
            )}
            <Field id="phone" label={t.buyer.yourNumber} hint={t.buyer.numberHint} error={errors.phone}>
              {(aria) => (
                <>
                  <input
                    {...aria}
                    type="tel"
                    inputMode="numeric"
                    // The sandbox sends a real prompt: never let the browser fill a number in for the buyer.
                    autoComplete={sandbox ? 'off' : 'tel-national'}
                    enterKeyHint="go"
                    value={phone}
                    onInput={(e) => {
                      const v = groupPartial((e.target as HTMLInputElement).value.replace(/[^\d]/g, ''));
                      setPhone(v);
                      if (!sandbox) props.memo.phone = v;
                    }}
                    onBlur={() => phone && setErrors((x) => ({ ...x, phone: validatePhone() ?? '' }))}
                  />
                  {grouped && !errors.phone && <p class="hint">{grouped}</p>}
                </>
              )}
            </Field>
            {link.app.scenarios.length > 0 && (
              <Field id="scenario" label={t.buyer.demoOutcome}>
                {(aria) => (
                  <select
                    {...aria}
                    value={scenario}
                    onChange={(e) => setScenario((e.target as HTMLSelectElement).value)}
                  >
                    <option value="">{t.buyer.demoDefault}</option>
                    {link.app.scenarios
                      .filter((s) => s !== 'success')
                      .map((s) => (
                        <option key={s} value={s}>
                          {t.buyer.scenarios[s] ?? s}
                        </option>
                      ))}
                  </select>
                )}
              </Field>
            )}
            <div class="check">
              <input
                id="optin"
                type="checkbox"
                checked={optIn}
                onChange={(e) => setOptIn((e.target as HTMLInputElement).checked)}
              />
              <div>
                <label for="optin">{t.buyer.optIn}</label>
                <p class="hint">{t.buyer.optInHint}</p>
              </div>
            </div>
            {sandbox && (
              <div class="check">
                <input
                  id="sandbox_ack"
                  type="checkbox"
                  checked={ack}
                  aria-describedby={errors.sandbox_ack ? 'sandbox_ack-err' : undefined}
                  onChange={(e) => setAck((e.target as HTMLInputElement).checked)}
                />
                <div>
                  <label for="sandbox_ack">{t.buyer.sandboxAck}</label>
                  {errors.sandbox_ack && (
                    <p class="error" id="sandbox_ack-err" role="alert">
                      {errors.sandbox_ack}
                    </p>
                  )}
                </div>
              </div>
            )}
            <ErrorNote error={general} />
            {!props.online && <p class="notice notice-warn">{t.buyer.offlineSubmit}</p>}
            <button type="submit" class="btn btn-primary btn-block" disabled={busy || !props.online}>
              {busy
                ? t.buyer.sending
                : link.amount_mode === 'fixed'
                  ? t.buyer.pay(sandbox ? kes(1) : kes(link.total ?? 0))
                  : t.buyer.payOpen}
            </button>
          </form>
        )}
        <Report linkId={link.id} open={reporting} setOpen={setReporting} />
      </main>
    </>
  );
}

function Report(props: { linkId: string; open: boolean; setOpen: (v: boolean) => void }) {
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [state, setState] = useState<'idle' | 'busy' | 'sent' | 'held'>('idle');
  const [error, setError] = useState<string | null>(null);
  async function send(e: Event) {
    e.preventDefault();
    if (!reason) {
      setError(t.buyer.reportReason);
      return;
    }
    setState('busy');
    setError(null);
    try {
      const r = await api<{ held: boolean }>('POST', `/api/pub/links/${props.linkId}/report`, { reason, note });
      setState(r.held ? 'held' : 'sent');
    } catch (err) {
      setError(errorText(err));
      setState('idle');
    }
  }
  return (
    <details
      class="report noprint"
      open={props.open}
      onToggle={(e) => props.setOpen((e.target as HTMLDetailsElement).open)}
    >
      <summary>{t.buyer.report}</summary>
      {state === 'sent' || state === 'held' ? (
        <p class="notice notice-ok" role="status">
          {t.buyer.reportThanks} {state === 'held' ? t.buyer.reportHeld : ''}
        </p>
      ) : (
        <form onSubmit={send} noValidate>
          <p class="muted">{t.buyer.reportLead}</p>
          <fieldset>
            <legend>{t.buyer.reportReason}</legend>
            {(
              [
                ['scam', t.buyer.reasonScam],
                ['wrong_amount', t.buyer.reasonWrongAmount],
                ['not_the_seller', t.buyer.reasonNotSeller],
                ['other', t.buyer.reasonOther],
              ] as const
            ).map(([v, label]) => (
              <label class="choice" key={v}>
                <input type="radio" name="reason" checked={reason === v} onChange={() => setReason(v)} />
                <div>{label}</div>
              </label>
            ))}
          </fieldset>
          <Field id="report-note" label={t.buyer.reportNote} optional>
            {(aria) => (
              <input
                {...aria}
                type="text"
                maxLength={200}
                autoComplete="off"
                value={note}
                onInput={(e) => setNote((e.target as HTMLInputElement).value)}
              />
            )}
          </Field>
          <ErrorNote error={error} />
          <button type="submit" class="btn btn-secondary" disabled={state === 'busy'}>
            {t.buyer.reportSend}
          </button>
        </form>
      )}
    </details>
  );
}

function nextDelay(unchanged: number): number {
  return Math.min(1500 + unchanged * 500, 5000);
}

function Status(props: {
  link: PublicLink;
  payment: PublicPayment;
  setPayment: (p: PublicPayment) => void;
  onRestart: () => void;
  online: boolean;
}) {
  const { payment: p, link } = props;
  const visible = useVisible();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const settledAt = useRef<number | null>(null);
  const unchanged = useRef(0);
  const last = useRef(p.stage);

  // Where the gateway's clock is relative to this device: the countdown follows the server, not the device.
  const skew = useMemo(() => Date.parse(p.server_now) - Date.now(), [p.server_now]);
  const now = useNow(1000);

  const terminal = TERMINAL.includes(p.stage);
  useEffect(() => {
    if (p.stage === 'timed_out' && settledAt.current === null) settledAt.current = Date.now();
    // A prompt that timed out can still turn up as a late result: keep looking, gently, for five minutes.
    const slow = p.stage === 'timed_out' && Date.now() - (settledAt.current ?? Date.now()) < 5 * 60_000;
    if ((terminal && !slow) || !visible) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async (wait: number) => {
      timer = setTimeout(async () => {
        if (stopped) return;
        let next = nextDelay(unchanged.current);
        try {
          const fresh = await api<PublicPayment>('GET', `/api/pub/payments/${p.id}`, undefined, { background: true });
          if (fresh.stage === last.current) unchanged.current++;
          else unchanged.current = 0;
          last.current = fresh.stage;
          if (!stopped) props.setPayment(fresh);
          if (slow) next = 10_000;
        } catch (e) {
          // Honour Retry-After; otherwise wait a little longer than usual.
          next = e instanceof ApiError && e.retryAfter ? e.retryAfter * 1000 : 5000;
        }
        void tick(next);
      }, wait);
    };
    void tick(p.stage === 'requesting' || p.stage === 'no_answer' ? 1200 : nextDelay(unchanged.current));
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [p.id, p.stage, visible]);

  // Move focus to the heading when the situation changes, so a screen reader says what happened.
  useEffect(() => {
    headingRef.current?.focus();
  }, [p.stage]);

  async function retryNow() {
    try {
      props.setPayment(await api<PublicPayment>('POST', `/api/pub/payments/${p.id}/resend`, {}));
    } catch {
      // The next poll tries again.
    }
  }

  const remaining = p.expires_at ? (Date.parse(p.expires_at) - (now + skew)) / 1000 : null;
  const total = p.expires_at && p.created_at ? (Date.parse(p.expires_at) - Date.parse(p.created_at)) / 1000 : null;
  const number = p.phone_masked ?? '';
  const amount = kes(p.amount);

  let tone: 'ok' | 'bad' | 'warn' | 'wait' = 'wait';
  let symbol = '…';
  let title: string = t.buyer.requestingTitle;
  let body: preact.ComponentChildren = <p>{t.buyer.requestingBody}</p>;
  let announce: string = t.buyer.requestingTitle;
  let showSpinner = false;

  switch (p.stage) {
    case 'requesting':
      showSpinner = true;
      break;
    case 'no_answer':
      title = t.buyer.noAnswerTitle;
      announce = t.buyer.noAnswerTitle;
      showSpinner = true;
      body = (
        <>
          <p>{t.buyer.noAnswerBody}</p>
          <button type="button" class="btn btn-secondary" onClick={retryNow}>
            {t.buyer.noAnswerRetry}
          </button>
        </>
      );
      break;
    case 'pending': {
      title = t.buyer.pendingTitle;
      announce = t.buyer.pendingTitle;
      symbol = '☎';
      body = (
        <>
          <p>{t.buyer.pendingBody(amount, number)}</p>
          {remaining !== null && remaining > 0 ? (
            <>
              <p class="countdown" aria-hidden="true">
                {mmss(remaining)}
              </p>
              <div class="bar" aria-hidden="true">
                <span style={{ width: `${total ? Math.max(0, Math.min(100, (remaining / total) * 100)) : 0}%` }} />
              </div>
              <p class="small muted">{t.buyer.pendingCountdown(mmss(remaining))}</p>
            </>
          ) : (
            <p>{t.buyer.pendingSettling}</p>
          )}
          <p class="small muted">{t.buyer.pendingWrong}</p>
        </>
      );
      break;
    }
    case 'confirming':
      title = t.buyer.confirmingTitle;
      announce = t.buyer.confirmingTitle;
      showSpinner = true;
      body = <p>{t.buyer.confirmingBody}</p>;
      break;
    case 'paid':
      tone = 'ok';
      symbol = '✓';
      title = t.buyer.paidTitle;
      announce = `${t.buyer.paidTitle}. ${t.buyer.paidBody(amount, p.seller_name)}`;
      body = (
        <>
          <p>{t.buyer.paidBody(amount, p.seller_name)}</p>
          {p.mpesa_receipt && (
            <dl class="dl">
              <dt>{t.buyer.receiptNumber}</dt>
              <dd class="mono">{p.mpesa_receipt}</dd>
            </dl>
          )}
          {p.stand_in && <p class="small muted">{t.buyer.sandboxStandIn(kes(p.list_amount))}</p>}
          {p.receipt_id && (
            <A href={`/r/${p.receipt_id}`} class="btn btn-primary btn-block">
              {t.buyer.openReceipt}
            </A>
          )}
        </>
      );
      break;
    case 'failed':
      tone = 'bad';
      symbol = '×';
      title = t.buyer.failedTitle;
      announce = t.buyer.failedTitle;
      body = (
        <>
          <p>{t.buyer.failedBody}</p>
          {p.result_desc && (
            <p class="small muted">{t.buyer.failedWhy(p.result_desc.replace(/\s*\(illustrative\)\s*$/i, ''))}</p>
          )}
          <button type="button" class="btn btn-primary btn-block" onClick={props.onRestart}>
            {t.buyer.tryAgain}
          </button>
        </>
      );
      break;
    case 'cancelled':
      tone = 'bad';
      symbol = '×';
      title = t.buyer.cancelledTitle;
      announce = t.buyer.cancelledTitle;
      body = (
        <>
          <p>{t.buyer.cancelledBody}</p>
          <button type="button" class="btn btn-primary btn-block" onClick={props.onRestart}>
            {t.buyer.tryAgain}
          </button>
        </>
      );
      break;
    case 'timed_out':
      tone = 'warn';
      symbol = '!';
      title = t.buyer.timedOutTitle;
      announce = t.buyer.timedOutTitle;
      body = (
        <>
          <p>{t.buyer.timedOutBody}</p>
          {p.can_retry ? (
            <button type="button" class="btn btn-primary btn-block" onClick={props.onRestart}>
              {t.buyer.tryAgain}
            </button>
          ) : (
            <p class="small muted">{t.buyer.stop_claimedBody}</p>
          )}
        </>
      );
      break;
    case 'needs_review':
      tone = 'warn';
      symbol = '!';
      title = t.buyer.reviewTitle;
      announce = t.buyer.reviewTitle;
      body = (
        <>
          <p>{p.reason === 'gateway_unreachable' ? t.buyer.reviewUnknown : t.buyer.reviewBody}</p>
          <p class="small muted">{t.buyer.reviewRef}</p>
          <p class="ref">{p.reference}</p>
        </>
      );
      break;
    case 'paid_twice':
      tone = 'warn';
      symbol = '!';
      title = t.buyer.paidTwiceTitle;
      announce = t.buyer.paidTwiceTitle;
      body = (
        <>
          <p>{t.buyer.paidTwiceBody}</p>
          <p class="ref">{p.reference}</p>
        </>
      );
      break;
    case 'seller_confirmed':
      tone = 'ok';
      symbol = '✓';
      title = t.buyer.sellerConfirmedTitle;
      announce = t.buyer.sellerConfirmedTitle;
      body = <p>{t.buyer.sellerConfirmedBody}</p>;
      break;
  }

  return (
    <>
      <Banners app={link.app} online={props.online} />
      <main id="main" class="page page-public">
        <Tag link={{ ...link, availability: 'ok' }} />
        <section class={`card status-card tone-${tone}`} aria-labelledby="status-h">
          <div class={`status-big tone-${tone}`} aria-hidden="true">
            {showSpinner ? <span class="spinner" /> : symbol}
          </div>
          <h2 id="status-h" ref={headingRef} tabIndex={-1}>
            {title}
          </h2>
          <div class="status-body">{body}</div>
          {!terminal && <p class="small muted">{t.buyer.wait}</p>}
          <p class="sr-only" role="status">
            {announce}
          </p>
        </section>
      </main>
    </>
  );
}
