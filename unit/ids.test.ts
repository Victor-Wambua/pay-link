import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  base32,
  codeFromProof,
  displayCode,
  isSignedId,
  newSignedId,
  normaliseCode,
  receiptProof,
  SIGNED_ID_LENGTH,
  type ReceiptFields,
} from '../worker/domain/ids';

const SECRET = 'test-signing-secret-0123456789abcdef';

describe('signed ids', () => {
  it('issues 20-character ids that verify for their own kind only', async () => {
    const id = await newSignedId(SECRET, 'link');
    expect(id).toHaveLength(SIGNED_ID_LENGTH);
    expect(await isSignedId(SECRET, 'link', id)).toBe(true);
    expect(await isSignedId(SECRET, 'receipt', id)).toBe(false);
  });

  it('refuses ids signed with another secret', async () => {
    const id = await newSignedId('another-secret-0123456789abcdefghij', 'link');
    expect(await isSignedId(SECRET, 'link', id)).toBe(false);
  });

  it('refuses every single-character change, at every position (exhaustive)', async () => {
    const id = await newSignedId(SECRET, 'link', new Uint8Array(10).fill(7));
    const alphabet = '0123456789abcdefghjkmnpqrstvwxyz';
    let checked = 0;
    for (let i = 0; i < id.length; i++) {
      for (const ch of alphabet) {
        if (ch === id[i]) continue;
        const changed = id.slice(0, i) + ch + id.slice(i + 1);
        expect(await isSignedId(SECRET, 'link', changed), `${changed} at ${i}`).toBe(false);
        checked++;
      }
    }
    expect(checked).toBe(20 * 31);
  });

  it('refuses malformed input without throwing', async () => {
    for (const bad of [
      undefined,
      null,
      42,
      '',
      'short',
      'x'.repeat(20),
      'a'.repeat(19),
      'A'.repeat(20),
      'ü'.repeat(20),
    ])
      expect(await isSignedId(SECRET, 'link', bad)).toBe(false);
  });

  it('gives different ids for different random parts', async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) seen.add(await newSignedId(SECRET, 'link'));
    expect(seen.size).toBe(200);
  });

  it('encodes known bytes to the Crockford alphabet', () => {
    expect(base32(new Uint8Array([0, 0, 0, 0, 0]), 8)).toBe('00000000');
    expect(base32(new Uint8Array([255, 255, 255, 255, 255]), 8)).toBe('zzzzzzzz');
    expect(base32(new Uint8Array([255]), 2)).toBe('zw');
  });
});

describe('receipt proofs and verify codes', () => {
  const fields: ReceiptFields = {
    id: 'rcpid',
    paymentId: 'pay_1',
    linkId: 'link1',
    sellerId: 'seller1',
    amount: 1500,
    mpesaReceipt: 'MOCKABC123',
    paidAt: 1_800_000_000_000,
  };

  it('is deterministic for the same fields and secret', async () => {
    expect(await receiptProof(SECRET, fields)).toBe(await receiptProof(SECRET, fields));
  });

  it('changes when any field or the secret changes', async () => {
    const base = await receiptProof(SECRET, fields);
    const variants: ReceiptFields[] = [
      { ...fields, id: 'rcpid2' },
      { ...fields, paymentId: 'pay_2' },
      { ...fields, linkId: 'link2' },
      { ...fields, sellerId: 'seller2' },
      { ...fields, amount: 1501 },
      { ...fields, mpesaReceipt: 'MOCKABC124' },
      { ...fields, paidAt: fields.paidAt + 1 },
    ];
    for (const v of variants) expect(await receiptProof(SECRET, v)).not.toBe(base);
    expect(await receiptProof('other-secret-0123456789abcdefghijkl', fields)).not.toBe(base);
  });

  it('makes a 10-character code that a person can type back (property)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 150000 }),
        fc.string({ minLength: 8, maxLength: 12 }),
        async (amount, r) => {
          const proof = await receiptProof(SECRET, { ...fields, amount, mpesaReceipt: r });
          const code = codeFromProof(proof);
          expect(code).toHaveLength(10);
          expect(normaliseCode(displayCode(code))).toBe(code);
          expect(normaliseCode(displayCode(code).toLowerCase())).toBe(code);
          expect(normaliseCode(` ${displayCode(code)} `)).toBe(code);
        },
      ),
      { numRuns: 50 },
    );
  });

  it('reads the letters people confuse and refuses what is not a code', () => {
    expect(normaliseCode('OOOOO-IIIII')).toBe('0000011111');
    expect(normaliseCode('LLLLL LLLLL')).toBe('1111111111');
    expect(normaliseCode('abc')).toBeNull();
    expect(normaliseCode('')).toBeNull();
    expect(normaliseCode('uuuuu-uuuuu')).toBeNull();
    expect(normaliseCode('0123456789!')).toBeNull();
  });
});
