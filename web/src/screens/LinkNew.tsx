import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { api, ApiError, newKey, type Boot, type SellerLink } from '../api';
import { kes } from '../format';
import { go } from '../router';
import { t } from '../strings';
import { ErrorNote, Field, errorText } from '../ui';

type Form = {
  description: string;
  amount_mode: 'fixed' | 'open';
  unit_amount: string;
  quantity: string;
  min_amount: string;
  max_amount: string;
  use_mode: 'single' | 'multi';
  max_uses: string;
  expires_in_hours: string;
  internal_ref: string;
};

const BLANK: Form = {
  description: '',
  amount_mode: 'fixed',
  unit_amount: '',
  quantity: '',
  min_amount: '',
  max_amount: '',
  use_mode: 'single',
  max_uses: '',
  expires_in_hours: '',
  internal_ref: '',
};

const FIELD_ORDER = ['description', 'unit_amount', 'quantity', 'min_amount', 'max_amount', 'max_uses', 'internal_ref'];

function fromLink(l: SellerLink): Form {
  return {
    description: l.description,
    amount_mode: l.amount_mode,
    unit_amount: l.unit_amount ? String(l.unit_amount) : '',
    quantity: l.quantity > 1 ? String(l.quantity) : '',
    min_amount: l.min_amount ? String(l.min_amount) : '',
    max_amount: l.max_amount ? String(l.max_amount) : '',
    use_mode: l.use_mode,
    max_uses: l.max_uses ? String(l.max_uses) : '',
    expires_in_hours: '',
    internal_ref: l.internal_ref ?? '',
  };
}

