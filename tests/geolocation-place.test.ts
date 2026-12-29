import { test } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { newId, type Narration, type Observation, type Session } from '../packages/contracts';
import { locatePlace } from '../packages/probes/geolocation-place';
import {
  parseGeolocationPlace,
  boundGeolocationPlace,
} from '../packages/network/geolocation-place';
import { permissionAnalysis, geolocationPlaceLines } from '../packages/story/permission-analysis';
import { compose, summarizeForAi } from '../packages/story/composer';
import { checkpointSession, shareReport } from '../packages/story/privacy';
import { restoreHistoryCopy } from '../apps/web/src/recovery/history-copy';
import { SessionController } from '../apps/web/src/session';
import { sessionLifetime } from './session-lifetime';

const point = { latitude: 31.7834, longitude: 119.9667 };
const raw = () => ({
  ...point,
  lookupSource: 'coordinates',
  countryName: '中国',
  principalSubdivision: '江苏省',
  city: '常州市',
  locality: '天宁区',
  localityInfo: {
    administrative: [
      { name: '中国', adminLevel: 2 },
      { name: '江苏省', adminLevel: 4 },
      { name: '常州市', adminLevel: 5 },
      { name: '天宁区', adminLevel: 6 },
    ],
    informative: [{ name: 'NOT_A_NEARBY_SHOP', description: 'untrusted' }],
  },
});
const observation = (extra: Partial<Observation> = {}): Observation => ({
  id: newId(),
  probeId: 'geolocation',
  scope: 'permission.geolocation',
  status: 'ok',
  value: { ...point, accuracy: 15, timestamp: Date.now() },
  observedAt: new Date().toISOString(),
  snapshotId: newId(),
  source: 'Geolocation.getCurrentPosition',
  sensitivity: 'sensitive',
  semantics: 'reported',
  durationMs: 1,
  ...extra,
});
const session = (geo: Observation): Session => ({
  id: newId(),
  epoch: 1,
  ...sessionLifetime(),
  stage: 'permissions',
  localIndex: 4,
  mode: 'standard',
  history: [],
  observations: { geolocation: geo },
  findings: [],
  checkpointEnabled: false,
  networkConsent: false,
  aiEverSent: false,
  cleanup: [],
  closed: false,
  seed: 1,
  viewport: { following: true },
});

test('place parser binds returned coordinates and uses actual locality hierarchy without inventing landmarks', () => {
  const place = parseGeolocationPlace(raw(), point)!;
  assert.equal(place.city, '常州市');
  assert.equal(place.locality, '天宁区');
  assert.equal(place.administrative.at(-1)?.name, '天宁区');
  assert.ok(!JSON.stringify(place).includes('NOT_A_NEARBY_SHOP'));
  for (const source of ['ipGeolocation', 'ip address', undefined, 'invented'])
    assert.equal(parseGeolocationPlace({ ...raw(), lookupSource: source }, point), undefined);
  assert.equal(parseGeolocationPlace({ ...raw(), latitude: 0 }, point), undefined);
  assert.equal(parseGeolocationPlace({ ...raw(), longitude: '119.9667' }, point), undefined);
  assert.equal(boundGeolocationPlace({ ...point, place: { ...place, longitude: 0 } }), undefined);
});

test('malformed or empty upstream names never enter location prose', () => {
  const source = raw();
  source.city = '<script>private()</script>';
  source.locality = '{undefined}';
  source.localityInfo.administrative = [{ name: 'wrong\nline', adminLevel: 6 }];
  const parsed = parseGeolocationPlace(source, point)!;
  assert.equal(parsed.city, undefined);
  assert.equal(parsed.locality, undefined);
  assert.deepEqual(parsed.administrative, []);
  assert.equal(parseGeolocationPlace({ ...point, lookupSource: 'coordinates' }, point), undefined);
});

test('lookup requires explicit opt-in and fresh live successful coordinates, never restored or IP fallback', async () => {
  const original = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => {
    requests++;
    throw new Error('must not query');
  };
  try {
    const abort = new AbortController();
    abort.abort();
    const denied = await locatePlace(observation(), false, new AbortController().signal);
    assert.equal((denied.value as any).place.status, 'skipped');
    for (const source of [
      observation({ status: 'not_allowed' }),
      observation({ status: 'timeout' }),
      observation({ reasonCode: 'omitted_on_restore' }),
      observation({ value: undefined }),
      observation({ value: { ...point, timestamp: Date.now() - 120000 } }),
      observation({ value: { ...point, timestamp: undefined } }),
      observation({ value: { latitude: NaN, longitude: 0, timestamp: Date.now() } }),
      observation({ observedAt: new Date(Date.now() - 120000).toISOString() }),
    ])
      await locatePlace(source, true, new AbortController().signal);
    await locatePlace(observation(), true, abort.signal);
    assert.equal(requests, 0);
  } finally {
    globalThis.fetch = original;
  }
});

