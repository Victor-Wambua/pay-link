import type { D1Migration } from 'cloudflare:test';
import type { Env as PayLinkEnv } from '../worker/env';

declare global {
  namespace Cloudflare {
    interface Env extends PayLinkEnv {
      TEST_MIGRATIONS: D1Migration[];
      TEST_SEED: string;
    }
  }
}
