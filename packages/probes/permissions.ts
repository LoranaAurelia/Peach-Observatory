import { newId } from '../contracts';
import type { Observation, PermissionKind } from '../contracts';
import { execute, ProbeUnavailable } from './runner';
export function permissionProbe(kind: PermissionKind, signal: AbortSignal): Promise<Observation> {
  const snapshot = newId();
  const run = async () => {
    if (!isSecureContext) throw new ProbeUnavailable('not_allowed', 'insecure_context');
    if (kind === 'geolocation')
      return new Promise((resolve, reject) => {
        if (!navigator.geolocation) return reject(new ProbeUnavailable('unsupported'));
        navigator.geolocation.getCurrentPosition(
          (p) => {
            if (signal.aborted) return reject(new ProbeUnavailable('cancelled'));
            resolve({
              latitude: p.coords.latitude,
              longitude: p.coords.longitude,
              accuracy: p.coords.accuracy,
              altitude: p.coords.altitude,
              timestamp: p.timestamp,
            });
          },
          (e) =>
            reject(
              new ProbeUnavailable(
                e.code === 1 ? 'not_allowed' : e.code === 3 ? 'timeout' : 'unavailable',
                e.code === 1
                  ? 'unknown'
                  : e.code === 3
                    ? 'geolocation_timeout'
                    : 'position_unavailable',
              ),
            ),
          { enableHighAccuracy: true, timeout: 18000, maximumAge: 0 },
        );
      });
    if (!navigator.mediaDevices?.getUserMedia) throw new ProbeUnavailable('unsupported');
    const stream = await navigator.mediaDevices.getUserMedia(
      kind === 'camera' ? { video: true, audio: false } : { audio: true, video: false },
    );
    try {
      if (signal.aborted) throw new ProbeUnavailable('cancelled');
      return {
        tracks: stream.getTracks().map((t) => {
          const s = t.getSettings();
          return {
            kind: t.kind,
            label: t.label,
            settings: {
              width: s.width,
              height: s.height,
              frameRate: s.frameRate,
              facingMode: s.facingMode,
              sampleRate: s.sampleRate,
              channelCount: s.channelCount,
              echoCancellation: s.echoCancellation,
              noiseSuppression: s.noiseSuppression,
            },
          };
        }),
        tracksStopped: true,
      };
    } finally {
      stream.getTracks().forEach((t) => t.stop());
    }
  };
  // Stop the underlying late media stream even when the UI timeout wins.
  const controller = new AbortController();
  const forward = () => controller.abort();
  signal.addEventListener('abort', forward, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => {
    // The first interruption owns the outcome. A later visitor cancellation
    // must not relabel a deadline that has already stopped the device request.
    if (controller.signal.aborted) return;
    timedOut = true;
    controller.abort();
  }, 22000);
  const original = signal;
  signal = controller.signal;
  if (original.aborted) controller.abort();
  return execute(
    {
      id: kind,
      source:
        kind === 'geolocation'
          ? 'Geolocation.getCurrentPosition'
          : 'MediaDevices.getUserMedia / MediaStreamTrack.getSettings',
      sensitivity: 'sensitive',
      run,
      timeout: 22000,
    },
    snapshot,
    signal,
  )
    .then(
      (r): Observation => ({
        ...r,
        // The deadline also aborts late device work so a delayed stream is stopped.
        // That internal cancellation is a timeout, not a visitor cancellation.
        ...(timedOut && r.status === 'cancelled'
          ? ({ status: 'timeout', reasonCode: 'permission_timeout' } as const)
          : {}),
        scope: `permission.${kind}`,
      }),
    )
    .finally(() => {
      clearTimeout(timer);
      original.removeEventListener('abort', forward);
    });
}
