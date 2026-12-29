import { newId, type Observation } from '../contracts';
import { publicAddress, isAddressLiteral, type PublicAddress } from '../network/address';
import { validateStunUrls } from '../network/stun';

export interface PublicIceCandidate extends PublicAddress {
  type: 'host' | 'srflx';
  protocol: 'udp' | 'tcp';
}
export interface WebRtcObservationValue {
  publicCandidates: PublicIceCandidate[];
  hiddenCandidates: { private: number; mdns: number };
  gathering: 'complete' | 'timeout';
  stunConfigured: true;
}
type CandidateInput = Partial<Pick<RTCIceCandidate, 'address' | 'type' | 'protocol' | 'candidate'>>;
type CandidateReading =
  | { kind: 'public'; candidate: PublicIceCandidate }
  | { kind: 'private' | 'mdns' }
  | undefined;

/** Inspect only the candidate's own address, never SDP's related/local address,
 * ports, foundation or username fragments. Legacy strings stay transient.
 */
export function readIceCandidate(candidate: CandidateInput): CandidateReading {
  const line =
    typeof candidate.candidate === 'string' && candidate.candidate.length <= 2048
      ? candidate.candidate.replace(/^a=/, '').trim().split(/\s+/)
      : [];
  const legacy = line.length >= 8 && /^candidate:/.test(line[0]) && line[6] === 'typ';
  const address = candidate.address ?? (legacy ? line[4] : undefined);
  const type = candidate.type ?? (legacy ? line[7] : undefined);
  const protocol = String(candidate.protocol ?? (legacy ? line[2] : '')).toLowerCase();
  if (
    (type !== 'host' && type !== 'srflx') ||
    (protocol !== 'udp' && protocol !== 'tcp') ||
    typeof address !== 'string' ||
    address.length > 253
  )
    return undefined;
  if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.local\.?$/i.test(address)) return { kind: 'mdns' };
  const parsed = publicAddress(address);
  if (parsed) return { kind: 'public', candidate: { ...parsed, type, protocol } };
  // Invalid or unrecognized names are not labelled as private addresses.
  if (isAddressLiteral(address)) return { kind: 'private' };
  return undefined;
}

/** Call only after explicit network consent disclosing every configured STUN
 * endpoint. An empty configuration is disabled and performs no browser work.
 * No remote peer, media capture, SDP persistence or connectivity checks occur.
 */
export async function webRtcProbe(
  stunUrls: string[],
  signal: AbortSignal,
  timeoutMs = 4500,
): Promise<Observation> {
  const start = performance.now();
  const base = {
    id: newId(),
    probeId: 'webrtc',
    scope: 'network_observation' as const,
    source: 'RTCPeerConnection ICE gathering (configured STUN)',
    observedAt: new Date().toISOString(),
    snapshotId: newId(),
    semantics: 'reported' as const,
    sensitivity: 'sensitive' as const,
  };
  const result = (
    status: Observation['status'],
    reasonCode?: string,
    value?: WebRtcObservationValue,
  ): Observation => ({
    ...base,
    status,
    durationMs: Math.max(0, performance.now() - start),
    ...(reasonCode ? { reasonCode } : {}),
    ...(value ? { value } : {}),
  });
  if (signal.aborted) return result('cancelled', 'cancelled');
  const configured = validateStunUrls(stunUrls);
  if (!configured) return result('error', 'invalid_stun_configuration');
  if (!configured.length) return result('skipped', 'stun_not_configured');
  if (typeof RTCPeerConnection === 'undefined') return result('unsupported', 'webrtc_unsupported');
  const deadline = Number.isFinite(timeoutMs) ? Math.max(1, Math.min(10000, timeoutMs)) : 4500;

  return new Promise<Observation>((resolve) => {
    let peer: RTCPeerConnection | undefined;
    let channel: RTCDataChannel | undefined;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const candidates: PublicIceCandidate[] = [];
    const seen = new Set<string>();
    const hidden = { private: 0, mdns: 0 };
    const finish = (
      status: Observation['status'],
      reasonCode?: string,
      gathering?: WebRtcObservationValue['gathering'],
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      if (peer) {
        peer.onicecandidate = null;
        peer.onicegatheringstatechange = null;
        try {
          channel?.close();
        } catch {
          /* Closing the peer below remains mandatory. */
        }
        try {
          peer.close();
        } catch {
          /* No remaining callbacks retain the connection. */
        }
      }
      resolve(
        result(
          status,
          reasonCode,
          gathering
            ? {
                publicCandidates: candidates,
                hiddenCandidates: hidden,
                gathering,
                stunConfigured: true,
              }
            : undefined,
        ),
      );
    };
    const abort = () => finish('cancelled', 'cancelled');
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) {
      abort();
      return;
    }
    timer = setTimeout(
      () =>
        finish(
          candidates.length ? 'partial' : 'timeout',
          'ice_gathering_timeout',
          candidates.length ? 'timeout' : undefined,
        ),
      deadline,
    );
    try {
      peer = new RTCPeerConnection({
        iceServers: configured.map((urls) => ({ urls })),
        iceCandidatePoolSize: 0,
      });
      peer.onicecandidate = (event) => {
        if (settled) return;
        if (event.candidate === null) {
          finish('ok', undefined, 'complete');
          return;
        }
        const reading = readIceCandidate(event.candidate);
        if (!reading) return;
        if (reading.kind === 'public') {
          const key = `${reading.candidate.address}/${reading.candidate.type}/${reading.candidate.protocol}`;
          if (!seen.has(key) && candidates.length < 16) {
            seen.add(key);
            candidates.push(reading.candidate);
          }
        } else hidden[reading.kind] = Math.min(hidden[reading.kind] + 1, 64);
      };
      peer.onicegatheringstatechange = () => {
        if (peer?.iceGatheringState === 'complete') finish('ok', undefined, 'complete');
      };
      channel = peer.createDataChannel('network-observation');
      const connection = peer;
      // The offer remains inside the browser and is never logged or returned.
      void connection
        .createOffer()
        .then((offer) => {
          if (!settled && !signal.aborted) return connection.setLocalDescription(offer);
        })
        .then(() => {
          if (!settled && connection.iceGatheringState === 'complete')
            finish('ok', undefined, 'complete');
        })
        .catch(() => finish('error', 'webrtc_gathering_failed'));
    } catch {
      finish('error', 'webrtc_setup_failed');
    }
  });
}
