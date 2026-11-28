import { useCallback, useEffect, useState } from 'preact/hooks';
import { api, type Boot, type SellerLink } from '../api';
import { kes, when } from '../format';
import { t } from '../strings';
import { A, Failed, Loading, StatusMark } from '../ui';

export function amountText(
  l: Pick<SellerLink, 'amount_mode' | 'unit_amount' | 'quantity' | 'total' | 'min_amount' | 'max_amount'>,
): string {
  if (l.amount_mode === 'open') return t.links.buyerChooses(kes(l.min_amount ?? 0), kes(l.max_amount ?? 0));
  return l.quantity > 1
    ? `${kes(l.total ?? 0)} (${t.links.perUnit(kes(l.unit_amount ?? 0), l.quantity)})`
    : kes(l.total ?? 0);
}

export function linkMark(state: SellerLink['state']) {
  const kind =
    state === 'ok'
      ? 'ok'
      : state === 'claimed'
        ? 'wait'
        : state === 'held'
          ? 'warn'
          : state === 'paid' || state === 'limit_reached'
            ? 'ok'
            : 'off';
  return <StatusMark kind={kind}>{t.linkState[state] ?? state}</StatusMark>;
}

export function Links(props: { boot: Boot; role: 'owner' | 'assistant' }) {
  const [links, setLinks] = useState<SellerLink[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const load = useCallback(async () => {
    try {
      setLinks(await api<SellerLink[]>('GET', '/api/links'));
      setErr(null);
    } catch (e) {
      setErr(e);
    }
  }, []);
  useEffect(() => void load(), [load]);

  return (
    <main id="main" class="page page-wide">
      <div class="toolbar">
        <h1 tabIndex={-1}>{t.links.heading}</h1>
        <A href="/links/new" class="btn btn-primary">
          {t.links.new}
        </A>
      </div>
      {err ? <Failed error={err} onRetry={() => void load()} /> : null}
      {!links && !err && <Loading />}
      {links && links.length === 0 && (
        <div class="empty">
          <h2>{t.links.empty}</h2>
          <p>{t.links.emptyHelp}</p>
          <A href="/links/new" class="btn btn-primary">
            {t.links.new}
          </A>
          {props.boot.app.demo && props.role === 'owner' && (
            <p class="mt4">
              <button
                type="button"
                class="btn btn-secondary"
                onClick={async () => {
                  await api('POST', '/api/demo/sample-links', {});
                  await load();
                }}
              >
                {t.today.sample}
              </button>
              <span class="hint"> {t.today.sampleNote}</span>
            </p>
          )}
        </div>
      )}
      {links && links.length > 0 && (
        <div class="table-wrap">
          <table>
            <caption class="sr-only">{t.links.caption}</caption>
            <thead>
              <tr>
                <th scope="col">{t.links.description}</th>
                <th scope="col" class="num">
                  {t.links.amount}
                </th>
                <th scope="col" class="hide-sm">
                  {t.links.use}
                </th>
                <th scope="col">{t.links.state}</th>
                <th scope="col" class="num hide-sm">
                  {t.links.collected}
                </th>
              </tr>
            </thead>
            <tbody>
              {links.map((l) => (
                <tr key={l.id}>
                  <th scope="row" class="rowhead">
                    <A href={`/links/${l.id}`} class="rowlink">
                      {l.description}
                    </A>
                    <br />
                    <span class="muted small">{when(l.created_at)}</span>
                  </th>
                  <td class="num">{l.amount_mode === 'open' ? `${kes(l.min_amount ?? 0)}+` : kes(l.total ?? 0)}</td>
                  <td class="hide-sm">{l.use_mode === 'single' ? t.links.single : t.links.multi}</td>
                  <td>{linkMark(l.state)}</td>
                  <td class="num hide-sm">{kes(l.collected_kes ?? 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
