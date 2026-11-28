/** The app's only network module. Same-origin calls to the Pay Link Worker; the browser never calls the gateway. */

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public field?: string,
    public retryAfter?: number,
  ) {
    super(message);
  }
}

type Handler = () => void;
const handlers: { unauthenticated: Handler; locked: Handler } = { unauthenticated: () => {}, locked: () => {} };

export function onAuthProblem(h: { unauthenticated: Handler; locked: Handler }): void {
  handlers.unauthenticated = h.unauthenticated;
  handlers.locked = h.locked;
}

function csrf(): string {
  const m = /(?:^|;\s*)pl_csrf=([^;]+)/.exec(document.cookie);
  return m ? decodeURIComponent(m[1]!) : '';
}

export async function api<T>(
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body?: unknown,
  opts: { background?: boolean; quietAuth?: boolean } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET') headers['X-CSRF-Token'] = csrf();
  if (opts.background) headers['X-Background'] = '1';
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers,
      credentials: 'same-origin',
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'offline', 'No connection.');
  }
  let json: { data?: T; error?: { code: string; message: string; field?: string } } = {};
  try {
    json = await res.json();
  } catch {
    if (!res.ok) throw new ApiError(res.status, 'bad_response', 'Unexpected answer from the server.');
  }
  if (!res.ok) {
    const e = json.error ?? { code: 'error', message: 'Something went wrong.' };
    const ra = Number(res.headers.get('Retry-After'));
    if (!opts.quietAuth) {
      if (res.status === 401 && e.code === 'unauthenticated') handlers.unauthenticated();
      if (res.status === 423) handlers.locked();
    }
    throw new ApiError(res.status, e.code, e.message, e.field, Number.isFinite(ra) && ra > 0 ? ra : undefined);
  }
  return json.data as T;
}

export function newKey(): string {
  return crypto.randomUUID();
}

// Shapes the Worker returns (worker/services/views.ts and the services that build them).

export interface AppInfo {
  demo: boolean;
  gateway_kind: 'mock' | 'sandbox' | 'unknown';
  idle_lock_seconds: number;
  scenarios: string[];
  needs_setup?: boolean;
  setup_available?: boolean;
}

export interface User {
  id: string;
  name: string;
  role: 'owner' | 'assistant';
}

export interface Seller {
  id: string;
  display_name: string;
  max_link_kes: number;
}

export interface Boot {
  app: AppInfo;
  seller: { display_name: string } | null;
  login_users: (User & { demo_pin?: string })[];
  session: { locked: boolean; user: User; seller: Seller | null } | null;
}

export type LinkState = 'ok' | 'claimed' | 'paid' | 'expired' | 'disabled' | 'held' | 'limit_reached';

export interface SellerLink {
  id: string;
  description: string;
  internal_ref: string | null;
  amount_mode: 'fixed' | 'open';
  unit_amount: number | null;
  quantity: number;
  total: number | null;
  min_amount: number | null;
  max_amount: number | null;
  use_mode: 'single' | 'multi';
  max_uses: number | null;
  expires_at: string | null;
  status: 'active' | 'disabled' | 'held';
  state: LinkState;
  settled: boolean;
  paid_count: number;
  collected_kes: number | null;
  open_count: number | null;
  attempt_count: number | null;
  created_at: string;
}

export interface PublicLink {
  id: string;
  seller_name: string;
  seller_verified: boolean;
  description: string;
  amount_mode: 'fixed' | 'open';
  unit_amount: number | null;
  quantity: number;
  total: number | null;
  min_amount: number | null;
  max_amount: number | null;
  use_mode: 'single' | 'multi';
  expires_at: string | null;
  availability: LinkState;
  retry_after: number | null;
  sandbox: boolean;
  charge_note: string | null;
  app: AppInfo;
  server_now: string;
}

export type BuyerStage =
  | 'requesting'
  | 'no_answer'
  | 'pending'
  | 'confirming'
  | 'paid'
  | 'failed'
  | 'cancelled'
  | 'timed_out'
  | 'needs_review'
  | 'paid_twice'
  | 'seller_confirmed';

export interface PublicPayment {
  id: string;
  link_id: string;
  stage: BuyerStage;
  seller_name: string;
  description: string;
  amount: number;
  list_amount: number;
  stand_in: boolean;
  phone_masked: string | null;
  reference: string;
  result_desc: string | null;
  reason: string | null;
  receipt_id: string | null;
  mpesa_receipt: string | null;
  can_retry: boolean;
  expires_at: string | null;
  delivery: { unclear_answers: number; give_up_at: string } | null;
  created_at: string;
  server_now: string;
}

export interface ReceiptView {
  id: string;
  code: string;
  seller_name: string;
  description: string;
  amount: number;
  mpesa_receipt: string;
  paid_at: string;
  phone_masked: string | null;
  link_id: string;
}

export interface VerifyResult {
  genuine: true;
  code: string;
  seller_name: string;
  description: string;
  amount: number;
  mpesa_receipt: string;
  paid_at: string;
}

export type SellerStatus =
  'requesting' | 'pending' | 'succeeded' | 'failed' | 'cancelled' | 'timed_out' | 'needs_review';

export interface SellerPayment {
  id: string;
  link_id: string;
  link_description: string;
  internal_ref: string | null;
  reference: string;
  amount: number;
  list_amount: number;
  phone_masked: string | null;
  status: SellerStatus;
  confirming: boolean;
  counted: boolean;
  flags: string[];
  reason: string | null;
  result_desc: string | null;
  mpesa_receipt: string | null;
  receipt_code: string | null;
  resolution: 'received' | 'not_received' | 'acknowledged' | null;
  resolution_note: string | null;
  resolved_at: string | null;
  opted_in: boolean;
  attention: string[];
  created_at: string;
  settled_at: string | null;
  day: string;
}

export interface Outcomes {
  paid: number;
  cancelled: number;
  failed: number;
  timed_out: number;
  needs_review: number;
  waiting: number;
}

export interface Dashboard {
  day: string;
  is_today: boolean;
  generated_at: string;
  collected_kes: number;
  paid_count: number;
  average_kes: number | null;
  yesterday_kes: number;
  attempts: number;
  success: { paid: number; settled: number; percent: number | null };
  outcomes: Outcomes;
  hand_recorded: { count: number; amount_kes: number };
  attention: SellerPayment[];
  recent: SellerPayment[];
  repeat_buyers: { phone_masked: string; count: number; total_kes: number }[];
  links: { active: number; paid: number; expired: number; off: number };
  close:
    | { closed: false }
    | {
        closed: true;
        closed_at: string;
        closed_by_name: string;
        summary: {
          collected_kes: number;
          paid_count: number;
          requested_count: number;
          success_percent: number | null;
          attention_count: number;
        };
        after_close: { collected_kes: number; paid_count: number };
      };
}
