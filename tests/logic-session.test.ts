import { readPresentation } from './read-presentation';
import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { SessionController } from '../apps/web/src/session';
import { AI_FACTS_VERSION, newId, type Observation, type Session } from '../packages/contracts';
import { evaluate } from '../packages/rules';
import { IDBFactory } from 'fake-indexeddb';
import { CheckpointRepository } from '../apps/web/src/recovery/repository';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function environment() {
  const keys = [
    'fetch',
    'document',
    'navigator',
    'window',
    'Worker',
    'matchMedia',
    'isSecureContext',
  ];
  const originals = new Map(
    keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
  );
  const values = {
    document: Object.assign(new EventTarget(), {
      hidden: false,
      createElement: (tag: string) =>
        tag === 'video' ? { canPlayType: () => '' } : { getContext: () => null },
    }),
    navigator: {
      userAgent: 'Fixture',
      platform: 'Fixture',
      languages: ['zh-CN'],
      maxTouchPoints: 0,
      cookieEnabled: true,
    },
    window: {},
    Worker: class {
      constructor() {
        throw new Error('No worker in this fixture');
      }
    },
    matchMedia: () => ({ matches: false }),
    isSecureContext: false,
  };
  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  return () => {
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  };
}
function controller(stage: Session['stage'], mode: Session['mode'] = 'ai') {
  const engine = new SessionController();
  const now = Date.now();
  const session: Session = {
    id: newId(),
    epoch: 0,
    createdAt: now,
    expiresAt: now + 60000,
    stage,
    localIndex: stage === 'local' ? 0 : 4,
    mode,
    history: [],
    observations: {},
    findings: [],
    checkpointEnabled: true,
    networkConsent: false,
    aiEverSent: false,
    aiSessionId: mode === 'ai' ? newId() : undefined,
    aiDisclosureVersion: AI_FACTS_VERSION,
    policyVersion: '2026-11-04',
    cleanup: [],
    closed: false,
    seed: 1,
    viewport: { following: true },
  };
  engine.store.update((view) => ({ ...view, initialized: true, fast: true, session }));
  (engine as any).storageAvailable = true;
  return engine;
}
function accepted(stage: string) {
  return Response.json({
    id: `fixture-${stage}`,
    status: 'accepted',
    result: {
      scenes: [
        {
          sceneId: stage === 'local' ? 'identity' : stage,
          intro: '咱来看看已经留下的记录。',
          outro: '这些结果可以逐项核对。',
          factRefs: [],
          findingRefs: [],
        },
      ],
    },
  });
}
function holdWrite(engine: SessionController, at: number) {
  const reached = deferred<void>(),
    release = deferred<boolean>();
  let writes = 0;
  engine.repo.write = async () => {
    if (++writes === at) {
      reached.resolve();
      return release.promise;
    }
    return true;
  };
  return { reached: reached.promise, release: () => release.resolve(true) };
}

test('finishing while local results are being saved does not start a late local AI stage', async () => {
  const restore = environment(),
    engine = controller('local'),
    write = holdWrite(engine, 1);
  const stages: string[] = [];
  globalThis.fetch = async (_url, init) => {
    const stage = JSON.parse(String(init?.body)).stage;
    stages.push(stage);
    return accepted(stage);
  };
  try {
    const local = engine.local();
    await write.reached;
    const finish = engine.finish();
    write.release();
    await Promise.all([local, finish]);
    assert.deepEqual(stages, ['summary']);
    assert.deepEqual(
      get(engine.store).session?.history.map((block) => block.scene),
      ['summary'],
    );
    assert.equal(get(engine.store).busy, null);
  } finally {
    write.release();
    engine.destroy();
    restore();
  }
});

test('cancelling after local collection while its save is pending does not submit AI or reveal a new block', async () => {
  const restore = environment(),
    engine = controller('local'),
    write = holdWrite(engine, 1);
  const stages: string[] = [];
  globalThis.fetch = async (_url, init) => {
    const stage = JSON.parse(String(init?.body)).stage;
    stages.push(stage);
    return accepted(stage);
  };
  try {
    const local = engine.local();
    await write.reached;
    engine.cancel();
    write.release();
    await local;
    assert.deepEqual(stages, []);
    assert.equal(get(engine.store).session?.history.length, 0);
    assert.ok(
      Object.keys(get(engine.store).session!.observations).length > 0,
      'already collected local evidence remains available',
    );
    assert.equal(get(engine.store).busy, null);
    await engine.local();
    assert.deepEqual(stages, ['local'], 'an explicit retry remains possible');
    assert.equal(get(engine.store).session?.history.at(-1)?.scene, 'identity');
  } finally {
    write.release();
    engine.destroy();
    restore();
  }
});

