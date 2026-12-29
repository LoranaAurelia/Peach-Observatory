import { newId } from '../contracts';
import { cleanText, type Observation, type ObservationMap } from '../contracts';
export class ProbeUnavailable extends Error {
  constructor(
    public status: Observation['status'],
    public reason = 'unavailable',
  ) {
    super(reason);
  }
}
export interface ProbeDef {
  id: string;
  source: string;
  sensitivity?: Observation['sensitivity'];
  semantics?: Observation['semantics'];
  run: (signal?: AbortSignal) => unknown | Promise<unknown>;
  timeout?: number;
}
export async function execute(
  def: ProbeDef,
  snapshotId: string,
  signal?: AbortSignal,
): Promise<Observation> {
  const start = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  const base = {
    id: `${snapshotId}:${def.id}`,
    probeId: def.id,
    scope: 'client_local' as const,
    source: def.source,
    observedAt: new Date().toISOString(),
    snapshotId,
    semantics: def.semantics || ('reported' as const),
    sensitivity: def.sensitivity || ('ordinary' as const),
  };
  try {
    if (signal?.aborted) throw new ProbeUnavailable('cancelled');
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ProbeUnavailable('timeout')), def.timeout ?? 2500);
      abort = () => reject(new ProbeUnavailable('cancelled'));
      signal?.addEventListener('abort', abort, { once: true });
    });
    const value = await Promise.race([
      Promise.resolve().then(() => {
        if (signal?.aborted) throw new ProbeUnavailable('cancelled');
        return def.run(signal);
      }),
      timeout,
    ]);
    if (value === undefined || value === null) throw new ProbeUnavailable('unavailable');
    return {
      ...base,
      value: normalize(value),
      status: 'ok',
      durationMs: performance.now() - start,
    };
  } catch (e) {
    return {
      ...base,
      status:
        e instanceof ProbeUnavailable
          ? e.status
          : e instanceof DOMException && e.name === 'NotAllowedError'
            ? 'not_allowed'
            : 'error',
      reasonCode:
        e instanceof DOMException && e.name === 'NotAllowedError'
          ? 'unknown'
          : e instanceof ProbeUnavailable
            ? e.reason
            : e instanceof Error
              ? cleanText(e.name, 60)
              : 'unknown',
      durationMs: performance.now() - start,
    };
  } finally {
    clearTimeout(timer);
    if (abort) signal?.removeEventListener('abort', abort);
  }
}
function normalize(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[depth limit]';
  if (typeof value === 'string') return cleanText(value, 1200);
  if (Array.isArray(value)) return value.slice(0, 64).map((x) => normalize(x, depth + 1));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .slice(0, 64)
        .map(([k, v]) => [cleanText(k, 80), normalize(v, depth + 1)]),
    );
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  return value;
}
export async function runProbes(defs: ProbeDef[], signal?: AbortSignal): Promise<ObservationMap> {
  const id = newId();
  const results = await Promise.all(defs.map((d) => execute(d, id, signal)));
  return Object.fromEntries(results.map((r) => [r.probeId, r]));
}
export function unsupported(): never {
  throw new ProbeUnavailable('unsupported', 'unsupported');
}
export async function digest(value: BufferSource) {
  if (!crypto.subtle) unsupported();
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', value)))
    .map((n) => n.toString(16).padStart(2, '0'))
    .join('');
}