export function LinkNew(props: { boot: Boot; online: boolean; from: string | null }) {
  const [form, setForm] = useState<Form>(BLANK);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [general, setGeneral] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [recent, setRecent] = useState<SellerLink[]>([]);
  // One key for this form: sending it twice (a double tap, a retry) makes one link.
  const clientKey = useRef(newKey());
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));

  useEffect(() => {
    api<SellerLink[]>('GET', '/api/links', undefined, { background: true }).then(
      (all) => {
        setRecent(all.slice(0, 4));
        const src = props.from ? all.find((l) => l.id === props.from) : null;
        if (src) setForm(fromLink(src));
      },
      () => undefined,
    );
  }, [props.from]);

  const total = useMemo(() => {
    const u = Number(form.unit_amount);
    const q = form.quantity === '' ? 1 : Number(form.quantity);
    return form.amount_mode === 'fixed' && Number.isInteger(u) && u > 0 && Number.isInteger(q) && q > 1 ? u * q : null;
  }, [form.amount_mode, form.unit_amount, form.quantity]);

  async function submit(e: Event) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErrors({});
    setGeneral(null);
    const body: Record<string, unknown> = {
      client_key: clientKey.current,
      description: form.description,
      amount_mode: form.amount_mode,
      use_mode: form.use_mode,
    };
    if (form.amount_mode === 'fixed') {
      body.unit_amount = form.unit_amount;
      if (form.quantity) body.quantity = form.quantity;
    } else {
      body.min_amount = form.min_amount;
      body.max_amount = form.max_amount;
    }
    if (form.use_mode === 'multi' && form.max_uses) body.max_uses = form.max_uses;
    if (form.expires_in_hours) body.expires_in_hours = form.expires_in_hours;
    if (form.internal_ref.trim()) body.internal_ref = form.internal_ref;
    try {
      const link = await api<SellerLink>('POST', '/api/links', body);
      go(`/links/${link.id}`);
    } catch (err) {
      if (err instanceof ApiError && err.field) {
        setErrors({ [err.field]: err.message });
        const first = FIELD_ORDER.find((f) => f === err.field) ?? err.field;
        queueMicrotask(() => document.getElementById(first)?.focus());
      } else {
        setGeneral(errorText(err));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <main id="main" class="page">
      <h1 tabIndex={-1}>{t.form.heading}</h1>
      {recent.length > 0 && !props.from && (
        <p class="noprint">
          {t.form.reuse}:{' '}
          {recent.map((l) => (
            <button key={l.id} type="button" class="btn btn-quiet btn-small" onClick={() => setForm(fromLink(l))}>
              {l.description}
            </button>
          ))}
        </p>
      )}
      <form onSubmit={submit} noValidate>
        <Field id="description" label={t.form.description} hint={t.form.descriptionHint} error={errors.description}>
          {(aria) => (
            <>
              <input
                {...aria}
                type="text"
                maxLength={40}
                autoComplete="off"
                enterKeyHint="next"
                value={form.description}
                onInput={(e) => set('description', (e.target as HTMLInputElement).value)}
              />
              <p class="hint">{t.form.counter(form.description.length)}</p>
            </>
          )}
        </Field>

        <fieldset>
          <legend>{t.form.amountMode}</legend>
          <label class="choice">
            <input
              type="radio"
              name="mode"
              checked={form.amount_mode === 'fixed'}
              onChange={() => set('amount_mode', 'fixed')}
            />
            <div>
              <b>{t.form.fixed}</b>
            </div>
          </label>
          <label class="choice">
            <input
              type="radio"
              name="mode"
              checked={form.amount_mode === 'open'}
              onChange={() => set('amount_mode', 'open')}
            />
            <div>
              <b>{t.form.open}</b>
            </div>
          </label>
        </fieldset>

        {form.amount_mode === 'fixed' ? (
          <>
            <Field id="unit_amount" label={t.form.unit} hint={t.form.unitHint} error={errors.unit_amount}>
              {(aria) => (
                <input
                  {...aria}
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete="off"
                  enterKeyHint="next"
                  value={form.unit_amount}
                  onInput={(e) => set('unit_amount', (e.target as HTMLInputElement).value.replace(/[^\d]/g, ''))}
                />
              )}
            </Field>
            <Field id="quantity" label={t.form.quantity} hint={t.form.quantityHint} optional error={errors.quantity}>
              {(aria) => (
                <input
                  {...aria}
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete="off"
                  enterKeyHint="next"
                  value={form.quantity}
                  onInput={(e) => set('quantity', (e.target as HTMLInputElement).value.replace(/[^\d]/g, ''))}
                />
              )}
            </Field>
            {total !== null && (
              <p class="notice" role="status">
                {t.form.total(kes(total))}
              </p>
            )}
          </>
        ) : (
          <>
            <Field id="min_amount" label={t.form.min} error={errors.min_amount}>
              {(aria) => (
                <input
                  {...aria}
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete="off"
                  enterKeyHint="next"
                  value={form.min_amount}
                  onInput={(e) => set('min_amount', (e.target as HTMLInputElement).value.replace(/[^\d]/g, ''))}
                />
              )}
            </Field>
            <Field id="max_amount" label={t.form.max} error={errors.max_amount}>
              {(aria) => (
                <input
                  {...aria}
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete="off"
                  enterKeyHint="next"
                  value={form.max_amount}
                  onInput={(e) => set('max_amount', (e.target as HTMLInputElement).value.replace(/[^\d]/g, ''))}
                />
              )}
            </Field>
          </>
        )}

        <fieldset>
          <legend>{t.form.useMode}</legend>
          <label class="choice">
            <input
              type="radio"
              name="use"
              checked={form.use_mode === 'single'}
              onChange={() => set('use_mode', 'single')}
            />
            <div>
              <b>{t.form.singleUse}</b>
              <span>{t.form.singleUseHint}</span>
            </div>
          </label>
          <label class="choice">
            <input
              type="radio"
              name="use"
              checked={form.use_mode === 'multi'}
              onChange={() => set('use_mode', 'multi')}
            />
            <div>
              <b>{t.form.multiUse}</b>
              <span>{t.form.multiUseHint}</span>
            </div>
          </label>
        </fieldset>
        {form.use_mode === 'multi' && (
          <Field id="max_uses" label={t.form.maxUses} hint={t.form.maxUsesHint} optional error={errors.max_uses}>
            {(aria) => (
              <input
                {...aria}
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="off"
                enterKeyHint="next"
                value={form.max_uses}
                onInput={(e) => set('max_uses', (e.target as HTMLInputElement).value.replace(/[^\d]/g, ''))}
              />
            )}
          </Field>
        )}

        <Field id="expires_in_hours" label={t.form.expiry} error={errors.expires_in_hours}>
          {(aria) => (
            <select
              {...aria}
              value={form.expires_in_hours}
              onChange={(e) => set('expires_in_hours', (e.target as HTMLSelectElement).value)}
            >
              <option value="">{t.form.expiryNone}</option>
              <option value="1">{t.form.expiry1}</option>
              <option value="24">{t.form.expiry24}</option>
              <option value="168">{t.form.expiry168}</option>
              <option value="720">{t.form.expiry720}</option>
            </select>
          )}
        </Field>

        <Field
          id="internal_ref"
          label={t.form.internal}
          hint={t.form.internalHint}
          optional
          error={errors.internal_ref}
        >
          {(aria) => (
            <input
              {...aria}
              type="text"
              maxLength={32}
              autoComplete="off"
              enterKeyHint="done"
              value={form.internal_ref}
              onInput={(e) => set('internal_ref', (e.target as HTMLInputElement).value)}
            />
          )}
        </Field>

        <ErrorNote error={general} />
        {!props.online && <p class="notice notice-warn">{t.form.offline}</p>}
        <button type="submit" class="btn btn-primary btn-block" disabled={busy || !props.online}>
          {busy ? t.form.submitting : t.form.submit}
        </button>
      </form>
    </main>
  );
}