test('finishing while successful network results are saved preserves those results and skips late network AI', async () => {
  const restore = environment(),
    engine = controller('network_gate'),
    write = holdWrite(engine, 2);
  const stages: string[] = [];
  globalThis.fetch = async (url, init) => {
    if (String(url) === '/api/observe/network')
      return Response.json({ ip: '8.8.8.8', family: 4, observedAt: new Date().toISOString() });
    const stage = JSON.parse(String(init?.body)).stage;
    stages.push(stage);
    return accepted(stage);
  };
  try {
    const network = engine.network(true);
    await write.reached;
    assert.equal(get(engine.store).session?.observations.network.status, 'ok');
    const finish = engine.finish();
    write.release();
    await Promise.all([network, finish]);
    assert.deepEqual(stages, ['summary']);
    assert.equal(get(engine.store).session?.observations.network.status, 'ok');
    assert.deepEqual(
      get(engine.store).session?.history.map((block) => block.scene),
      ['network', 'summary'],
    );
    assert.equal(get(engine.store).busy, null);
  } finally {
    write.release();
    engine.destroy();
    restore();
  }
});

test('cancelling while successful network results are saved keeps collected evidence without starting AI', async () => {
  const restore = environment(),
    engine = controller('network_gate'),
    write = holdWrite(engine, 2);
  const requests: string[] = [];
  globalThis.fetch = async (url) => {
    requests.push(String(url));
    return Response.json({ ip: '8.8.8.8', family: 4, observedAt: new Date().toISOString() });
  };
  try {
    const network = engine.network(true);
    await write.reached;
    engine.cancel();
    write.release();
    await network;
    assert.deepEqual(requests, ['/api/observe/network']);
    const view = get(engine.store);
    assert.equal(view.session?.observations.network.status, 'ok');
    assert.deepEqual(
      view.session?.history.map((block) => block.scene),
      ['network'],
    );
    assert.equal(view.busy, null);
  } finally {
    write.release();
    engine.destroy();
    restore();
  }
});

test('ending while finish is saving prevents its old AI cancellation continuation', async () => {
  const restore = environment(),
    engine = controller('local'),
    write = holdWrite(engine, 1);
  engine.store.update((view) => ({
    ...view,
    busy: 'ai',
    session: {
      ...view.session!,
      aiJob: { id: 'pending-local', stage: 'local' },
      aiStages: { local: { operationId: newId(), status: 'submitted', jobId: 'pending-local' } },
    },
  }));
  const requests: string[] = [];
  engine.repo.revoke = async () => true;
  globalThis.fetch = async (url) => {
    requests.push(String(url));
    return Response.json({ resources: [{ resource: 'server', status: 'confirmed_deleted' }] });
  };
  try {
    const finish = engine.finish();
    await write.reached;
    const clear = engine.clear();
    write.release();
    await Promise.all([finish, clear]);
    assert.deepEqual(requests, ['/api/session']);
    assert.equal(get(engine.store).session, null);
  } finally {
    write.release();
    engine.destroy();
    restore();
  }
});

test('permission success and a later failed retry update evidence findings and the eventual summary', async () => {
  const restore = environment(),
    engine = controller('permissions', 'standard');
  const at = new Date().toISOString();
  const network: Observation = {
    id: newId(),
    probeId: 'network',
    status: 'ok',
    scope: 'network_observation',
    source: 'fixture',
    observedAt: at,
    snapshotId: newId(),
    durationMs: 1,
    sensitivity: 'sensitive',
    semantics: 'reported',
    value: {
      ip: '8.8.8.8',
      family: 4,
      geo: {
        status: 'ok',
        source: 'local MMDB',
        queriedAt: at,
        latitude: -27.4748,
        longitude: 153.01,
        accuracyRadiusKm: 50,
        country: 'AU',
      },
    },
  };
  engine.store.update((view) => ({
    ...view,
    session: {
      ...view.session!,
      observations: { network },
      findings: evaluate({ network }),
      checkpointEnabled: false,
    },
  }));
  let allowed = true;
  Object.defineProperty(globalThis, 'isSecureContext', { configurable: true, value: true });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      geolocation: {
        getCurrentPosition(
          success: (position: unknown) => void,
          failure: (error: unknown) => void,
        ) {
          if (allowed)
            success({
              coords: { latitude: 31.2345, longitude: 121.9876, accuracy: 15, altitude: null },
              timestamp: Date.now(),
            });
          else failure({ code: 1 });
        },
      },
    },
  });
  try {
    await engine.preparePermission('geolocation');
    await engine.permission('geolocation');
    let session = get(engine.store).session!;
    const finding = session.findings.find((item) => item.id === 'locationComparison');
    assert.equal(finding?.confidence?.level, 'conditional');
    assert.ok(session.history.at(-1)?.findings.some((item) => item.id === 'locationComparison'));
    readPresentation(engine.presenter);
    await engine.next(session.history.at(-1)!.id);
    allowed = false;
    await engine.preparePermission('geolocation');
    await engine.permission('geolocation');
    session = get(engine.store).session!;
    assert.equal(session.observations.geolocation.status, 'not_allowed');
    assert.ok(!session.findings.some((item) => item.id === 'locationComparison'));
    await engine.finish();
    assert.ok(
      !get(engine.store)
        .session!.history.at(-1)!
        .findings.some((item) => item.id === 'locationComparison'),
    );
  } finally {
    engine.destroy();
    restore();
  }
});

