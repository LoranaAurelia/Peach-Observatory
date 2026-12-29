import { SafeFact, type AiInput, type ObservationMap } from '../contracts';
import { networkSignals } from './network-analysis';
import { hasUsableValue } from './observations';

/** Normalize source-attributed public network information for the model. Raw
 * addresses, provider endpoint regions, cities and coordinates are excluded. */
export function aiNetworkFacts(o: ObservationMap): AiInput['facts'] {
  const signals = networkSignals(o),
    facts: AiInput['facts'] = [];
  const put = (id: string, value: unknown) => {
    const parsed = SafeFact.safeParse({ id, value });
    if (parsed.success) facts.push(parsed.data);
  };
  if (o.network?.probeId === 'network' && o.network.reasonCode !== 'omitted_on_restore') {
    const raw =
      hasUsableValue(o.network, 'network') && o.network.value && typeof o.network.value === 'object'
        ? (o.network.value as Record<string, unknown>)
        : {};
    const geo = signals.geoConflict
      ? { ...signals.localGeo, source: 'local MMDB' as const }
      : signals.geo;
    put('networkSummary', {
      status: o.network.status,
      ...(raw.family === 4 || raw.family === 6 ? { family: raw.family } : {}),
      geoAvailable: !!(geo.country || geo.timezone),
      ...(geo.country ? { country: geo.country } : {}),
      ...(geo.timezone ? { timezone: geo.timezone } : {}),
      ...(geo.source ? { geoSource: geo.source } : {}),
      ...(signals.geoConflict ? { geoConflict: true } : {}),
    });
  }
  if (signals.providerAttempt) {
    const provider = signals.ipquery;
    let value: Record<string, unknown> = {
      source: 'IPQuery',
      status: provider ? 'ok' : signals.providerRejected ? 'error' : signals.providerAttempt,
    };
    if (provider) {
      // Keep valid siblings even when an optional provider label is unsafe.
      for (const key of [
        'asn',
        'isp',
        'organization',
        'country',
        'timezone',
        'riskScore',
      ] as const) {
        if (provider[key] === undefined) continue;
        const next = { ...value, [key]: provider[key] };
        if (SafeFact.safeParse({ id: 'providerNetwork', value: next }).success) value = next;
      }
      const flags = Object.fromEntries(
        (
          [
            ['mobile', 'isMobile'],
            ['datacenter', 'isDatacenter'],
            ['vpn', 'isVpn'],
            ['proxy', 'isProxy'],
            ['tor', 'isTor'],
          ] as const
        ).flatMap(([key, source]) =>
          typeof provider[source] === 'boolean' ? [[key, provider[source]]] : [],
        ),
      );
      if (Object.keys(flags).length) value.flags = flags;
    }
    put('providerNetwork', value);
  }
  if (
    o.networkRoutes?.probeId === 'networkRoutes' &&
    o.networkRoutes.reasonCode !== 'omitted_on_restore'
  )
    put('networkRoutes', signals.routes);
  return facts;
}
