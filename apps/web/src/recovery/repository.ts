import { newId } from '../../../../packages/contracts';
import { z } from 'zod';
import {
  ObservationSchema,
  AI_STAGES,
  NarrationSchema,
  GUESS_TOPICS,
  type Session,
} from '../../../../packages/contracts';
import { checkpointSession } from '../../../../packages/story/privacy';
import { ClaimConfidenceSchema } from '../../../../packages/rules/confidence';
export const MAX_HISTORY_BLOCKS = 160;
export const MAX_BLOCK_PARAGRAPHS = 32;
export const MAX_REPORT_FINDINGS = 64;
const FindingSchema = z.object({
  id: z.string().max(60),
  assessment: z.enum(['consistent', 'unusual', 'mismatch', 'inconclusive']),
  strength: z.enum(['weak', 'moderate', 'strong']),
  evidenceIds: z.array(z.string()).max(32),
  ruleVersion: z.string(),
  claimKey: z.string().max(60),
  confidence: ClaimConfidenceSchema.optional(),
});
const SessionShape = z.object({
  id: z.string().uuid(),
  epoch: z.number(),
  createdAt: z.number(),
  expiresAt: z.number(),
  stage: z.enum(['entry', 'local', 'network_gate', 'network', 'permissions', 'summary', 'review']),
  localIndex: z.number().int().min(0).max(4),
  mode: z.enum(['standard', 'ai']),
  history: z
    .array(
      z.object({
        id: z.string().uuid(),
        scene: z.enum([
          'identity',
          'display',
          'locale',
          'hardware',
          'privacy',
          'network',
          'geolocation',
          'camera',
          'microphone',
          'summary',
          'permissions_summary',
        ]),
        observations: z.array(ObservationSchema).max(50),
        findings: z.array(FindingSchema).max(MAX_REPORT_FINDINGS),
        lines: z.array(z.string().max(2000)).max(MAX_BLOCK_PARAGRAPHS),
        guessTopics: z.array(z.enum(GUESS_TOPICS)).max(GUESS_TOPICS.length).optional(),
        narrationSource: z.enum(['template', 'ai']),
        narrationFallback: z
          .enum(['legacy', 'invalid', 'no_evidence', 'unavailable', 'restored', 'feedback'])
          .optional(),
        snapshotId: z.string(),
        durationMs: z.number(),
        restored: z.boolean().optional(),
      }),
    )
    .max(MAX_HISTORY_BLOCKS),
  observations: z.record(z.string(), ObservationSchema),
  findings: z.array(FindingSchema).max(MAX_REPORT_FINDINGS),
  checkpointEnabled: z.boolean(),
  networkConsent: z.boolean(),
  aiEverSent: z.boolean(),
  rejectedGuesses: z.array(z.enum(GUESS_TOPICS)).max(GUESS_TOPICS.length).optional(),
  aiDisclosureVersion: z.string().max(64).optional(),
  aiSessionId: z.string().optional(),
  aiAdmissionOperationId: z.string().uuid().optional(),
  aiNarration: NarrationSchema.optional(),
  aiStages: z
    .partialRecord(
      z.enum(AI_STAGES),
      z.object({
        operationId: z.string().uuid(),
        observationId: z.string().uuid().optional(),
        jobId: z.string().uuid().optional(),
        status: z.enum(['prepared', 'submitted', 'accepted', 'fallback', 'uncertain']),
      }),
    )
    .optional(),
  consentReceipts: z
    .array(
      z.object({
        scope: z.enum([
          'client_local',
          'network_observation',
          'ai_narration',
          'local_checkpoint',
          'ai_session_recovery',
          'geolocation_lookup',
          'permission.geolocation',
          'permission.camera',
          'permission.microphone',
        ]),
        accepted: z.boolean(),
        policyVersion: z.string().max(64),
        sessionId: z.string().uuid(),
        recordedAt: z.number().finite(),
      }),
    )
    .max(100)
    .optional(),
  contentVersion: z.string().max(40).optional(),
  ruleVersion: z.string().max(40).optional(),
  locale: z.string().max(20).optional(),
  aiJob: z.object({ id: z.string(), stage: z.string() }).optional(),
  permissionPending: z.enum(['geolocation', 'camera', 'microphone']).optional(),
  cleanup: z.array(z.any()).max(12),
  closed: z.boolean(),
  seed: z.number(),
  viewport: z.object({
    following: z.boolean(),
    anchorId: z.string().optional(),
    offsetPx: z.number().optional(),
  }),
  policyVersion: z.string().optional(),
});
const SessionSchema = SessionShape.refine(
  (session) =>
    session.expiresAt > session.createdAt && session.expiresAt - session.createdAt <= 86400000,
  { path: ['expiresAt'], message: 'Checkpoint lifetime must be positive and at most 24 hours' },
);
interface Lease {
  id: string;
  owner: string;
  epoch: number;
  revision: number;
  leaseUntil: number;
  expiresAt: number;
  revoked: boolean;
}
export type RecoveryCandidate =
  | { status: 'none' | 'expired' | 'incompatible' }
  | { status: 'candidate'; session: Session; savedAt: number };