for (const pendingStage of ['open', 'load'] as const)
  test(`destroy during checkpoint ${pendingStage} cannot revive initialization or a heartbeat`, async () => {
    const restore = environment(),
      engine = new SessionController();
    const reached = deferred<void>(),
      release = deferred<void>();
    const events: string[] = [];
    const interval = globalThis.setInterval;
    let intervals = 0;
    globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
      intervals++;
      return interval(...args);
    }) as typeof setInterval;
    engine.refreshRuntime = async () => {};
    engine.repo.release = async () => {};
    engine.repo.close = () => {
      events.push('close');
    };
    engine.repo.open = async () => {
      if (pendingStage === 'open') {
        reached.resolve();
        await release.promise;
      }
      events.push('opened');
    };
    engine.repo.load = async () => {
      if (pendingStage === 'load') {
        reached.resolve();
        await release.promise;
      }
      events.push('loaded');
      return { status: 'none' };
    };
    try {
      const init = engine.init();
      await reached.promise;
      engine.destroy();
      release.resolve();
      await init;
      assert.equal(get(engine.store).initialized, false);
      assert.equal(intervals, 0);
      assert.ok(
        events.lastIndexOf('close') >
          events.lastIndexOf(pendingStage === 'open' ? 'opened' : 'loaded'),
      );
      assert.equal(engine.repo.onExternal, undefined);
    } finally {
      release.resolve();
      engine.destroy();
      globalThis.setInterval = interval;
      restore();
    }
  });

test('a successful startup lease arriving after clear is released with its old session identity', async () => {
  const restore = environment(),
    engine = controller('local', 'standard');
  engine.store.update((view) => ({ ...view, session: null }));
  const lease = deferred<boolean>();
  const released: Array<{ id?: string; epoch?: number }> = [];
  engine.repo.claim = async () => lease.promise;
  engine.repo.revoke = async () => true;
  engine.repo.release = async (id, epoch) => {
    released.push({ id, epoch });
  };
  let localStarts = 0;
  engine.local = async () => {
    localStarts++;
  };
  try {
    const starting = engine.start(true);
    const previousId = get(engine.store).session!.id;
    await engine.clear();
    await engine.start(false);
    const nextId = get(engine.store).session!.id;
    lease.resolve(true);
    await starting;
    assert.deepEqual(released, [{ id: previousId, epoch: engine.repo.epoch }]);
    assert.equal(get(engine.store).session?.id, nextId);
    assert.equal(localStarts, 1);
  } finally {
    lease.resolve(true);
    engine.destroy();
    restore();
  }
});

for (const destroyCalls of [1, 2])
  test(`${destroyCalls} destroy call(s) flush queued checkpoint writes before releasing the real lease`, async () => {
    const restore = environment(),
      engine = controller('local', 'standard');
    const indexedDB = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: new IDBFactory() });
    const reader = new CheckpointRepository(),
      closed = deferred<void>();
    const release = engine.repo.release.bind(engine.repo),
      close = engine.repo.close.bind(engine.repo);
    const releases: Array<{ id?: string; epoch?: number }> = [];
    engine.repo.release = async (id, epoch) => {
      releases.push({ id, epoch });
      await release(id, epoch);
    };
    engine.repo.close = () => {
      close();
      closed.resolve();
    };
    try {
      await engine.repo.open();
      const session = get(engine.store).session!;
      assert.equal(await engine.repo.claim(session), true);
      const epoch = engine.repo.epoch;
      engine.store.update((view) => ({ ...view, session: { ...view.session!, localIndex: 4 } }));
      const saving = engine.persist();
      for (let call = 0; call < destroyCalls; call++) engine.destroy();
      await saving;
      await closed.promise;
      await reader.open();
      const candidate = await reader.load();
      assert.equal(candidate.status, 'candidate');
      if (candidate.status !== 'candidate') throw new Error('Checkpoint missing after destroy');
      assert.equal(candidate.session.localIndex, 4);
      assert.deepEqual(releases, [{ id: session.id, epoch }]);
      assert.equal(
        await reader.claim(candidate.session),
        true,
        'another tab can acquire the flushed checkpoint immediately',
      );
    } finally {
      close();
      reader.close();
      if (indexedDB) Object.defineProperty(globalThis, 'indexedDB', indexedDB);
      else Reflect.deleteProperty(globalThis, 'indexedDB');
      restore();
    }
  });