test('live browser lookup uses one fixed request and omits cookies/referrer without sending a report', async () => {
  const original = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async (input, init) => {
    requests++;
    const url = new URL(String(input));
    assert.equal(
      url.origin + url.pathname,
      'https://api.bigdatacloud.net/data/reverse-geocode-client',
    );
    assert.equal(url.searchParams.get('latitude'), String(point.latitude));
    assert.equal(url.searchParams.get('longitude'), String(point.longitude));
    assert.equal(url.searchParams.get('localityLanguage'), 'zh');
    assert.equal([...url.searchParams].length, 3);
    assert.equal(init?.credentials, 'omit');
    assert.equal(init?.referrerPolicy, 'no-referrer');
    assert.equal(init?.redirect, 'error');
    assert.equal(init?.cache, 'no-store');
    assert.equal(init?.body, undefined);
    return Response.json(raw());
  };
  try {
    const result = await locatePlace(observation(), true, new AbortController().signal);
    assert.equal(result.status, 'ok');
    assert.equal((result.value as any).place.status, 'ok');
    assert.equal((result.value as any).place.queryStarted, true);
    assert.equal((result.value as any).place.city, '常州市');
    assert.equal(requests, 1);
  } finally {
    globalThis.fetch = original;
  }
});

test('query failure, oversized content and IP-based answers keep the successful coordinate result', async () => {
  const original = globalThis.fetch;
  try {
    for (const response of [
      () => new Response('limited', { status: 429 }),
      () => new Response('x'.repeat(65537)),
      () => Response.json({ ...raw(), lookupSource: 'ipGeolocation' }),
      () => Response.json({ ...raw(), latitude: 0 }),
      () => new Response('<html>wrong</html>'),
    ]) {
      globalThis.fetch = async () => response();
      const result = await locatePlace(observation(), true, new AbortController().signal);
      assert.equal(result.status, 'ok');
      assert.deepEqual((result.value as any).latitude, point.latitude);
      assert.ok(['error', 'unavailable'].includes((result.value as any).place.status));
      const lines = permissionAnalysis('geolocation', { geolocation: result }).join('\n');
      assert.match(lines, /纬度 31\.783400/);
      assert.doesNotMatch(lines, /常州市|天宁区|NOT_A_NEARBY_SHOP/);
    }
  } finally {
    globalThis.fetch = original;
  }
});

test('cancelling an in-flight place query stops it without erasing the position or claiming no data was sent', async () => {
  const original = globalThis.fetch;
  const abort = new AbortController();
  globalThis.fetch = async (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () =>
        reject(new DOMException('Aborted', 'AbortError')),
      );
    });
  try {
    const pending = locatePlace(observation(), true, abort.signal);
    abort.abort();
    const result = await pending;
    assert.equal(result.status, 'ok');
    assert.equal((result.value as any).place.status, 'cancelled');
    assert.equal((result.value as any).place.queryStarted, true);
    const text = permissionAnalysis('geolocation', { geolocation: result }).join('\n');
    assert.match(text, /查询已经取消/);
    assert.match(text, /取消不能撤回/);
  } finally {
    globalThis.fetch = original;
  }
});

test('fine/coarse/unknown accuracy copy names the returned place while keeping precision honest', () => {
  const place = parseGeolocationPlace(raw(), point)!;
  for (const accuracy of [15, 1500, 150000, undefined]) {
    const geo = observation({
      value: { ...point, accuracy, place: { ...place, queryStarted: true } },
    });
    const text = permissionAnalysis('geolocation', { geolocation: geo }).join('\n');
    if (accuracy && accuracy <= 2000) assert.match(text, /常州市 · 天宁区/);
    else {
      assert.match(text, /坐标对应的地名是 中国/);
      assert.doesNotMatch(text, /天宁区/);
    }
    assert.match(text, /纬度 31\.783400、经度 119\.966700/);
    assert.doesNotMatch(text, /NOT_A_NEARBY_SHOP|你住在|已经确定你的住址/);
    if (accuracy && accuracy <= 2000) {
      assert.match(text, /你应该就在这一带/);
      assert.equal(
        (text.match(/你应该/g) ?? []).length,
        1,
        'place and coordinates share one conclusion',
      );
      assert.match(
        text,
        new RegExp(accuracy >= 1000 ? `${accuracy / 1000} 公里` : `${accuracy} 米`),
        'removing repetition keeps the reported precision',
      );
    } else assert.match(text, /不能直接说你就在这个片区/);
    if (!accuracy) assert.match(text, /还不知道这组坐标有多准/);
  }
  const mismatched = observation({
    value: { ...point, accuracy: 15, place: { ...place, latitude: 0 } },
  });
  assert.deepEqual(geolocationPlaceLines({ geolocation: mismatched }), []);
});

