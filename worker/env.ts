export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  // vars
  GATEWAY_URL?: string;
  DEMO_MODE?: string;
  IDLE_LOCK_SECONDS?: string;
  // secrets
  GATEWAY_SECRET_KEY?: string;
  SESSION_SECRET?: string;
  PIN_PEPPER?: string;
  DATA_SECRET?: string;
  /** Signs link ids, receipt ids and verify codes. Changing it makes every issued link and receipt unverifiable. */
  SIGNING_SECRET?: string;
  /** Optional. Lets the first owner create the seller on a deployment without demo data. */
  SETUP_TOKEN?: string;
}

/**
 * What the gateway at GATEWAY_URL is, judged from its address only. The deployed mock gateway and local stubs
 * send nothing to Safaricom. The sandbox instance can send a real prompt to a real phone. Anything else is treated
 * as unknown and gets the strongest warning.
 */
export type GatewayKind = 'mock' | 'sandbox' | 'unknown';

export interface Config {
  gatewayUrl: string;
  gatewayKind: GatewayKind;
  /** The gateway is a local stub (localhost or a .test host), which also accepts the stub-only scenarios. */
  localGateway: boolean;
  gatewaySecretKey: string;
  sessionSecret: string;
  pinPepper: string;
  dataSecret: string;
  signingSecret: string;
  setupToken: string | null;
  demoMode: boolean;
  idleLockMs: number;
  /** How long the gateway lets a prompt live, for this kind of gateway. */
  gatewayWindowMs: number;
  /** Names of required settings that are missing (never their values). */
  problems: string[];
}

export function gatewayKind(url: string): GatewayKind {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return 'unknown';
  }
  if (host === 'gateway-sbx.victorwambua004.workers.dev') return 'sandbox';
  if (host === 'mpesa-gateway.victorwambua004.workers.dev') return 'mock';
  if (host === 'localhost' || host === '127.0.0.1' || host.endsWith('.test')) return 'mock';
  return 'unknown';
}

export function isLocalGateway(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === 'localhost' || host === '127.0.0.1' || host.endsWith('.test');
  } catch {
    return false;
  }
}

/** The mock gateway times a prompt out after 90 s; the sandbox gateway after 150 s and settles a little later. */
export const MOCK_WINDOW_MS = 90_000;
export const SANDBOX_WINDOW_MS = 210_000;

export function loadConfig(env: Env): Config {
  const problems: string[] = [];
  // A secret pasted with a trailing newline, or only whitespace, is trimmed and then judged: a blank key must show up as
  // "not configured", not as a confusing refusal from the gateway.
  const need = (name: keyof Env, minLength = 1): string => {
    const v = env[name];
    const t = typeof v === 'string' ? v.trim() : '';
    if (t.length < minLength) {
      problems.push(name);
      return '';
    }
    return t;
  };
  const gatewayKey = need('GATEWAY_SECRET_KEY', 8);
  // The gateway only accepts a key of 8 to 200 characters with no whitespace; a pasted sentence or two lines is not one.
  if (gatewayKey && !/^\S{8,200}$/.test(gatewayKey)) problems.push('GATEWAY_SECRET_KEY');
  const gatewayUrl = need('GATEWAY_URL').replace(/\/+$/, '');
  const kind = gatewayKind(gatewayUrl);
  const idle = Number(env.IDLE_LOCK_SECONDS ?? '180');
  return {
    gatewayUrl,
    gatewayKind: kind,
    localGateway: isLocalGateway(gatewayUrl),
    gatewaySecretKey: gatewayKey,
    sessionSecret: need('SESSION_SECRET', 32),
    pinPepper: need('PIN_PEPPER', 16),
    dataSecret: need('DATA_SECRET', 32),
    signingSecret: need('SIGNING_SECRET', 32),
    setupToken: env.SETUP_TOKEN && env.SETUP_TOKEN.length >= 16 ? env.SETUP_TOKEN : null,
    demoMode: env.DEMO_MODE === 'true',
    idleLockMs: (Number.isInteger(idle) && idle >= 30 && idle <= 3600 ? idle : 180) * 1000,
    gatewayWindowMs: kind === 'sandbox' ? SANDBOX_WINDOW_MS : MOCK_WINDOW_MS,
    problems,
  };
}
