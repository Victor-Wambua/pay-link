import { useCallback, useEffect, useState } from 'preact/hooks';
import { addDays, nairobiDate } from '../../../shared/time';
import { api, type Boot, type Dashboard, type SellerLink, type SellerPayment } from '../api';
import { clockOf, dayLabel, kes, when } from '../format';
import { go, useRoute } from '../router';
import { t } from '../strings';
import { A, Confirm, ErrorNote, Failed, Loading, Money, StatusMark, errorText } from '../ui';
import { TryThis } from './Login';

export function statusKind(p: Pick<SellerPayment, 'status' | 'counted' | 'confirming'>): {
  kind: 'ok' | 'wait' | 'bad' | 'warn' | 'off';
  label: string;
} {
  if (p.status === 'succeeded')
    return p.counted ? { kind: 'ok', label: t.status.succeeded } : { kind: 'warn', label: t.status.paid_twice };
  if (p.status === 'pending') return { kind: 'wait', label: p.confirming ? t.status.confirming : t.status.pending };
  if (p.status === 'requesting') return { kind: 'wait', label: t.status.requesting };
  if (p.status === 'needs_review') return { kind: 'warn', label: t.status.needs_review };
  if (p.status === 'failed') return { kind: 'bad', label: t.status.failed };
  return { kind: 'off', label: t.status[p.status] };
}

export function AttentionItem(props: { p: SellerPayment }) {
  const { p } = props;
  const first = p.attention.find((a) => t.nextStep[a]) ?? p.attention[0] ?? 'needs_review';
  return (
    <li class="notice notice-warn nolist">
      <p>
        <A href={`/payments/${p.id}`} class="rowlink">
          {p.link_description}, {kes(p.amount)}
        </A>{' '}
        <span class="small">({when(p.created_at)})</span>
      </p>
      <ul>
        {p.attention.map((a) => (
          <li key={a}>{t.attention[a] ?? a}</li>
        ))}
      </ul>
      <p class="small">{t.nextStep[first] ?? t.nextStep.needs_review}</p>
    </li>
  );
}

