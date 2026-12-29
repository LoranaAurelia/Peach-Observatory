import { uiLocale } from '../config/locale';
// Localize a reported setting for dialogue. Use its sampling date, never the
// viewer's current clock, and keep original IANA tags in the evidence itself.
export function timezoneLabel(zone: string, observedAt: string): string {
  const at = new Date(observedAt);
  if (!Number.isFinite(at.getTime())) return zone;
  try {
    return (
      new Intl.DateTimeFormat(uiLocale, { timeZone: zone, timeZoneName: 'long' })
        .formatToParts(at)
        .find((part) => part.type === 'timeZoneName')?.value || zone
    );
  } catch {
    return zone;
  }
}
