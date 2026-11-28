import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { countOutcomes, csvCell, csvExport, csvRow, repeatBuyers, successRate } from '../worker/domain/insights';

describe('outcomes', () => {
  it('buckets every status and counts an uncounted success with the reviews', () => {
    const o = countOutcomes([
      { status: 'succeeded', counted: 1 },
      { status: 'succeeded', counted: 1 },
      { status: 'succeeded', counted: 0 },
      { status: 'cancelled', counted: 0 },
      { status: 'failed', counted: 0 },
      { status: 'timed_out', counted: 0 },
      { status: 'needs_review', counted: 0 },
      { status: 'pending', counted: 0 },
      { status: 'requesting', counted: 0 },
    ]);
    expect(o).toEqual({ paid: 2, cancelled: 1, failed: 1, timed_out: 1, needs_review: 2, waiting: 2 });
  });

  it('computes a success rate over settled payments only', () => {
    expect(successRate({ paid: 3, cancelled: 1, failed: 0, timed_out: 0, needs_review: 0, waiting: 5 })).toEqual({
      paid: 3,
      settled: 4,
      percent: 75,
    });
    expect(
      successRate({ paid: 0, cancelled: 0, failed: 0, timed_out: 0, needs_review: 0, waiting: 2 }).percent,
    ).toBeNull();
  });

  it('keeps the rate between 0 and 100 (property)', () => {
    fc.assert(
      fc.property(fc.array(fc.nat(50), { minLength: 6, maxLength: 6 }), ([paid, a, b, c, d, w]) => {
        const r = successRate({ paid: paid!, cancelled: a!, failed: b!, timed_out: c!, needs_review: d!, waiting: w! });
        if (r.percent !== null) expect(r.percent >= 0 && r.percent <= 100).toBe(true);
      }),
    );
  });
});

describe('csv', () => {
  it('quotes commas, quotes and newlines', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
    expect(csvCell(1500)).toBe('1500');
  });

  it('defuses spreadsheet formulas', () => {
    for (const lead of ['=', '+', '-', '@', '\t', '\r'])
      expect(csvCell(`${lead}SUM(A1)`).replace(/^"/, '')).toMatch(/^'/);
  });

  it('never leaves a formula-leading cell unprotected (property)', () => {
    fc.assert(
      fc.property(fc.constantFrom('=', '+', '-', '@'), fc.string(), (lead, rest) => {
        const out = csvCell(lead + rest);
        expect(out.replace(/^"/, '').startsWith("'")).toBe(true);
      }),
    );
  });

  it('writes a header and one masked row per payment', () => {
    const csv = csvExport([
      {
        created_at: Date.parse('2026-11-28T09:00:00Z'),
        settled_at: null,
        link_description: 'Sandals, black',
        internal_ref: '=cmd',
        amount: 1500,
        status: 'succeeded',
        counted: 1,
        phone_masked: '07** *** 678',
        mpesa_receipt: 'MOCKABC123',
        receipt_code: 'K7M29-QXD4H',
        resolution: null,
      },
      {
        created_at: Date.parse('2026-11-28T09:05:00Z'),
        settled_at: null,
        link_description: 'Bag',
        internal_ref: null,
        amount: 800,
        status: 'succeeded',
        counted: 0,
        phone_masked: null,
        mpesa_receipt: 'MOCKDEF456',
        receipt_code: null,
        resolution: 'acknowledged',
      },
      {
        created_at: Date.parse('2026-11-28T09:10:00Z'),
        settled_at: null,
        link_description: 'Bag',
        internal_ref: null,
        amount: 800,
        status: 'cancelled',
        counted: 0,
        phone_masked: '07** *** 111',
        mpesa_receipt: 'SHOULDNOTSHOW',
        receipt_code: null,
        resolution: null,
      },
    ]);
    const lines = csv.trim().split('\r\n');
    expect(lines[0]).toBe(
      'date,time_nairobi,link,internal_ref,amount_kes,outcome,buyer_number_masked,mpesa_receipt,verify_code,resolution',
    );
    expect(lines[1]).toBe(
      '2026-11-28,12:00,"Sandals, black",\'=cmd,1500,succeeded,07** *** 678,MOCKABC123,K7M29-QXD4H,',
    );
    expect(lines[2]).toContain(',paid_twice,,MOCKDEF456,,acknowledged');
    expect(lines[3]).not.toContain('SHOULDNOTSHOW');
    expect(csv.endsWith('\r\n')).toBe(true);
    expect(csvRow(['a', 1])).toBe('a,1');
  });
});

describe('repeatBuyers', () => {
  it('lists opted-in numbers with two or more payments, most frequent first, and skips rows without a hash', () => {
    const rows = [
      { phone_masked: '07** *** 111', phone_hash: 'a', amount: 100 },
      { phone_masked: '07** *** 111', phone_hash: 'a', amount: 200 },
      { phone_masked: '07** *** 222', phone_hash: 'b', amount: 900 },
      { phone_masked: '07** *** 333', phone_hash: 'c', amount: 50 },
      { phone_masked: '07** *** 333', phone_hash: 'c', amount: 50 },
      { phone_masked: '07** *** 333', phone_hash: 'c', amount: 50 },
      { phone_masked: null, phone_hash: null, amount: 70 },
      { phone_masked: null, phone_hash: null, amount: 70 },
    ];
    expect(repeatBuyers(rows)).toEqual([
      { phone_masked: '07** *** 333', count: 3, total_kes: 150 },
      { phone_masked: '07** *** 111', count: 2, total_kes: 300 },
    ]);
  });
});