export function Today(props: { boot: Boot }) {
  const route = useRoute();
  const day = route.query.get('day') ?? nairobiDate(Date.now());
  const [data, setData] = useState<Dashboard | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [closing, setClosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);
  const [links, setLinks] = useState<SellerLink[] | null>(null);
  const [resetting, setResetting] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [resetNote, setResetNote] = useState<string | null>(null);
  const [resetError, setResetError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api<Dashboard>('GET', `/api/dashboard?day=${day}`));
      setErr(null);
    } catch (e) {
      setErr(e);
    }
  }, [day]);
  useEffect(() => {
    setData(null);
    void load();
    api<SellerLink[]>('GET', '/api/links', undefined, { background: true }).then(setLinks, () => undefined);
  }, [load]);

  async function close() {
    setBusy(true);
    setCloseError(null);
    try {
      setData(await api<Dashboard>('POST', '/api/day/close', { day }));
      setClosing(false);
    } catch (e) {
      setCloseError(errorText(e));
      setClosing(false);
    } finally {
      setBusy(false);
    }
  }

  async function resetDemo() {
    setResetBusy(true);
    setResetError(null);
    try {
      const out = await api<{ removed: { links: number; payments: number; receipts: number } }>(
        'POST',
        '/api/demo/reset',
        { confirm: true },
      );
      setResetNote(t.today.resetDone(out.removed.links, out.removed.payments, out.removed.receipts));
      setResetting(false);
      setLinks(await api<SellerLink[]>('GET', '/api/links'));
      await load();
    } catch (e) {
      setResetting(false);
      setResetError(errorText(e));
    } finally {
      setResetBusy(false);
    }
  }

  const todayDate = nairobiDate(Date.now());
  const nav = (d: string) => go(d === todayDate ? '/today' : `/today?day=${d}`);

  return (
    <main id="main" class="page page-wide">
      <h1 tabIndex={-1}>{t.today.heading}</h1>
      <div class="daynav noprint">
        <button type="button" class="btn btn-quiet btn-small" onClick={() => nav(addDays(day, -1))}>
          {t.today.prevDay}
        </button>
        <span class="day">{dayLabel(day)}</span>
        <button
          type="button"
          class="btn btn-quiet btn-small"
          onClick={() => nav(addDays(day, 1))}
          disabled={day >= todayDate}
        >
          {t.today.nextDay}
        </button>
        {day !== todayDate && (
          <button type="button" class="btn btn-quiet btn-small" onClick={() => nav(todayDate)}>
            {t.today.todayButton}
          </button>
        )}
      </div>
      {err ? <Failed error={err} onRetry={() => void load()} /> : null}
      {!data && !err && <Loading />}
      {data && (
        <>
          <section class="ledger" aria-labelledby="collected-label">
            <h2 class="ledger-label" id="collected-label">
              {t.today.collected}
            </h2>
            <p class="m0">
              <Money value={data.collected_kes} size="xl" />
            </p>
            <p class="ledger-note">{t.today.collectedNote}</p>
          </section>
          <dl class="facts">
            <div>
              <dt>{t.today.paid}</dt>
              <dd>{data.paid_count}</dd>
            </div>
            <div>
              <dt>{t.today.attempts}</dt>
              <dd>{data.attempts}</dd>
            </div>
            <div>
              <dt>{t.today.success}</dt>
              <dd>
                {data.success.percent === null ? '–' : `${data.success.percent}%`}
                <small>
                  {data.success.percent === null
                    ? t.today.successNone
                    : t.today.successDetail(data.success.paid, data.success.settled)}
                </small>
              </dd>
            </div>
            <div>
              <dt>{t.today.yesterday}</dt>
              <dd>
                <Money value={data.yesterday_kes} />
              </dd>
            </div>
          </dl>
          {data.hand_recorded.count > 0 && (
            <p class="notice">
              <b>{t.today.handRecorded}:</b> {kes(data.hand_recorded.amount_kes)} in {data.hand_recorded.count}.{' '}
              {t.today.handRecordedNote}
            </p>
          )}

          <div class="cols">
            <div>
              <section aria-labelledby="att-h">
                <h2 id="att-h">{t.today.attention}</h2>
                {data.attention.length === 0 ? (
                  <p class="muted">{t.today.attentionNone}</p>
                ) : (
                  <ul class="list">
                    {data.attention.map((p) => (
                      <AttentionItem key={p.id} p={p} />
                    ))}
                  </ul>
                )}
              </section>

              <section aria-labelledby="recent-h">
                <h2 id="recent-h">{t.today.recent}</h2>
                {data.recent.length === 0 ? (
                  <p class="muted">{t.today.recentNone}</p>
                ) : (
                  <div class="table-wrap">
                    <table>
                      <caption class="sr-only">{t.today.recentCaption}</caption>
                      <thead>
                        <tr>
                          <th scope="col">{t.payments.time}</th>
                          <th scope="col">{t.payments.link}</th>
                          <th scope="col" class="num">
                            {t.payments.amount}
                          </th>
                          <th scope="col">{t.payments.outcome}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.recent.map((p) => {
                          const k = statusKind(p);
                          return (
                            <tr key={p.id}>
                              <td>{clockOf(p.created_at)}</td>
                              <th scope="row" class="rowhead">
                                <A href={`/payments/${p.id}`} class="rowlink">
                                  {p.link_description}
                                </A>
                              </th>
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
                <p>
                  <A href={`/payments?day=${day}`}>{t.nav.payments}</A>
                </p>
              </section>
            </div>

            <div>
              <section aria-labelledby="out-h">
                <h2 id="out-h">{t.today.outcomes}</h2>
                <div class="table-wrap">
                  <table>
                    <caption class="sr-only">{t.today.outcomesCaption}</caption>
                    <thead>
                      <tr>
                        <th scope="col">{t.today.outcome}</th>
                        <th scope="col" class="num">
                          {t.today.count}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {(Object.keys(data.outcomes) as (keyof typeof data.outcomes)[]).map((k) => (
                        <tr key={k}>
                          <th scope="row" class="rowhead">
                            {t.outcome[k]}
                          </th>
                          <td class="num">{data.outcomes[k]}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              <section aria-labelledby="links-h">
                <h2 id="links-h">{t.today.links}</h2>
                <dl class="dl">
                  <dt>{t.today.linksActive}</dt>
                  <dd>{data.links.active}</dd>
                  <dt>{t.today.linksPaid}</dt>
                  <dd>{data.links.paid}</dd>
                  <dt>{t.today.linksExpired}</dt>
                  <dd>{data.links.expired}</dd>
                  <dt>{t.today.linksOff}</dt>
                  <dd>{data.links.off}</dd>
                </dl>
                {props.boot.app.demo && links && links.length === 0 && (
                  <>
                    <button
                      type="button"
                      class="btn btn-secondary"
                      onClick={async () => {
                        await api('POST', '/api/demo/sample-links', {});
                        setLinks(await api<SellerLink[]>('GET', '/api/links'));
                        await load();
                      }}
                    >
                      {t.today.sample}
                    </button>
                    <p class="hint">{t.today.sampleNote}</p>
                  </>
                )}
              </section>

              <section aria-labelledby="rep-h">
                <h2 id="rep-h">{t.today.repeat}</h2>
                <p class="hint">{t.today.repeatLead}</p>
                {data.repeat_buyers.length === 0 ? (
                  <p class="muted">{t.today.repeatNone}</p>
                ) : (
                  <div class="table-wrap">
                    <table>
                      <caption class="sr-only">{t.today.repeatCaption}</caption>
                      <thead>
                        <tr>
                          <th scope="col">{t.today.repeatNumber}</th>
                          <th scope="col" class="num">
                            {t.today.repeatCount}
                          </th>
                          <th scope="col" class="num">
                            {t.today.repeatTotal}
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.repeat_buyers.map((b) => (
                          <tr key={b.phone_masked}>
                            <td class="mono">{b.phone_masked}</td>
                            <td class="num">{b.count}</td>
                            <td class="num">{kes(b.total_kes)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>
          </div>

          <section aria-labelledby="close-h" class="card">
            <h2 id="close-h">{t.today.close}</h2>
            {data.close.closed ? (
              <>
                <p>{t.today.closedBy(data.close.closed_by_name, when(data.close.closed_at))}</p>
                <dl class="dl">
                  <dt>{t.today.frozen}</dt>
                  <dd>
                    {kes(data.close.summary.collected_kes)} in {data.close.summary.paid_count}
                  </dd>
                  {data.close.after_close.paid_count > 0 && (
                    <>
                      <dt>{t.today.afterClose}</dt>
                      <dd>
                        {t.today.afterCloseNote(
                          kes(data.close.after_close.collected_kes),
                          data.close.after_close.paid_count,
                        )}
                      </dd>
                    </>
                  )}
                </dl>
              </>
            ) : (
              <>
                <p class="muted">{t.today.closeBody}</p>
                <ErrorNote error={closeError} />
                <button type="button" class="btn btn-secondary" onClick={() => setClosing(true)}>
                  {t.today.close}
                </button>
              </>
            )}
            <p class="mt4">
              <a class="btn btn-secondary" href={`/api/export.csv?day=${day}`} download>
                {t.today.export}
              </a>
            </p>
            <p class="hint">{t.today.exportNote}</p>
          </section>
          <Confirm
            open={closing}
            title={t.today.closeTitle}
            yes={t.today.closeYes}
            no={t.today.closeNo}
            busy={busy}
            onYes={close}
            onNo={() => setClosing(false)}
          >
            <p>{t.today.closeBody}</p>
          </Confirm>
          {props.boot.app.demo && (
            <section aria-labelledby="demo-h" class="card">
              <h2 id="demo-h">{t.today.demoData}</h2>
              <p class="muted">{t.today.demoDataLead}</p>
              <ErrorNote error={resetError} />
              <p class="sr-only" role="status">
                {resetNote ?? ''}
              </p>
              {resetNote && <p class="notice notice-ok">{resetNote}</p>}
              <button type="button" class="btn btn-danger" onClick={() => setResetting(true)}>
                {t.today.reset}
              </button>
              <Confirm
                open={resetting}
                title={t.today.resetTitle}
                yes={t.today.resetYes}
                no={t.today.resetNo}
                danger
                busy={resetBusy}
                onYes={resetDemo}
                onNo={() => setResetting(false)}
              >
                <p>{t.today.resetBody}</p>
              </Confirm>
            </section>
          )}
          {props.boot.app.demo && <TryThis />}
        </>
      )}
    </main>
  );
}
