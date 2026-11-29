/** When the nightly demo reset is due. Pure: the caller passes the clock. */
import { nairobiDate } from '../../shared/time';

/**
 * The demo is put back to its seed once per Nairobi calendar day, by the first cron run after Nairobi midnight. A
 * deployment with no recorded day has never been looked at by the cron job: it records today and does not reset, so
 * deploying (or a database restored from a backup) never wipes data by surprise. The owner's button resets at once.
 */
export function nightlyResetDue(lastResetDay: string | null, now: number): boolean {
  return lastResetDay !== null && lastResetDay !== nairobiDate(now);
}
