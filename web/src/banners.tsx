import type { AppInfo } from './api';
import { t } from './strings';

export function Banners(props: { app: AppInfo | null | undefined; online: boolean }) {
  const kind = props.app?.gateway_kind;
  const mock = kind === 'mock' && props.app?.demo;
  if (!mock && kind !== 'sandbox' && kind !== 'unknown' && props.online) return null;
  return (
    <aside class="banners" aria-label={t.banner.region}>
      {mock && <p class="banner">{t.banner.mock}</p>}
      {kind === 'sandbox' && (
        <p class="banner banner-strong" role="note">
          {t.banner.sandbox}
        </p>
      )}
      {kind === 'unknown' && (
        <p class="banner banner-strong" role="alert">
          {t.banner.unknown}
        </p>
      )}
      {!props.online && (
        <p class="banner banner-offline" role="status">
          {t.banner.offline}
        </p>
      )}
    </aside>
  );
}
