/** Figures and exports. Pure functions over rows already loaded from D1. */
import { nairobiDate, nairobiTime } from '../../shared/time';

export interface OutcomeCounts {
  paid: number;
  cancelled: number;
  failed: number;
  timed_out: number;
  needs_review: number;
  waiting: number;
}

export const EMPTY_OUTCOMES: OutcomeCounts = {
  paid: 0,
  cancelled: 0,
  failed: 0,
  timed_out: 0,
  needs_review: 0,
  waiting: 0,
};

/** Buckets payment rows for the outcome breakdown. A succeeded but uncounted payment is shown with the reviews. */
export function countOutcomes(rows: { status: string; counted: number }[]): OutcomeCounts {
  const out = { ...EMPTY_OUTCOMES };
  for (const r of rows) {
    if (r.status === 'succeeded') {
      if (r.counted) out.paid++;
      else out.needs_review++;
    } else if (r.status === 'cancelled') out.cancelled++;
    else if (r.status === 'failed') out.failed++;
    else if (r.status === 'timed_out') out.timed_out++;
    else if (r.status === 'needs_review') out.needs_review++;
    else out.waiting++;
  }
  return out;
}

/**
 * Success rate: payments that were paid out of payments that reached an answer. Payments still waiting are left out
 * (they have no outcome yet), so the figure does not dip while a buyer is mid-prompt. `null` when nothing has settled.
 */
export function successRate(o: OutcomeCounts): { paid: number; settled: number; percent: number | null } {
  const settled = o.paid + o.cancelled + o.failed + o.timed_out + o.needs_review;
  return { paid: o.paid, settled, percent: settled === 0 ? null : Math.round((o.paid / settled) * 100) };
}

/** A cell that a spreadsheet will not run as a formula, and that survives commas, quotes and newlines. */
export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export function csvRow(cells: (string | number | null | undefined)[]): string {
  return cells.map(csvCell).join(',');
}

export interface ExportRow {
  created_at: number;
  settled_at: number | null;
  link_description: string;
  internal_ref: string | null;
  amount: number;
  status: string;
  counted: number;
  phone_masked: string | null;
  mpesa_receipt: string | null;
  receipt_code: string | null;
  resolution: string | null;
}

export const CSV_HEADER = [
  'date',
  'time_nairobi',
  'link',
  'internal_ref',
  'amount_kes',
  'outcome',
  'buyer_number_masked',
  'mpesa_receipt',
  'verify_code',
  'resolution',
];

/** One CSV line per payment. Phone numbers are masked; the full number is never exported. */
export function csvExport(rows: ExportRow[]): string {
  const lines = [csvRow(CSV_HEADER)];
  for (const r of rows) {
    lines.push(
      csvRow([
        nairobiDate(r.created_at),
        nairobiTime(r.created_at),
        r.link_description,
        r.internal_ref,
        r.amount,
        r.status === 'succeeded' && !r.counted ? 'paid_twice' : r.status,
        r.phone_masked,
        r.status === 'succeeded' ? r.mpesa_receipt : null,
        r.receipt_code,
        r.resolution,
      ]),
    );
  }
  return `${lines.join('\r\n')}\r\n`;
}

/** Repeat buyers: opted-in numbers (masked) with at least two counted payments. */
export function repeatBuyers(
  rows: { phone_masked: string | null; phone_hash: string | null; amount: number }[],
): { phone_masked: string; count: number; total_kes: number }[] {
  const by = new Map<string, { phone_masked: string; count: number; total_kes: number }>();
  for (const r of rows) {
    if (!r.phone_hash || !r.phone_masked) continue;
    const cur = by.get(r.phone_hash) ?? { phone_masked: r.phone_masked, count: 0, total_kes: 0 };
    cur.count++;
    cur.total_kes += r.amount;
    by.set(r.phone_hash, cur);
  }
  return [...by.values()].filter((b) => b.count >= 2).sort((a, b) => b.count - a.count || b.total_kes - a.total_kes);
}
