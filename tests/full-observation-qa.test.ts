import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectLocal, localDefs } from '../packages/probes/local';
import { execute } from '../packages/probes/runner';
import { permissionProbe } from '../packages/probes/permissions';
import { hasUsableValue, isReadableValue } from '../packages/story/observations';
import { redactObservation } from '../packages/story/privacy';
import { compose, summarizeForAi } from '../packages/story/composer';
import { evaluate } from '../packages/rules';
import { preview, statusLabel } from '../apps/web/src/format';
import { content } from '../packages/story/content';
import type { Observation, PermissionKind } from '../packages/contracts';

const absent = Symbol('absent global');
function globals(values: Record<string, unknown>) {
  const originals = Object.fromEntries(
    Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
  );
  for (const [key, value] of Object.entries(values)) {
    if (value === absent) Reflect.deleteProperty(globalThis, key);
    else Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  return () => {
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  };
}
function browser(languages = ['zh-CN', 'en-US']) {
  const state = {
    workerStops: 0,
    glReleased: 0,
    permissionPrompts: 0,
    permissionQueries: [] as string[],
  };
  const navigator = {
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    platform: 'Win32',
    languages,
    hardwareConcurrency: 8,
    deviceMemory: 8,
    maxTouchPoints: 5,
    cookieEnabled: true,
    globalPrivacyControl: true,
    serviceWorker: {},
    userAgentData: {
      getHighEntropyValues: async () => ({
        platform: 'Windows',
        architecture: 'x86',
        bitness: '64',
        platformVersion: '10',
        model: '',
        fullVersionList: [{ brand: 'Fixture', version: '1' }],
      }),
    },
    storage: { estimate: async () => ({ quota: 20 * 1024 ** 2, usage: 1024 }) },
    connection: { effectiveType: '4g', rtt: 0, downlink: 10, saveData: false },
    permissions: {
      query: async ({ name }: { name: string }) => {
        state.permissionQueries.push(name);
        return { state: 'prompt' };
      },
    },
    mediaDevices: {
      getUserMedia: async () => {
        state.permissionPrompts++;
        throw new Error('local collection must not request a device');
      },
    },
    gpu: {
      requestAdapter: async () => ({
        info: { vendor: 'Fixture', architecture: 'test', device: '', description: '' },
        features: new Set(['timestamp-query']),
        limits: { maxTextureDimension2D: 8192, maxBufferSize: 1024 ** 3 },
      }),
    },
  };
  class WorkerFixture {
    onmessage?: (event: { data: unknown }) => void;
    onerror?: () => void;
    constructor() {
      queueMicrotask(() =>
        this.onmessage?.({
          data: {
            platform: navigator.platform,
            languages: [...navigator.languages],
            userAgent: navigator.userAgent,
            hardwareConcurrency: navigator.hardwareConcurrency,
          },
        }),
      );
    }
    terminate() {
      state.workerStops++;
    }
  }
  class AudioFixture {
    destination = {};
    createOscillator() {
      return { type: '', frequency: { value: 0 }, connect() {}, start() {} };
    }
    createDynamicsCompressor() {
      return { connect() {} };
    }
    async startRendering() {
      return { sampleRate: 44100, getChannelData: () => new Float32Array(4096).fill(0.25) };
    }
  }
  const gl = {
    RENDERER: 1,
    VENDOR: 2,
    VERSION: 3,
    MAX_TEXTURE_SIZE: 4,
    MAX_VERTEX_ATTRIBS: 5,
    getExtension(name: string) {
      return name === 'WEBGL_lose_context'
        ? {
            loseContext() {
              state.glReleased++;
            },
          }
        : null;
    },
    getParameter(key: number) {
      return [undefined, 'Intel Fixture Renderer', 'Fixture', 'WebGL 2.0', 8192, 16][key];
    },
  };
  const drawing = {
    fillStyle: '',
    font: '',
    globalCompositeOperation: '',
    fillRect() {},
    fillText() {},
    beginPath() {},
    arc() {},
    fill() {},
    measureText: () => ({ width: 123.456 }),
    getImageData: () => ({ data: new Uint8ClampedArray(260 * 64 * 4).fill(64) }),
  };
  const document = {
    createElement(tag: string) {
      if (tag === 'video')
        return {
          canPlayType: (type: string) =>
            type.includes('avc1') ? 'probably' : type.includes('opus') ? 'maybe' : '',
        };
      return { width: 0, height: 0, getContext: (type: string) => (type === '2d' ? drawing : gl) };
    },
  };
  return {
    state,
    navigator,
    document,
    values: {
      navigator,
      document,
      window: { VideoDecoder: {}, WebTransport: {} },
      Worker: WorkerFixture,
      OfflineAudioContext: AudioFixture,
      isSecureContext: true,
      screen: {
        width: 1920,
        height: 1080,
        availWidth: 1920,
        availHeight: 1040,
        colorDepth: 24,
        pixelDepth: 24,
        orientation: { type: 'landscape-primary' },
      },
      devicePixelRatio: 1.25,
      innerWidth: 1280,
      innerHeight: 720,
      visualViewport: { width: 1280, height: 720 },
      matchMedia: (query: string) => ({
        matches: ['(pointer:fine)', '(hover:hover)'].includes(query),
      }),
    },
  };
}
function row(probeId: string, value: unknown): Observation {
  return {
    id: `sample:${probeId}`,
    probeId,
    value,
    status: 'ok',
    scope: 'client_local',
    source: 'API fixture',
    observedAt: '2026-11-05T00:00:00Z',
    snapshotId: 'sample',
    durationMs: 0,
    semantics: 'reported',
    sensitivity: 'ordinary',
  };
}
async function probe(id: string) {
  return execute(localDefs().find((def) => def.id === id)!, 'sample');
}

test('every real local probe runs through collection, preview, rule evaluation and the checkpoint boundary', async () => {
  const fixture = browser();
  const restore = globals(fixture.values);
  try {
    const result = await collectLocal();
    assert.equal(Object.keys(result).length, 24);
    assert.equal(new Set(Object.values(result).map((o) => o.snapshotId)).size, 1);
    for (const observation of Object.values(result)) {
      assert.equal(observation.status, 'ok', observation.probeId);
      assert.equal(hasUsableValue(observation), true, observation.probeId);
      assert.doesNotMatch(
        preview(observation),
        /没有可用读数|未获得可用值|undefined|NaN|\[object Object\]/,
        observation.probeId,
      );
      const saved = redactObservation(observation);
      if (observation.sensitivity === 'identifying') {
        assert.equal(saved.value, undefined, observation.probeId);
        assert.equal(statusLabel(saved), content.task.omitted);
      } else {
        assert.equal(hasUsableValue(saved), true, observation.probeId);
        assert.deepEqual(saved.value, observation.value, observation.probeId);
      }
    }
    const findings = evaluate(result);
    assert.ok(findings.some((f) => f.id === 'canvasStable'));
    assert.ok(!findings.some((f) => f.assessment === 'mismatch'));
    assert.equal(fixture.state.workerStops, 1);
    assert.equal(fixture.state.glReleased, 1);
    assert.equal(fixture.state.permissionPrompts, 0);
    assert.deepEqual(fixture.state.permissionQueries, ['geolocation', 'camera', 'microphone']);
  } finally {
    restore();
  }
});

test('missing optional browser APIs stay unsupported while independent observations still succeed', async () => {
  const fixture = browser();
  const restore = globals({
    ...fixture.values,
    navigator: {
      platform: 'Win32',
      userAgent: 'Fixture',
      languages: ['en-US'],
      hardwareConcurrency: 4,
      maxTouchPoints: 0,
      cookieEnabled: true,
    },
    OfflineAudioContext: absent,
    document: {
      createElement: (tag: string) =>
        tag === 'video' ? { canPlayType: () => '' } : { getContext: () => null },
    },
    Worker: class {
      constructor() {
        throw new DOMException('blocked by CSP', 'SecurityError');
      }
    },
  });
  try {
    const result = await collectLocal();
    for (const id of [
      'uaHints',
      'memory',
      'webgl',
      'webgpu',
      'canvas',
      'audio',
      'fonts',
      'storage',
      'permissions',
      'connection',
    ]) {
      assert.equal(result[id].status, 'unsupported', id);
      assert.equal(preview(result[id]), content.task.unsupported, id);
      assert.equal(redactObservation(result[id]).reasonCode, result[id].reasonCode, id);
    }
    assert.equal(result.worker.status, 'error');
    assert.equal(result.worker.reasonCode, 'SecurityError');
    assert.equal(hasUsableValue(result.viewport), true);
    assert.equal(hasUsableValue(result.languages), true);
    assert.ok(evaluate(result).some((f) => f.id === 'limited'));
  } finally {
    restore();
  }
});

test('a browser without VisualViewport retains its available layout viewport', async () => {
  const restore = globals({ innerWidth: 1280, innerHeight: 720, visualViewport: absent });
  try {
    const result = await probe('viewport');
    assert.equal(result.status, 'ok');
    assert.deepEqual(result.value, {
      width: 1280,
      height: 720,
      visualWidth: undefined,
      visualHeight: undefined,
    });
    assert.match(preview(result), /1280 × 720/);
    assert.equal(hasUsableValue(redactObservation(result)), true);
  } finally {
    restore();
  }
});

test('nine browser language preferences remain local and restorable while AI receives only its permitted prefix', async () => {
  const languages = ['zh-CN', 'en-US', 'ja', 'ko', 'de', 'fr', 'es', 'it', 'ru'];
  const fixture = browser(languages);
  const restore = globals(fixture.values);
  try {
    const result = await collectLocal();
    assert.equal(hasUsableValue(result.languages), true);
    assert.deepEqual(result.languages.value, languages);
    assert.deepEqual(redactObservation(result.languages).value, languages);
    assert.ok(preview(result.languages).includes('ru'));
    assert.ok(
      !compose('locale', result, evaluate(result))
        .lines.join('')
        .includes(content.variants.languageUnknown),
    );
    const input = summarizeForAi(result, evaluate(result), 'local', ['locale'], 'full-qa');
    assert.deepEqual(input.facts.find((f) => f.id === 'languages')?.value, languages.slice(0, 8));
    assert.ok(evaluate(result).some((f) => f.id === 'noConflict'));
  } finally {
    restore();
  }
});

test('a browser without DNT retains its separately observed Cookie and GPC settings after saving', async () => {
  const restore = globals({ navigator: { cookieEnabled: true, globalPrivacyControl: true } });
  try {
    const result = await probe('privacy');
    assert.deepEqual(result.value, { cookieEnabled: true, dnt: null, gpc: true });
    assert.deepEqual(redactObservation(result).value, result.value);
    assert.ok(
      evaluate({ privacy: redactObservation(result) }).some((f) => f.id === 'privacySignal'),
    );
  } finally {
    restore();
  }
});

test('secure context is displayed separately and cannot inflate the count of visible APIs', async () => {
  const restore = globals({
    navigator: {},
    window: {},
    WebAssembly: undefined,
    isSecureContext: true,
  });
  try {
    const result = await probe('capabilities');
    assert.match(preview(result), /0 项接口可见/);
    assert.match(preview(result), /安全上下文/);
    assert.doesNotMatch(preview(row('capabilities', { secureContext: true })), /0 项接口可见/);
  } finally {
    restore();
  }
});

test('small positive location accuracy and storage quotas are not formatted as zero', () => {
  for (const accuracy of [0.004, 0.4, 1.2, 8.349]) {
    const text = preview(row('geolocation', { latitude: 50, longitude: 10, accuracy }));
    const displayed = Number(text.match(/估计误差半径 ([\d.]+) 米/)?.[1]);
    assert.ok(displayed >= accuracy, `${accuracy}: ${text}`);
    assert.ok(displayed > 0);
  }
  for (const [quota, expected] of [
    [1, /1 B/],
    [1024, /1.0 KiB/],
    [20 * 1024 ** 2, /20.0 MiB/],
    [2 * 1024 ** 3, /2.0 GiB/],
  ] as const) {
    const text = preview(row('storage', { quota }));
    assert.match(text, expected);
    assert.doesNotMatch(text, /约 0.0 GiB/);
  }
});

test('canPlayType maybe stays a possibility rather than a playback guarantee', async () => {
  const restore = globals({ document: { createElement: () => ({ canPlayType: () => 'maybe' }) } });
  try {
    const result = await probe('media');
    assert.equal(result.status, 'ok');
    assert.match(preview(result), /可能支持 5 种候选格式/);
    assert.doesNotMatch(preview(result), /报告可播放/);
  } finally {
    restore();
  }
});

test('visible RTL formatted values survive but invisible-only and bidi override strings do not', () => {
  for (const text of [
    '\u200b',
    '\u200e',
    '\u200f',
    '\u2060',
    '\ufeff',
    '\u202eLinux',
    '\u2066Linux\u2069',
  ]) {
    assert.equal(isReadableValue(text), false);
    assert.equal(hasUsableValue(row('platform', text)), false);
    assert.match(preview(row('platform', text)), /没有可用读数/);
  }
  const number = new Intl.NumberFormat('ar-EG').format(-1234.5);
  const date = new Intl.DateTimeFormat('ar-EG', { dateStyle: 'short', timeZone: 'UTC' }).format(
    new Date('2026-01-02T12:00:00Z'),
  );
  for (const text of [number, date, '\u200eעברית\u200f'])
    assert.equal(isReadableValue(text), true, JSON.stringify(text));
  const restored = redactObservation(row('formats', { date, number, calendar: 'gregory' }));
  assert.ok(preview(restored).includes(number));
});

test('native geolocation denial, unavailability and timeout preserve their distinct reasons', async () => {
  for (const [code, expected, reason] of [
    [1, 'not_allowed', 'unknown'],
    [2, 'unavailable', 'position_unavailable'],
    [3, 'timeout', 'geolocation_timeout'],
  ] as const) {
    let options: unknown;
    const restore = globals({
      isSecureContext: true,
      navigator: {
        geolocation: {
          getCurrentPosition(
            _success: unknown,
            error: (value: unknown) => void,
            configuration: unknown,
          ) {
            options = configuration;
            error({ code });
          },
        },
      },
    });
    try {
      const result = await permissionProbe('geolocation', new AbortController().signal);
      assert.equal(result.status, expected);
      assert.equal(result.reasonCode, reason);
      assert.equal(result.value, undefined);
      assert.deepEqual(options, { enableHighAccuracy: true, timeout: 18000, maximumAge: 0 });
      assert.equal(preview(result), content.task[expected]);
    } finally {
      restore();
    }
  }
});

test('cancelling before any permission probe starts never invokes a browser device or location API', async () => {
  let calls = 0;
  const restore = globals({
    isSecureContext: true,
    navigator: {
      mediaDevices: {
        getUserMedia: async () => {
          calls++;
          throw new Error('unexpected request');
        },
      },
      geolocation: {
        getCurrentPosition() {
          calls++;
        },
      },
    },
  });
  try {
    for (const kind of ['camera', 'microphone', 'geolocation'] as PermissionKind[]) {
      const controller = new AbortController();
      controller.abort();
      const result = await permissionProbe(kind, controller.signal);
      assert.equal(result.status, 'cancelled');
      assert.equal(result.value, undefined);
    }
    assert.equal(calls, 0);
  } finally {
    restore();
  }
});

test('late geolocation success after cancellation never replaces the cancelled observation', async () => {
  let deliver!: (position: unknown) => void;
  const restore = globals({
    isSecureContext: true,
    navigator: {
      geolocation: {
        getCurrentPosition(success: (position: unknown) => void) {
          deliver = success;
        },
      },
    },
  });
  try {
    const controller = new AbortController();
    const pending = permissionProbe('geolocation', controller.signal);
    await Promise.resolve();
    controller.abort();
    const result = await pending;
    deliver({
      coords: { latitude: 50, longitude: 10, accuracy: 0.4, altitude: null },
      timestamp: Date.now(),
    });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(result.status, 'cancelled');
    assert.equal(result.value, undefined);
    assert.ok(
      !compose('geolocation', { geolocation: result }, []).lines.includes(
        content.variants.permissionComplete,
      ),
    );
  } finally {
    restore();
  }
});

test('all three successful permission probes expose only their requested result and redact it on recovery', async () => {
  const constraints: unknown[] = [];
  let stopped = 0;
  const restore = globals({
    isSecureContext: true,
    navigator: {
      mediaDevices: {
        async getUserMedia(input: { video: boolean; audio: boolean }) {
          constraints.push(input);
          return {
            getTracks: () => [
              {
                kind: input.video ? 'video' : 'audio',
                label: 'Fixture device',
                stop() {
                  stopped++;
                },
                getSettings: () => ({
                  ...(input.video
                    ? { width: 640, height: 480 }
                    : { sampleRate: 48000, channelCount: 1 }),
                  deviceId: 'never-keep-this',
                  groupId: 'never-keep-this',
                }),
              },
            ],
          };
        },
      },
      geolocation: {
        getCurrentPosition(success: (value: unknown) => void) {
          success({
            coords: { latitude: 50, longitude: 10, accuracy: 0.4, altitude: null },
            timestamp: 1793836800000,
          });
        },
      },
    },
  });
  try {
    const snapshots = new Set<string>();
    for (const kind of ['camera', 'microphone', 'geolocation'] as PermissionKind[]) {
      const result = await permissionProbe(kind, new AbortController().signal);
      snapshots.add(result.snapshotId);
      assert.equal(result.status, 'ok', kind);
      assert.equal(result.scope, `permission.${kind}`);
      assert.equal(hasUsableValue(result), true);
      assert.doesNotMatch(JSON.stringify(result), /never-keep-this/);
      const saved = redactObservation(result);
      assert.equal(saved.value, undefined);
      assert.equal(saved.reasonCode, 'omitted_on_restore');
      const restored = compose(kind, { [kind]: saved }, []).lines;
      assert.ok(restored.includes(content.variants.permissionRestoredComplete));
      assert.ok(!restored.includes(content.variants.permissionComplete));
      if (kind === 'geolocation') assert.match(preview(result), /估计误差半径 0.4 米/);
      else assert.match(preview(result), /1 条媒体轨道 · 已停止/);
    }
    assert.equal(snapshots.size, 3);
    assert.equal(stopped, 2);
    assert.deepEqual(constraints, [
      { video: true, audio: false },
      { audio: true, video: false },
    ]);
  } finally {
    restore();
  }
});

test('missing permission APIs report unsupported for each explicit experiment without a success claim', async () => {
  const restore = globals({ isSecureContext: true, navigator: {} });
  try {
    for (const kind of ['camera', 'microphone', 'geolocation'] as PermissionKind[]) {
      const result = await permissionProbe(kind, new AbortController().signal);
      assert.equal(result.status, 'unsupported', kind);
      assert.equal(result.value, undefined);
      assert.equal(preview(result), content.task.unsupported);
      assert.ok(
        !compose(kind, { [kind]: result }, []).lines.includes(content.variants.permissionComplete),
      );
    }
  } finally {
    restore();
  }
});

test('the outer geolocation deadline stays a timeout and discards a subsequently delivered position', async (t) => {
  let deliver!: (position: unknown) => void;
  const restore = globals({
    isSecureContext: true,
    navigator: {
      geolocation: {
        getCurrentPosition(success: (position: unknown) => void) {
          deliver = success;
        },
      },
    },
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const pending = permissionProbe('geolocation', new AbortController().signal);
    await Promise.resolve();
    t.mock.timers.tick(22000);
    const result = await pending;
    assert.equal(result.status, 'timeout');
    assert.equal(result.reasonCode, 'permission_timeout');
    deliver({
      coords: { latitude: 50, longitude: 10, accuracy: 0.4, altitude: null },
      timestamp: Date.now(),
    });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(result.value, undefined);
    assert.equal(preview(result), content.task.timeout);
  } finally {
    t.mock.timers.reset();
    restore();
  }
});
