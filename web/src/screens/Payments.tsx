import { useCallback, useEffect, useState } from 'preact/hooks';
import { addDays, nairobiDate } from '../../../shared/time';
import { api, ApiError, type SellerPayment } from '../api';
import { clockOf, dayLabel, kes, whenYear } from '../format';
import { go, useRoute } from '../router';
import { t } from '../strings';
import { A, Confirm, ErrorNote, Failed, Field, Loading, StatusMark, errorText } from '../ui';
import { statusKind } from './Today';

const FILTERS: [string, string][] = [
  ['', t.payments.all],
  ['succeeded', t.outcome.paid],
  ['pending,requesting', t.outcome.waiting],
  ['cancelled', t.outcome.cancelled],
  ['failed', t.outcome.failed],
  ['timed_out', t.outcome.timed_out],
  ['needs_review', t.outcome.needs_review],
];

export function Payments() {
  const route = useRoute();
  const today = nairobiDate(Date.now());
  const day = route.query.get('day') ?? today;
  const status = route.query.get('status') ?? '';
  const [rows, setRows] = useState<SellerPayment[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const load = useCallback(async () => {
    try {
      setRows(await api<SellerPayment[]>('GET', `/api/payments?day=${day}${status ? `&status=${status}` : ''}`));
      setErr(null);
    } catch (e) {
      setErr(e);
    }
  }, [day, status]);
  useEffect(() => {
    setRows(null);
    void load();
  }, [load]);
  const to = (d: string, s: string) => go(`/payments?day=${d}${s ? `&status=${s}` : ''}`);

  return (
    <main id="main" class="page page-wide">
      <h1 tabIndex={-1}>{t.payments.heading}</h1>
      <div class="daynav noprint">
        <button type="button" class="btn btn-quiet btn-small" onClick={() => to(addDays(day, -1), status)}>
          {t.today.prevDay}
        </button>
        <span class="day">{dayLabel(day)}</span>
        <button
          type="button"
          class="btn btn-quiet btn-small"
          onClick={() => to(addDays(day, 1), status)}
          disabled={day >= today}
        >
          {t.today.nextDay}
        </button>
      </div>
      <Field id="filter" label={t.payments.filter}>
        {(aria) => (
          <select {...aria} value={status} onChange={(e) => to(day, (e.target as HTMLSelectElement).value)}>
            {FILTERS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        )}
      </Field>
      {err ? <Failed error={err} onRetry={() => void load()} /> : null}
      {!rows && !err && <Loading />}
      {rows && rows.length === 0 && <p class="empty">{t.payments.none}</p>}
      {rows && rows.length > 0 && (
        <div class="table-wrap">
          <table>
            <caption class="sr-only">{t.payments.caption}</caption>
            <thead>
              <tr>
                <th scope="col">{t.payments.time}</th>
                <th scope="col">{t.payments.link}</th>
                <th scope="col" class="hide-sm">
                  {t.payments.buyer}
                </th>
                <th scope="col" class="num">
                  {t.payments.amount}
                </th>
                <th scope="col">{t.payments.outcome}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => {
                const k = statusKind(p);
                return (
                  <tr key={p.id}>
                    <td>{clockOf(p.created_at)}</td>
                    <th scope="row" class="rowhead">
                      <A href={`/payments/${p.id}`} class="rowlink">
                        {p.link_description}
                      </A>
                    </th>
                    <td class="mono hide-sm">{p.phone_masked ?? '–'}</td>
                    <td class="num">{kes(p.amount)}</td>
                    <td>
                      <StatusMark kind={k.kind}>{k.label}</StatusMark>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}

export function PaymentDetail(props: { id: string; role: 'owner' | 'assistant' }) {
  const [p, setP] = useState<SellerPayment | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [choice, setChoice] = useState<'received' | 'not_received' | 'acknowledged' | ''>('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [general, setGeneral] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setP(await api<SellerPayment>('GET', `/api/payments/${props.id}`));
      setErr(null);
    } catch (e) {
      setErr(e);
    }
  }, [props.id]);
  useEffect(() => void load(), [load]);

  async function save() {
    setBusy(true);
    setGeneral(null);
    try {
      setP(await api<SellerPayment>('POST', `/api/payments/${props.id}/resolve`, { resolution: choice, note }));
      setDone(true);
      setConfirm(false);
    } catch (e) {
      setConfirm(false);
      if (e instanceof ApiError && e.field) setErrors({ [e.field]: e.message });
      else setGeneral(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  if (err) {
    return (
      <main id="main" class="page">
        <h1 tabIndex={-1}>{t.titles.payment}</h1>
        <Failed error={err} onRetry={() => void load()} />
      </main>
    );
  }
  if (!p) {
    return (
      <main id="main" class="page">
        <h1 tabIndex={-1}>{t.titles.payment}</h1>
        <Loading />
      </main>
    );
  }
  const k = statusKind(p);
  const needsDecision =
    p.resolution === null && (p.status === 'needs_review' || (p.status === 'succeeded' && !p.counted));
  const options: [typeof choice, string, string][] =
    p.status === 'needs_review'
      ? [
          ['received', t.payments.received, t.payments.receivedHint],
          ['not_received', t.payments.notReceived, t.payments.notReceivedHint],
        ]
      : [['acknowledged', t.payments.acknowledged, t.payments.acknowledgedHint]];

  return (
    <main id="main" class="page">
      <p>
        <A href={`/payments?day=${p.day}`}>{t.payments.back}</A>
      </p>
      <h1 tabIndex={-1}>
        {p.link_description}, {kes(p.amount)}
      </h1>
      <p>
        <StatusMark kind={k.kind}>{k.label}</StatusMark>
      </p>
      {p.attention.length > 0 && (
        <div class="notice notice-warn">
          <ul>
            {p.attention.map((a) => (
              <li key={a}>{t.attention[a] ?? a}</li>
            ))}
          </ul>
          <p class="small">{t.nextStep[p.attention.find((a) => t.nextStep[a]) ?? 'needs_review']}</p>
        </div>
      )}
      <dl class="dl">
        <dt>{t.payments.time}</dt>
        <dd>{whenYear(p.created_at)}</dd>
        <dt>{t.payments.buyer}</dt>
        <dd class="mono">{p.phone_masked ?? '–'}</dd>
        <dt>{t.payments.reference}</dt>
        <dd class="mono">{p.reference}</dd>
        {p.mpesa_receipt && (
          <>
            <dt>{t.payments.receipt}</dt>
            <dd class="mono">{p.mpesa_receipt}</dd>
          </>
        )}
        {p.receipt_code && (
          <>
            <dt>{t.payments.code}</dt>
            <dd class="mono">{p.receipt_code}</dd>
          </>
        )}
        {p.amount !== p.list_amount && (
          <>
            <dt>{t.links.amount}</dt>
            <dd>{kes(p.list_amount)}</dd>
          </>
        )}
        {p.internal_ref && (
          <>
            <dt>{t.link.note}</dt>
            <dd>{p.internal_ref}</dd>
          </>
        )}
        {p.flags.length > 0 && (
          <>
            <dt>{t.payments.flags}</dt>
            <dd class="mono small">{p.flags.join(', ')}</dd>
          </>
        )}
        {p.resolution && (
          <>
            <dt>{t.payments.resolved}</dt>
            <dd>
              {p.resolution === 'received'
                ? t.payments.received
                : p.resolution === 'not_received'
                  ? t.payments.notReceived
                  : t.payments.acknowledged}
              {p.resolution_note ? `: ${p.resolution_note}` : ''}
            </dd>
          </>
        )}
      </dl>
      <p>
        <A href={`/links/${p.link_id}`}>{t.link.heading}</A>
      </p>

      {needsDecision && props.role === 'owner' && (
        <form
          class="card"
          onSubmit={(e) => {
            e.preventDefault();
            setErrors({});
            if (!choice) {
              setErrors({ resolution: t.payments.resolve });
              return;
            }
            if (note.trim().length < 3) {
              setErrors({ note: t.payments.noteHint });
              document.getElementById('note')?.focus();
              return;
            }
            setConfirm(true);
          }}
          noValidate
        >
          <h2>{t.payments.resolve}</h2>
          <p class="muted">{t.payments.resolveLead}</p>
          <fieldset>
            <legend class="sr-only">{t.payments.resolve}</legend>
            {options.map(([v, label, hint]) => (
              <label class="choice" key={v}>
                <input type="radio" name="resolution" checked={choice === v} onChange={() => setChoice(v)} />
                <div>
                  <b>{label}</b>
                  <span>{hint}</span>
                </div>
              </label>
            ))}
            {errors.resolution && (
              <p class="error" role="alert">
                {errors.resolution}
              </p>
            )}
          </fieldset>
          <Field id="note" label={t.payments.note} hint={t.payments.noteHint} error={errors.note}>
            {(aria) => (
              <input
                {...aria}
                type="text"
                maxLength={120}
                autoComplete="off"
                enterKeyHint="done"
                value={note}
                onInput={(e) => setNote((e.target as HTMLInputElement).value)}
              />
            )}
          </Field>
          <ErrorNote error={general} />
          <button type="submit" class="btn btn-primary btn-block">
            {t.payments.save}
          </button>
          <Confirm
            open={confirm}
            title={t.payments.save}
            yes={t.payments.save}
            no={t.common.cancel}
            busy={busy}
            onYes={save}
            onNo={() => setConfirm(false)}
          >
            <p>
              {options.find((o) => o[0] === choice)?.[1]}: {options.find((o) => o[0] === choice)?.[2]}
            </p>
          </Confirm>
        </form>
      )}
      {needsDecision && props.role !== 'owner' && <p class="notice">{t.payments.onlyOwner}</p>}
      <p class="sr-only" role="status">
        {done ? t.payments.resolved : ''}
      </p>
    </main>
  );
}