export class CheckpointRepository {
  owner = newId();
  epoch = 0;
  private db?: IDBDatabase;
  private channel?: BroadcastChannel;
  onExternal: (() => void) | undefined;
  async open() {
    this.db = await new Promise<IDBDatabase>((resolve, reject) => {
      let abandoned = false;
      const req = indexedDB.open('airisutek-checkpoint', 2);
      req.onupgradeneeded = () => {
        for (const name of ['meta', 'data', 'revoked'])
          if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name);
      };
      req.onsuccess = () => {
        if (abandoned) {
          req.result.close();
          return;
        }
        req.result.onversionchange = () => {
          req.result.close();
          this.db = undefined;
          this.onExternal?.();
        };
        resolve(req.result);
      };
      req.onerror = () => reject(req.error);
      req.onblocked = () => {
        abandoned = true;
        reject(new Error('blocked'));
      };
    });
    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel('airisutek-session');
      this.channel.onmessage = () => this.onExternal?.();
    }
  }
  private transaction<T>(
    fn: (
      meta: IDBObjectStore,
      data: IDBObjectStore,
      done: (v: T) => void,
      revoked: IDBObjectStore,
    ) => void,
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      if (!this.db) return reject(new Error('storage_unavailable'));
      const tx = this.db.transaction(['meta', 'data', 'revoked'], 'readwrite');
      let value: T;
      tx.oncomplete = () => resolve(value);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('aborted'));
      fn(
        tx.objectStore('meta'),
        tx.objectStore('data'),
        (v) => {
          value = v;
        },
        tx.objectStore('revoked'),
      );
    });
  }
  async load(): Promise<RecoveryCandidate> {
    return this.transaction((m, d, done, revoked) => {
      const scan = revoked.openCursor();
      scan.onsuccess = () => {
        const cursor = scan.result;
        if (cursor) {
          if (cursor.value <= Date.now()) cursor.delete();
          cursor.continue();
        }
      };
      const r = m.get('current');
      r.onsuccess = () => {
        const lease = r.result as Lease | undefined;
        if (!lease || lease.revoked) {
          if (lease && lease.expiresAt <= Date.now()) m.delete('current');
          done({ status: 'none' });
          return;
        }
        if (lease.expiresAt <= Date.now()) {
          d.delete('current');
          m.delete('current');
          done({ status: 'expired' });
          return;
        }
        const q = d.get('current');
        q.onsuccess = () => {
          if (!q.result) {
            done({ status: 'none' });
            return;
          }
          if (q.result.version !== 1) {
            done({ status: 'incompatible' });
            return;
          }
          const parsed = SessionSchema.safeParse(q.result.session);
          if (
            !parsed.success ||
            parsed.data.expiresAt <= Date.now() ||
            parsed.data.id !== lease.id ||
            parsed.data.closed
          ) {
            done({ status: 'incompatible' });
            return;
          }
          done({ status: 'candidate', session: parsed.data as Session, savedAt: q.result.savedAt });
        };
      };
    });
  }
  async claim(session: Session, force = false): Promise<boolean> {
    // The IndexedDB transaction may abort after its requests were queued. Do
    // not fence this instance out of its previous lease until commit succeeds.
    let claimedEpoch: number | undefined;
    const ok = await this.transaction<boolean>((m, d, done, revoked) => {
      const q = m.get('current');
      q.onsuccess = () => {
        const old = q.result as Lease | undefined;
        const tombstone = revoked.get(session.id);
        tombstone.onsuccess = () => {
          if (
            tombstone.result > Date.now() ||
            session.closed ||
            session.expiresAt <= Date.now() ||
            (old?.revoked && old.id === session.id)
          ) {
            done(false);
            return;
          }
          if (
            old &&
            !old.revoked &&
            old.owner &&
            old.owner !== this.owner &&
            old.leaseUntil > Date.now() &&
            !force
          ) {
            done(false);
            return;
          }
          const grant = (snapshot: Session) => {
            const checked = SessionSchema.safeParse(checkpointSession(snapshot));
            if (!checked.success) {
              done(false);
              return;
            }
            snapshot = checked.data as Session;
            if (old?.id === snapshot.id)
              snapshot = { ...snapshot, expiresAt: Math.min(snapshot.expiresAt, old.expiresAt) };
            if (snapshot.closed || snapshot.expiresAt <= Date.now()) {
              done(false);
              return;
            }
            if (old && old.id !== snapshot.id && old.expiresAt > Date.now())
              revoked.put(old.expiresAt, old.id);
            claimedEpoch = (old?.epoch ?? 0) + 1;
            m.put(
              {
                id: snapshot.id,
                owner: this.owner,
                epoch: claimedEpoch,
                revision: (old?.revision ?? 0) + 1,
                leaseUntil: Date.now() + 15000,
                expiresAt: snapshot.expiresAt,
                revoked: false,
              } satisfies Lease,
              'current',
            );
            d.put(
              { version: 1, savedAt: Date.now(), session: checkpointSession(snapshot) },
              'current',
            );
            done(true);
          };
          if (old?.id === session.id) {
            // A takeover atomically keeps the newest writer's snapshot, not the stale prompt copy.
            const latest = d.get('current');
            latest.onsuccess = () => {
              const parsed = SessionSchema.safeParse(latest.result?.session);
              if (
                latest.result?.version !== 1 ||
                !parsed.success ||
                parsed.data.id !== session.id
              ) {
                done(false);
                return;
              }
              grant(parsed.data as Session);
            };
          } else grant(session);
        };
      };
    });
    if (ok) {
      this.epoch = claimedEpoch!;
      this.channel?.postMessage('owner');
    }
    return ok;
  }
  async write(session: Session): Promise<boolean> {
    if (session.closed || !session.checkpointEnabled) return false;
    const checked = SessionSchema.safeParse(checkpointSession(session));
    if (!checked.success) throw new Error('invalid_checkpoint');
    session = checked.data as Session;
    return this.transaction((m, d, done) => {
      const q = m.get('current');
      q.onsuccess = () => {
        const old = q.result as Lease | undefined;
        if (
          !old ||
          old.id !== session.id ||
          old.owner !== this.owner ||
          old.epoch !== this.epoch ||
          old.revoked ||
          old.expiresAt <= Date.now()
        ) {
          done(false);
          return;
        }
        m.put(
          {
            ...old,
            revision: old.revision + 1,
            leaseUntil: Date.now() + 15000,
            expiresAt: Math.min(old.expiresAt, session.expiresAt),
          },
          'current',
        );
        d.put(
          {
            version: 1,
            savedAt: Date.now(),
            session: checkpointSession({
              ...session,
              expiresAt: Math.min(session.expiresAt, old.expiresAt),
            }),
          },
          'current',
        );
        done(true);
      };
    });
  }
  async owns(id: string): Promise<boolean> {
    return this.transaction((m, _, done) => {
      const q = m.get('current');
      q.onsuccess = () => {
        const l = q.result as Lease | undefined;
        done(
          !!l &&
            l.id === id &&
            l.owner === this.owner &&
            l.epoch === this.epoch &&
            !l.revoked &&
            l.expiresAt > Date.now(),
        );
      };
    });
  }
  async revoke(id?: string, force = false): Promise<boolean> {
    const ok = await this.transaction<boolean>((m, d, done, revoked) => {
      const q = m.get('current');
      q.onsuccess = () => {
        const old = q.result as Lease | undefined;
        if (!old) {
          done(true);
          return;
        }
        if (id && old.id !== id) {
          done(false);
          return;
        }
        if (!force && old.owner !== this.owner && !old.revoked) {
          done(false);
          return;
        }
        d.delete('current');
        revoked.put(old.expiresAt, old.id);
        m.put(
          { ...old, owner: '', epoch: old.epoch + 1, revision: old.revision + 1, revoked: true },
          'current',
        );
        done(true);
      };
    });
    if (ok) this.channel?.postMessage('revoked');
    return ok;
  }
  async release(id?: string, epoch = this.epoch) {
    await this.transaction((m, _, done) => {
      const q = m.get('current');
      q.onsuccess = () => {
        const old = q.result as Lease | undefined;
        if (old?.owner === this.owner && old.epoch === epoch && (!id || old.id === id))
          m.put({ ...old, owner: '', leaseUntil: 0 }, 'current');
        done(true);
      };
    });
  }
  close() {
    this.channel?.close();
    this.db?.close();
  }
}
