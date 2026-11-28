/** Whole Kenyan shillings only. Amounts are integers everywhere: never floats, never cents. */

/** The most the gateway accepts for one payment with a secret key. */
export const GATEWAY_MAX_KES = 150_000;
export const DEFAULT_MAX_LINK_KES = 50_000;
/** The flat charge in the sandbox environment, whatever the link says. */
export const SANDBOX_CHARGE_KES = 1;

export type AmountCheck =
  { ok: true; amount: number } | { ok: false; reason: 'empty' | 'not_whole' | 'too_small' | 'too_large' };

/** Validates a whole-shilling amount from a form or an API body between `min` and `max` inclusive. */
export function checkWholeKes(input: unknown, min: number, max: number): AmountCheck {
  if (input === '' || input === null || input === undefined) return { ok: false, reason: 'empty' };
  const n =
    typeof input === 'number'
      ? input
      : typeof input === 'string' && /^\s*\d{1,9}\s*$/.test(input)
        ? Number(input)
        : NaN;
  if (!Number.isSafeInteger(n)) return { ok: false, reason: 'not_whole' };
  if (n < min) return { ok: false, reason: 'too_small' };
  if (n > max) return { ok: false, reason: 'too_large' };
  return { ok: true, amount: n };
}

const fmt = new Intl.NumberFormat('en-KE', { maximumFractionDigits: 0 });

/** 12500 -> "12,500". */
export function formatKes(n: number): string {
  return fmt.format(n);
}

/** 12500 -> "KES 12,500" for text where the currency must be explicit. */
export function kesText(n: number): string {
  return `KES ${formatKes(n)}`;
}
