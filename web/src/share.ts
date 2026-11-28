/** Sharing helpers: the WhatsApp link, the system share sheet and the clipboard. Nothing leaves the device until the person acts. */

/** A `wa.me` link with the message already typed. The person picks the chat in WhatsApp. */
export function whatsappUrl(text: string): string {
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export const canShare = (): boolean => typeof navigator.share === 'function';

export async function systemShare(data: { title: string; text: string; url: string }): Promise<void> {
  try {
    await navigator.share(data);
  } catch {
    // The person closed the sheet. Nothing to do.
  }
}
