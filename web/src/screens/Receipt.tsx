import { useEffect, useState } from 'preact/hooks';
import { api, ApiError, type ReceiptView } from '../api';
import { kes, whenYear } from '../format';
import { canShare, systemShare, whatsappUrl } from '../share';
import { t } from '../strings';
import { A, Confirm, CopyButton, Loading, QrCode, errorText } from '../ui';

export function Receipt(props: { id: string }) {
  const [r, setR] = useState<ReceiptView | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    api<ReceiptView>('GET', `/api/pub/receipts/${props.id}`).then(setR, setErr);
  }, [props.id]);

  async function forget() {
    setBusy(true);
    try {
      const out = await api<{ forgotten: boolean }>('POST', `/api/pub/receipts/${props.id}/forget`, {});
      setMessage(out.forgotten ? t.receipt.forgotten : t.receipt.nothingToForget);
      setR(await api<ReceiptView>('GET', `/api/pub/receipts/${props.id}`));
    } catch (e) {
      setMessage(errorText(e));
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  }

  if (err) {
    const notFound = err instanceof ApiError && err.status === 404;
    return (
      <main id="main" class="page page-public">
        <h1 tabIndex={-1}>{notFound ? t.receipt.notFound : t.errors.generic}</h1>
        <p>{notFound ? t.receipt.notFoundBody : errorText(err)}</p>
      </main>
    );
  }
  if (!r) {
    return (
      <main id="main" class="page page-public">
        <h1 class="sr-only" tabIndex={-1}>
          {t.receipt.heading}
        </h1>
        <Loading />
      </main>
    );
  }
  const verifyUrl = `${location.origin}/verify/${encodeURIComponent(r.code)}`;
  const shareText = t.receipt.shareText(r.seller_name, kes(r.amount), `${location.origin}/r/${r.id}`);
  return (
    <main id="main" class="page page-public">
      <h1 tabIndex={-1}>{t.receipt.heading}</h1>
      <section class="receipt" aria-label={t.receipt.heading}>
        <p class="ledger-label">{t.receipt.amount}</p>
        <p class="m0">
          <span class="money money-xl">
            <span class="cur">KES</span> {new Intl.NumberFormat('en-KE').format(r.amount)}
          </span>
        </p>
        <dl class="dl mt4">
          <dt>{t.receipt.paidTo}</dt>
          <dd>{r.seller_name}</dd>
          <dt>{t.receipt.for}</dt>
          <dd>{r.description}</dd>
          <dt>{t.receipt.when}</dt>
          <dd>{whenYear(r.paid_at)}</dd>
          <dt>{t.receipt.mpesa}</dt>
          <dd class="mono">{r.mpesa_receipt}</dd>
          {r.phone_masked && (
            <>
              <dt>{t.receipt.number}</dt>
              <dd class="mono">{r.phone_masked}</dd>
            </>
          )}
        </dl>
        <p class="ledger-label">{t.receipt.verifyCode}</p>
        <p class="code" aria-label={r.code.split('').join(' ')}>
          {r.code}
        </p>
        <QrCode text={verifyUrl} label={t.receipt.qr} size={140} />
        <p class="receipt-foot">{t.receipt.verifyHelp}</p>
        <p class="receipt-foot">
          {t.receipt.unverifiedSeller} {t.receipt.footer}
        </p>
      </section>
      <div class="row noprint">
        <button type="button" class="btn btn-primary" onClick={() => window.print()}>
          {t.receipt.save}
        </button>
        {canShare() ? (
          <button
            type="button"
            class="btn btn-secondary"
            onClick={() =>
              systemShare({ title: t.receipt.heading, text: shareText, url: `${location.origin}/r/${r.id}` })
            }
          >
            {t.receipt.share}
          </button>
        ) : (
          <a class="btn btn-secondary" href={whatsappUrl(shareText)} target="_blank" rel="noopener noreferrer">
            {t.link.whatsapp}
          </a>
        )}
        <CopyButton text={r.code} label={t.receipt.copyCode} done={t.receipt.copied} failed={t.link.copyFailed} />
      </div>
      <p class="noprint mt4">
        <A href={`/verify/${encodeURIComponent(r.code)}`}>{t.nav.verify}</A>
      </p>
      {r.phone_masked && (
        <div class="noprint mt4">
          <button type="button" class="btn btn-quiet" onClick={() => setConfirm(true)}>
            {t.receipt.forget}
          </button>
        </div>
      )}
      <p class="sr-only" role="status">
        {message ?? ''}
      </p>
      {message && <p class="notice notice-ok noprint">{message}</p>}
      <Confirm
        open={confirm}
        title={t.receipt.forgetTitle}
        yes={t.receipt.forgetYes}
        no={t.receipt.forgetNo}
        danger
        busy={busy}
        onYes={forget}
        onNo={() => setConfirm(false)}
      >
        <p>{t.receipt.forgetBody}</p>
      </Confirm>
    </main>
  );
}
