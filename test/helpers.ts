import { env } from 'cloudflare:workers';
import { buildApp } from '../worker/app';
import type { Env } from '../worker/env';
import { hashPin } from '../worker/lib/pin';
import { createStubGateway, type StubOptions } from '../stub/gateway';
import { httpGateway } from '../worker/gateway/http';
import type { GatewayClient, GatewayResponse } from '../worker/gateway/types';

/** 2026-11-28 12:00 in Nairobi (09:00 UTC). */
export const NOON = Date.parse('2026-11-28T09:00:00Z');
export const TODAY = '2026-11-28';

let seq = 0;
let ipSeq = 0;
/** A fresh documentation-range address, so one test's rate-limit counters never affect another's. */
export function nextIp(): string {
  ipSeq++;
  return `100.64.${Math.floor(ipSeq / 250)}.${(ipSeq % 250) + 1}`;
}

export interface TestSeller {
  sellerId: string;
  owner: { id: string; pin: string };
  assistant: { id: string; pin: string };
}

/** A fresh seller with an owner and an assistant, so tests never share links, payments or counters. */
export async function createSeller(opts: { max?: number; name?: string } = {}): Promise<TestSeller> {
  seq++;
  const tag = `${Date.now().toString(36)}${seq}${Math.random().toString(36).slice(2, 6)}`;
  const sellerId = `seller_t${tag}`;
  const db = env.DB;
  const pepper = env.PIN_PEPPER!;
  const users = [
    { id: `usr_o${tag}`, name: 'Owner', role: 'owner', pin: '482913' },
    { id: `usr_a${tag}`, name: 'Helper', role: 'assistant', pin: '739204' },
  ];
  const stmts = [
    db
      .prepare('INSERT INTO sellers (id, display_name, max_link_kes, created_at) VALUES (?, ?, ?, ?)')
      .bind(sellerId, opts.name ?? `Test Seller ${tag}`.slice(0, 40), opts.max ?? 50000, NOON),
  ];
  for (const u of users) {
    const h = await hashPin(pepper, u.pin, 1000); // fewer iterations keep the suite fast; verify reads the stored count
    stmts.push(
      db
        .prepare(
          'INSERT INTO users (id, seller_id, name, role, pin_hash, pin_salt, pin_iterations, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .bind(u.id, sellerId, u.name, u.role, h.hash, h.salt, h.iterations, NOON),
    );
  }
  await db.batch(stmts);
  return {
    sellerId,
    owner: { id: users[0]!.id, pin: users[0]!.pin },
    assistant: { id: users[1]!.id, pin: users[1]!.pin },
  };
}

/** What the real HTTP gateway client sees when the gateway cannot be reached or answers badly. */
export type Fault =
  | 'none'
  | 'network' // fetch throws
  | 'timeout' // no answer until the client's own timeout aborts the request
  | 'html404' // a Cloudflare error page (for example error 1042) with HTTP 404
  | 'html502' // an HTML error page with HTTP 502
  | 'http503' // a JSON 5xx
  | 'lost_after_create'; // the create reaches the gateway and a payment is made, but the answer is an HTML 502

const CLOUDFLARE_1042 =
  '<!DOCTYPE html><html><head><title>Error 1042</title></head><body><h1>Error 1042</h1><p>Worker tried to fetch from another Worker on the same zone.</p></body></html>';

/**
 * The real `httpGateway` client over a fake `fetch` that reaches the in-memory stub, except while a fault is set.
 * It records the Idempotency-Key of every create so a test can check that every re-send used the same one.
 */
export function faultyGateway(stub: ReturnType<typeof createStubGateway>, timeoutMs = 20) {
  const state = { fault: 'none' as Fault, calls: 0, createCalls: 0, createKeys: [] as string[] };
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
  const toResponse = (r: GatewayResponse): Response => {
    if (r.kind === 'payment') return json(r.httpStatus, { data: r.payment });
    if (r.kind === 'rejected') return json(r.httpStatus, { error: { code: r.code, message: r.message } });
    if (r.kind === 'rate_limited')
      return json(
        429,
        { error: { code: 'rate_limited', message: r.message } },
        { 'Retry-After': String(r.retryAfterSeconds) },
      );
    return json(503, { error: { code: 'unavailable', message: 'stub unavailable' } });
  };
  const fetchFn = async (url: string, init: RequestInit = {}): Promise<Response> => {
    state.calls++;
    const { pathname } = new URL(url);
    const isCreate = init.method === 'POST' && pathname === '/v1/payments';
    if (isCreate) {
      state.createCalls++;
      state.createKeys.push((init.headers as Record<string, string>)['Idempotency-Key'] ?? '');
    }
    switch (state.fault) {
      case 'network':
        throw new TypeError('fetch failed');
      case 'timeout':
        return new Promise<Response>((_, reject) => {
          const signal = init.signal as AbortSignal;
          if (signal.aborted) reject(signal.reason);
          signal.addEventListener('abort', () => reject(signal.reason));
        });
      case 'html404':
        return new Response(CLOUDFLARE_1042, { status: 404, headers: { 'Content-Type': 'text/html' } });
      case 'html502':
        return new Response('<html><body>Bad gateway</body></html>', { status: 502 });
      case 'http503':
        return json(503, { error: { code: 'unavailable', message: 'try later' } });
      default:
    }
    let res: GatewayResponse;
    const one = /^\/v1\/payments\/([^/]+)(\/refresh)?$/.exec(pathname);
    if (isCreate) {
      res = await stub.client.createPayment(
        JSON.parse(init.body as string),
        (init.headers as Record<string, string>)['Idempotency-Key']!,
      );
      if (state.fault === 'lost_after_create') return new Response('<html>502</html>', { status: 502 });
    } else if (one && init.method === 'POST') {
      res = await stub.client.refreshPayment(decodeURIComponent(one[1]!));
    } else if (one) {
      res = await stub.client.getPayment(decodeURIComponent(one[1]!));
    } else {
      return json(404, { error: { code: 'not_found', message: 'No such route.' } });
    }
    return toResponse(res);
  };
  return {
    state,
    client: httpGateway('http://gateway.test', 'sk_test_fake', fetchFn, timeoutMs),
    set fault(f: Fault) {
      state.fault = f;
    },
  };
}

export interface Harness {
  net: ReturnType<typeof faultyGateway>;
  clock: { now: number };
  advance(ms: number): void;
  stub: ReturnType<typeof createStubGateway>;
  app: ReturnType<typeof buildApp>;
  env: Env;
  deps: { gateway: () => GatewayClient; now: () => number };
  client(ip?: string): Client;
}

export function harness(
  opts: {
    env?: Partial<Env>;
    stub?: StubOptions;
    gateway?: GatewayClient;
    /** Route the stub through the real HTTP client so `h.net.fault = ...` can break the connection. */
    faults?: boolean;
    start?: number;
  } = {},
): Harness {
  const clock = { now: opts.start ?? NOON };
  const stub = createStubGateway({ now: () => clock.now, ...opts.stub });
  const net = faultyGateway(stub);
  const gw = opts.gateway ?? (opts.faults ? net.client : stub.client);
  const deps = { gateway: () => gw, now: () => clock.now };
  const app = buildApp(deps);
  const e = { ...env, ...opts.env } as Env;
  const h: Harness = {
    net,
    clock,
    advance: (ms) => {
      clock.now += ms;
    },
    stub,
    app,
    env: e,
    deps,
    client: (ip = nextIp()) => new Client(h, ip),
  };
  return h;
}

export class Client {
  cookies = new Map<string, string>();
  csrf = '';
  constructor(
    private h: Harness,
    private ip: string,
  ) {}

  async raw(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
    const hdrs: Record<string, string> = { 'CF-Connecting-IP': this.ip, ...headers };
    if (this.cookies.size) hdrs.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    if (body !== undefined) hdrs['Content-Type'] = 'application/json';
    if (method !== 'GET' && this.csrf && !('X-CSRF-Token' in headers)) hdrs['X-CSRF-Token'] = this.csrf;
    const res = await this.h.app.request(
      `https://paylink.test${path}`,
      {
        method,
        headers: hdrs,
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      },
      this.h.env,
    );
    for (const sc of res.headers.getSetCookie()) {
      const [pair] = sc.split(';');
      const i = pair!.indexOf('=');
      const k = pair!.slice(0, i);
      const v = pair!.slice(i + 1);
      if (v === '' || /Max-Age=0/i.test(sc)) this.cookies.delete(k);
      else this.cookies.set(k, v);
    }
    return res;
  }

  async json<T = any>(
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<{ status: number; body: T; res: Response }> {
    const res = await this.raw(method, path, body, headers);
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null, res };
  }

  get = (path: string, headers?: Record<string, string>) => this.json('GET', path, undefined, headers);
  post = (path: string, body: unknown = {}, headers?: Record<string, string>) => this.json('POST', path, body, headers);

  async login(userId: string, pin: string) {
    const r = await this.post('/api/auth/login', { user_id: userId, pin });
    if (r.status === 200) this.csrf = r.body.data.csrf;
    return r;
  }
}

export function key(n: number | string = Math.random().toString(36).slice(2)): string {
  return `key-${String(n).padStart(4, '0')}-${crypto.randomUUID()}`;
}

/** A signed-in client for a user of a test seller. */
export async function signedIn(h: Harness, who: { id: string; pin: string }, ip?: string): Promise<Client> {
  const c = h.client(ip);
  const r = await c.login(who.id, who.pin);
  if (r.status !== 200) throw new Error(`login failed: ${r.status} ${JSON.stringify(r.body)}`);
  return c;
}

export const FIXED = {
  description: 'Black leather sandals',
  amount_mode: 'fixed',
  unit_amount: 1500,
  use_mode: 'single',
};
export const OPEN = {
  description: 'Pay what you like',
  amount_mode: 'open',
  min_amount: 100,
  max_amount: 5000,
  use_mode: 'multi',
};

/** Creates a link through the seller API and returns its view. */
export async function makeLink(seller: Client, over: Record<string, unknown> = {}) {
  const r = await seller.post('/api/links', { client_key: key(), ...FIXED, ...over });
  if (r.status !== 201) throw new Error(`createLink: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as { id: string; [k: string]: any };
}

let phoneSeq = 100000;
/** A synthetic number that no test has used before (07 + 8 digits). */
export function newPhone(): string {
  phoneSeq++;
  return `07${String(phoneSeq).padStart(8, '0')}`;
}

/** A buyer starts a payment. Returns the raw response so tests can look at refusals too. */
export function pay(buyer: Client, linkId: string, over: Record<string, unknown> = {}) {
  return buyer.post(`/api/pub/links/${linkId}/pay`, {
    checkout_key: key(),
    phone: newPhone(),
    scenario: 'success',
    ...over,
  });
}

/** Gateway timings in the stub: callback 3 s, verified 2 s later. */
export const SETTLE_MS = 6000;

export async function poll(buyer: Client, paymentId: string) {
  const r = await buyer.get(`/api/pub/payments/${paymentId}`);
  return r.body.data as { stage: string; receipt_id: string | null; [k: string]: any };
}
