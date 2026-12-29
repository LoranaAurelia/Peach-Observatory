import { english } from '../config/locale';
import type { Observation } from '../contracts';
import { locationPlaceProvider, parseGeolocationPlace } from '../network/geolocation-place';

/** A separate, explicit opt-in after the standard platform permission. This
 * free provider must only receive the current device's freshly obtained fix. */
export async function locatePlace(
  observation: Observation,
  consent: boolean,
  signal: AbortSignal,
): Promise<Observation> {
  if (
    observation.probeId !== 'geolocation' ||
    !['ok', 'partial'].includes(observation.status) ||
    observation.reasonCode === 'omitted_on_restore' ||
    !observation.value ||
    typeof observation.value !== 'object'
  )
    return observation;
  const value = observation.value as Record<string, unknown>;
  let queryStarted = false;
  const withPlace = (place: Record<string, unknown>): Observation => ({
    ...observation,
    value: { ...value, place: { ...place, queryStarted } },
  });
  if (!consent) return withPlace({ status: 'skipped' });
  if (signal.aborted) return withPlace({ status: 'cancelled' });
  const { latitude, longitude, timestamp } = value;
  const now = Date.now();
  if (
    typeof latitude !== 'number' ||
    !Number.isFinite(latitude) ||
    Math.abs(latitude) > 90 ||
    typeof longitude !== 'number' ||
    !Number.isFinite(longitude) ||
    Math.abs(longitude) > 180 ||
    typeof timestamp !== 'number' ||
    !Number.isFinite(timestamp) ||
    Math.abs(now - timestamp) > 60_000 ||
    !Number.isFinite(Date.parse(observation.observedAt)) ||
    Math.abs(now - Date.parse(observation.observedAt)) > 60_000
  )
    return withPlace({ status: 'unavailable' });
  const controller = new AbortController();
  let timedOut = false;
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => {
    if (controller.signal.aborted) return;
    timedOut = true;
    controller.abort();
  }, 8000);
  try {
    const url = new URL(locationPlaceProvider.endpoint);
    url.searchParams.set('latitude', String(latitude));
    url.searchParams.set('longitude', String(longitude));
    url.searchParams.set('localityLanguage', english ? 'en' : 'zh');
    queryStarted = true;
    const response = await fetch(url, {
      signal: controller.signal,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      redirect: 'error',
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      await response.body?.cancel();
      return withPlace({
        status: controller.signal.aborted ? (timedOut ? 'timeout' : 'cancelled') : 'error',
      });
    }
    // A bounded response keeps an unexpected upstream document out of memory.
    if (!response.body) return withPlace({ status: 'error' });
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { value: bytes, done } = await reader.read();
        if (done) break;
        size += bytes.length;
        if (size > 65536) {
          await reader.cancel();
          return withPlace({ status: 'error' });
        }
        chunks.push(bytes);
      }
    } finally {
      reader.releaseLock();
    }
    if (controller.signal.aborted) return withPlace({ status: timedOut ? 'timeout' : 'cancelled' });
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    const place = parseGeolocationPlace(JSON.parse(new TextDecoder().decode(bytes)), {
      latitude,
      longitude,
    });
    return withPlace(place ?? { status: 'unavailable' });
  } catch {
    return withPlace({ status: timedOut ? 'timeout' : signal.aborted ? 'cancelled' : 'error' });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}
