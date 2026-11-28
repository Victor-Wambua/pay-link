import { useCallback, useEffect, useState } from 'preact/hooks';
import { api, type SellerLink, type SellerPayment } from '../api';
import { clockOf, kes, when } from '../format';
import { canShare, systemShare, whatsappUrl } from '../share';
import { t } from '../strings';
import { A, CopyButton, ErrorNote, Failed, Loading, QrCode, StatusMark, errorText } from '../ui';
import { amountText, linkMark } from './Links';
import { statusKind } from './Today';

export function LinkDetail(props: { id: string; role: 'owner' | 'assistant' }) {
  const [data, setData] = useState<{ link: SellerLink; payments: SellerPayment[] } | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [note, setNote] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api('GET', `/api/links/${props.id}`));
      setErr(null);
    } catch (e) {
      setErr(e);
    }
  }, [props.id]);
  useEffect(() => void load(), [load]);

  async function act(path: 'disable' | 'enable' | 'reinstate', done: string) {
    setActionError(null);
    try {
      await api('POST', `/api/links/${props.id}/${path}`, {});
      setNote(done);
      await load();
    } catch (e) {
      setActionError(errorText(e));
    }
  }

  if (err) {
    return (
      <main id="main" class="page">
        <h1 tabIndex={-1}>{t.link.heading}</h1>
        <Failed error={err} onRetry={() => void load()} />
      </main>
    );
  }
  if (!data) {
    return (
      <main id="main" class="page">
        <h1 tabIndex={-1}>{t.link.heading}</h1>
        <Loading />
      </main>
    );
  }
  const { link, payments } = data;
  const url = `${location.origin}/p/${link.id}`;
  const message =
    link.amount_mode === 'fixed'
      ? t.link.message(link.description, kes(link.total ?? 0), url)
      : t.link.messageOpen(link.description, url);

  return (
    <main id="main" class="page page-wide">
      <h1 tabIndex={-1}>{link.description}</h1>
      <p>
        {linkMark(link.state)} <span class="muted"> {amountText(link)}</span>
      </p>
      {link.state === 'held' && (
        <div class="notice notice-warn">
          <p>{t.link.held}</p>
          {props.role === 'owner' && (
            <button type="button" class="btn btn-secondary" onClick={() => act('reinstate', t.link.onDone)}>
              {t.link.reinstate}
            </button>
          )}
        </div>
      )}
      <div class="cols">
        <section class="card share" aria-labelledby="share-h">
          <h2 id="share-h" class="sr-only">
            {t.link.heading}
          </h2>
          <QrCode text={url} label={t.link.qr} />
          <p class="small muted">{t.link.qrCaption}</p>
          <p class="urlbox mono" aria-label={t.link.url}>
            {url}
          </p>
          <div class="row">
            <a class="btn btn-primary" href={whatsappUrl(message)} target="_blank" rel="noopener noreferrer">
              {t.link.whatsapp}
            </a>
            <CopyButton text={url} label={t.link.copy} done={t.link.copied} failed={t.link.copyFailed} />
            {canShare() && (
              <button
                type="button"
                class="btn btn-secondary"
                onClick={() => systemShare({ title: link.description, text: message, url })}
              >
                {t.link.share}
              </button>
            )}
            <a class="btn btn-quiet" href={`/p/${link.id}`} target="_blank" rel="noopener">
              {t.link.open}
            </a>
          </div>
        </section>

        <section aria-labelledby="facts-h">
          <h2 id="facts-h">{t.link.status}</h2>
          <dl class="dl">
            <dt>{t.links.use}</dt>
            <dd>{link.use_mode === 'single' ? t.links.single : t.links.multi}</dd>
            <dt>{t.link.uses}</dt>
            <dd>{t.link.usesOf(link.paid_count, link.max_uses)}</dd>
            <dt>{t.link.expires}</dt>
            <dd>{link.expires_at ? when(link.expires_at) : t.link.never}</dd>
            <dt>{t.links.collected}</dt>
            <dd>{kes(link.collected_kes ?? 0)}</dd>
            {link.internal_ref && (
              <>
                <dt>{t.link.note}</dt>
                <dd>{link.internal_ref}</dd>
              </>
            )}
          </dl>
          <p class="sr-only" role="status">
            {note ?? ''}
          </p>
          {note && <p class="notice notice-ok">{note}</p>}
          <ErrorNote error={actionError} />
          <div class="row">
            {link.status === 'active' && (
              <button type="button" class="btn btn-secondary" onClick={() => act('disable', t.link.offDone)}>
                {t.link.off}
              </button>
            )}
            {link.status === 'disabled' && (
              <button type="button" class="btn btn-secondary" onClick={() => act('enable', t.link.onDone)}>
                {t.link.on}
              </button>
            )}
            <A href={`/links/new?from=${link.id}`} class="btn btn-quiet">
              {t.link.like}
            </A>
          </div>
        </section>
      </div>

      <section aria-labelledby="pay-h">
        <h2 id="pay-h">{t.link.payments}</h2>
        {payments.length === 0 ? (
          <p class="muted">{t.link.paymentsNone}</p>
        ) : (
          <div class="table-wrap">
            <table>
              <caption class="sr-only">{t.link.paymentsCaption}</caption>
              <thead>
                <tr>
                  <th scope="col">{t.payments.time}</th>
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
                {payments.map((p) => {
                  const k = statusKind(p);
                  return (
                    <tr key={p.id}>
                      <th scope="row" class="rowhead">
                        <A href={`/payments/${p.id}`} class="rowlink">
                          {clockOf(p.created_at)}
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
      </section>
    </main>
  );
}
