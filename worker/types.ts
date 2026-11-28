import type { Config, Env } from './env';
import type { GatewayClient } from './gateway/types';

export interface Deps {
  gateway(cfg: Config): GatewayClient;
  now(): number;
}

export interface SellerRow {
  id: string;
  display_name: string;
  max_link_kes: number;
  created_at: number;
}

export interface UserRow {
  id: string;
  seller_id: string;
  name: string;
  role: 'owner' | 'assistant';
  pin_hash: string | null;
  pin_salt: string | null;
  pin_iterations: number | null;
  active: number;
  failed_count: number;
  locked_until: number;
  created_at: number;
}

export interface Auth {
  sessionId: string;
  user: UserRow;
  seller: SellerRow;
}

export type AppEnv = {
  Bindings: Env;
  Variables: { cfg: Config; deps: Deps; auth: Auth; ipHash: string };
};
