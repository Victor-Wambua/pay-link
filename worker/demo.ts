/**
 * Synthetic demo PINs for the seeded demo users (seed/demo.sql). Used, and shown on the sign-in screen, only when
 * DEMO_MODE is "true". They are public on purpose: the demo seller has no real money behind it.
 */
export const DEMO_PINS: Readonly<Record<string, string>> = {
  usr_owner: '246810',
  usr_assistant: '135792',
};