test('place names and coordinates disappear from checkpoints, exports and AI input including summary prose', () => {
  const geo = observation({
    value: {
      ...point,
      accuracy: 15,
      place: { ...parseGeolocationPlace(raw(), point)!, queryStarted: true },
    },
  });
  const s = session(geo);
  s.history = ['geolocation', 'summary'].map((scene) =>
    compose(scene as 'geolocation' | 'summary', s.observations, []),
  );
  assert.match(s.history[0].lines.join(''), /常州市/);
  assert.match(s.history[1].lines.join(''), /天宁区/);
  const before = structuredClone(s);
  for (const output of [
    checkpointSession(s),
    shareReport(s),
    summarizeForAi(s.observations, [], 'permissions', ['permissions_summary'], 'test'),
  ]) {
    assert.doesNotMatch(JSON.stringify(output), /31\.7834|119\.9667|常州市|天宁区|江苏省/);
  }
  assert.deepEqual(s, before);
});

test('permission controller records a separate place choice and preserves the reading gate', async () => {
  const descriptors = new Map(
    ['navigator', 'isSecureContext', 'fetch'].map((key) => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
  );
  const e = new SessionController();
  let requests = 0;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      geolocation: {
        getCurrentPosition(
          success: (position: unknown) => void,
          _failure: unknown,
          options: PositionOptions,
        ) {
          assert.equal(options.enableHighAccuracy, true);
          assert.equal(options.maximumAge, 0);
          success({ coords: { ...point, accuracy: 15, altitude: null }, timestamp: Date.now() });
        },
      },
    },
  });
  Object.defineProperty(globalThis, 'isSecureContext', { configurable: true, value: true });
  globalThis.fetch = async () => {
    requests++;
    return Response.json(raw());
  };
  e.store.update((view) => ({
    ...view,
    initialized: true,
    fast: true,
    session: session(observation()),
  }));
  try {
    await e.preparePermission('geolocation');
    await e.permission('geolocation', true);
    const view = get(e.store);
    assert.equal(requests, 1);
    assert.equal(view.permissionResultPending, true);
    assert.match(view.session!.history.at(-1)!.lines.join(''), /天宁区/);
    assert.ok(
      view.session!.consentReceipts?.some(
        (item) => item.scope === 'geolocation_lookup' && item.accepted,
      ),
    );
    await e.permission('geolocation', true);
    assert.equal(requests, 1, 'repeated click cannot bypass pending result reading');
  } finally {
    await e.destroy();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('accepted AI summary retains a locally generated place paragraph without sending or persisting that place', () => {
  const geo = observation({
    value: {
      ...point,
      accuracy: 15,
      place: { ...parseGeolocationPlace(raw(), point)!, queryStarted: true },
    },
  });
  const s = session(geo);
  s.mode = 'ai';
  const body = '定位实验成功返回了结果，这次记录里有可用的位置读数。';
  const narration: Narration = {
    scenes: [
      {
        sceneId: 'summary',
        intro: '咱把这些线索放在一起。',
        outro: '这份观察留给你慢慢看。',
        factRefs: ['permissionSummary'],
        findingRefs: [],
        analysis: [{ text: body, factRefs: ['permissionSummary'], findingRefs: [] }],
      },
    ],
  };
  const block = compose('summary', s.observations, [], narration, { mode: 'ai' });
  assert.equal(block.narrationSource, 'ai', 'model analysis must actually pass validation');
  assert.ok(block.lines.includes(body), 'accepted AI body must not silently become ordinary prose');
  assert.match(block.lines.join('\n'), /常州市 · 天宁区/);
  assert.match(block.lines.join('\n'), /你应该就在这一带/);
  s.history = [block];
  s.aiNarration = narration;
  const before = structuredClone(s);
  const checkpoint = checkpointSession(s);
  for (const output of [
    summarizeForAi(s.observations, [], 'summary', ['summary'], 'test'),
    checkpoint,
    shareReport(s),
    restoreHistoryCopy(checkpoint),
  ])
    assert.doesNotMatch(JSON.stringify(output), /31\.7834|119\.9667|常州市|天宁区|江苏省/);
  assert.deepEqual(s, before);
});
