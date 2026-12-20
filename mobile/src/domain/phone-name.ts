/** Longest name a phone can have in partner sync (#135); the sealed label stays well under the relay's 1 KB. */
export const MAX_PHONE_NAME = 40;

/**
 * The name this phone shows to the other phones in the family (#135): the name set in
 * Partner sync, or else the phone's own device name. Since iOS 16 that is just "iPhone".
 */
export function phoneNameFor(
  setName: string,
  deviceName: string | null,
  model: string | null,
): string {
  const own = cleanPhoneName(setName);
  return own || deviceName?.trim() || model?.trim() || 'Phone';
}

/** A typed name: one line, no outer spaces, at most MAX_PHONE_NAME characters. */
export function cleanPhoneName(name: string): string {
  return Array.from(name.replace(/\s+/g, ' ').trim()).slice(0, MAX_PHONE_NAME).join('').trim();
}
