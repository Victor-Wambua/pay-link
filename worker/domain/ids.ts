/**
 * Public identifiers and verify codes. Pure functions over WebCrypto (available in Workers and in Node).
 *
 * A link or receipt id is 80 random bits followed by a 20-bit HMAC tag over (kind, random part), written in
 * lowercase Crockford base32: 16 + 4 = 20 characters. The tag is checked before any database read, so ids that were
 * not issued by this deployment are refused cheaply and cannot be forged without SIGNING_SECRET. The random part is what
 * makes a real id unguessable (80 bits); the tag only proves the id was issued here.
 *
 * A verify code is 50 bits of an HMAC over the receipt's fields. It cannot be produced for an invented receipt
 * without SIGNING_SECRET, and it only looks anything up if a receipt with that exact code exists.
 */
import { hmacHex, randomBytes, timingSafeEqual } from '../lib/crypto';

const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';

export function base32(bytes: Uint8Array, chars: number): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5 && out.length < chars) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  if (out.length < chars && bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out.slice(0, chars);
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export type IdKind = 'link' | 'receipt';

const BODY_CHARS = 16;
const TAG_CHARS = 4;
export const SIGNED_ID_LENGTH = BODY_CHARS + TAG_CHARS;

async function tag(secret: string, kind: IdKind, body: string): Promise<string> {
  return base32(hexToBytes(await hmacHex(secret, `id:v1:${kind}:${body}`)), TAG_CHARS);
}

export async function newSignedId(secret: string, kind: IdKind, random: Uint8Array = randomBytes(10)): Promise<string> {
  const body = base32(random, BODY_CHARS);
  return body + (await tag(secret, kind, body));
}

/** True only for an id this deployment issued. Never throws on odd input. */
export async function isSignedId(secret: string, kind: IdKind, id: unknown): Promise<boolean> {
  if (typeof id !== 'string' || id.length !== SIGNED_ID_LENGTH) return false;
  if (!/^[0-9a-hjkmnp-tv-z]+$/.test(id)) return false;
  const body = id.slice(0, BODY_CHARS);
  return timingSafeEqual(id.slice(BODY_CHARS), await tag(secret, kind, body));
}

export interface ReceiptFields {
  id: string;
  paymentId: string;
  linkId: string;
  sellerId: string;
  amount: number;
  mpesaReceipt: string;
  paidAt: number;
}

/** The canonical text a receipt's proof covers. Changing any field changes the proof. */
export function receiptMessage(f: ReceiptFields): string {
  return ['receipt:v1', f.id, f.paymentId, f.linkId, f.sellerId, f.amount, f.mpesaReceipt, f.paidAt].join('|');
}

export async function receiptProof(secret: string, f: ReceiptFields): Promise<string> {
  return hmacHex(secret, receiptMessage(f));
}

const CODE_CHARS = 10;

/** The compact (lowercase, no hyphen) verify code derived from a proof. */
export function codeFromProof(proof: string): string {
  return base32(hexToBytes(proof), CODE_CHARS);
}

/** "k7m29qxd4h" -> "K7M29-QXD4H" for display. */
export function displayCode(code: string): string {
  const up = code.toUpperCase();
  return `${up.slice(0, 5)}-${up.slice(5)}`;
}

/**
 * Reads what a person typed: ignores case, spaces and hyphens and fixes the letters people confuse
 * (O for 0, I and L for 1). Returns null if what is left cannot be a code.
 */
export function normaliseCode(input: string): string | null {
  const s = input
    .toLowerCase()
    .replace(/[\s-]/g, '')
    .replace(/o/g, '0')
    .replace(/[il]/g, '1');
  return s.length === CODE_CHARS && /^[0-9a-hjkmnp-tv-z]+$/.test(s) ? s : null;
}
