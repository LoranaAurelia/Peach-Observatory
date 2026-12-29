import { guessCopy } from '../packages/story/guess-feedback';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newId, type Observation, type ObservationMap, type Session } from '../packages/contracts';
import { permissionAnalysis } from '../packages/story/permission-analysis';
import { compose, isReadableNarration, summarizeForAi } from '../packages/story/composer';
import { checkpointSession, shareReport } from '../packages/story/privacy';
import { content } from '../packages/story/content';
import { RULE_VERSION } from '../packages/rules';

function row(kind: string, value: unknown, fields: Partial<Observation> = {}): Observation {
  return {
    id: newId(),
    probeId: kind,
    scope: `permission.${kind}` as Observation['scope'],
    status: 'ok',
    value,
    source: 'permission fixture',
    observedAt: '2026-11-06T00:00:00.000Z',
    snapshotId: newId(),
    durationMs: 1,
    semantics: 'reported',
    sensitivity: 'sensitive',
    ...fields,
  };
}
function media(kind: 'camera' | 'microphone', settings: unknown): Observation {
  return row(kind, {
    tracks: [
      { kind: kind === 'camera' ? 'video' : 'audio', label: 'PRIVATE_TRACK_LABEL', settings },
    ],
    tracksStopped: true,
  });
}
function prose(kind: string, observation: Observation) {
  return permissionAnalysis(kind, { [kind]: observation }).join('\n');
}
function fixture(observations: ObservationMap): Session {
  const createdAt = Date.now();
  return {
    id: newId(),
    epoch: 1,
    createdAt,
    expiresAt: createdAt + 60000,
    stage: 'review',
    localIndex: 4,
    mode: 'standard',
    history: [],
    observations,
    findings: [],
    checkpointEnabled: true,
    networkConsent: false,
    aiEverSent: false,
    contentVersion: content.boot.version,
    ruleVersion: RULE_VERSION,
    cleanup: [],
    closed: false,
    seed: 1,
    viewport: { following: true },
  };
}

test('location interpretation directly displays coordinates and reported accuracy without inventing an address', () => {
  const position = row('geolocation', {
    latitude: 31.23456789,
    longitude: 121.98765432,
    accuracy: 18.75,
  });
  const text = prose('geolocation', position);
  assert.match(text, /一栋建筑周边/);
  assert.match(text, /18\.75 米/);
  assert.match(guessCopy.topics.location.lines.join(''), /误差半径本身也只是估计/);
  assert.match(text, /纬度 31\.234568、经度 121\.987654/);
  assert.doesNotMatch(text, /你住在|你在上海|已确定|精确到门牌/);
  for (const [accuracy, scale] of [
    [150, '一小段街道'],
    [1500, '一个街区到片区'],
    [15000, '一片城区'],
    [150000, '一大片地方'],
  ] as const)
    assert.match(
      prose('geolocation', row('geolocation', { latitude: 0, longitude: 0, accuracy })),
      new RegExp(scale),
    );
});

test('missing, zero and malformed accuracy never become zero-error precise location claims', () => {
  for (const accuracy of [undefined, 0, -1, NaN, Infinity, '15', {}, 100_000_000]) {
    const text = prose('geolocation', row('geolocation', { latitude: 0, longitude: 0, accuracy }));
    assert.match(text, /没有给出可用的误差估计/);
    assert.doesNotMatch(text, /一栋建筑周边|误差约|NaN|Infinity|\[object Object\]/);
  }
  assert.match(
    prose('geolocation', row('geolocation', { latitude: 0, longitude: 0, accuracy: 0.0001 })),
    /小于 0\.01 米/,
  );
});

test('camera interpretation combines facing direction and negotiated dimensions without identifying the physical device', () => {
  const camera = media('camera', {
    facingMode: 'user',
    width: 1280,
    height: 720,
    frameRate: 29.97,
  });
  const text = prose('camera', camera);
  assert.match(text, /咱猜这颗镜头朝着你/);
  assert.match(text, /1280 × 720 像素，横向/);
  assert.match(text, /每秒 29\.97 帧/);
  assert.match(guessCopy.topics.camera.lines.join(''), /不是相机最高规格/);
  assert.match(text, /没有录制或识别画面/);
  assert.doesNotMatch(text, /PRIVATE_TRACK_LABEL|手机型号|咱看到了你|目标帧率/);
  assert.match(
    prose('camera', media('camera', { facingMode: 'environment', width: 720, height: 1280 })),
    /后置镜头/,
  );
  assert.match(
    prose('camera', media('camera', { facingMode: 'environment', width: 720, height: 1280 })),
    /竖向/,
  );
});

test('partial camera settings use complete prose and do not fill missing dimensions or unsupported direction', () => {
  const text = prose(
    'camera',
    media('camera', { width: 640, height: Infinity, frameRate: -1, facingMode: 'mystery' }),
  );
  assert.match(text, /没提供镜头朝向/);
  assert.match(text, /宽度 640 像素/);
  assert.doesNotMatch(text, /Infinity|NaN|mystery|640 ×|目标帧率/);
  assert.match(prose('camera', media('camera', {})), /没有读到完整的分辨率和帧率/);
  const rateOnly = prose('camera', media('camera', { frameRate: 0.004 }));
  assert.match(rateOnly, /浏览器报的帧率约为每秒 0\.004 帧/);
  assert.doesNotMatch(rateOnly, /确认流畅|实测流畅/);
});

test('microphone interpretation identifies a voice-oriented configuration from combined reported settings', () => {
  const text = prose(
    'microphone',
    media('microphone', {
      sampleRate: 48000,
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
    }),
  );
  assert.match(text, /咱猜.*主要是给语音通话用的/);
  assert.match(text, /单声道/);
  assert.match(text, /回声消除开着，降噪开着/);
  assert.match(text, /48000 Hz/);
  assert.match(text, /没有录音或识别声音/);
  assert.doesNotMatch(text, /听到了|PRIVATE_TRACK_LABEL|你的声音|性别|年龄/);
  const stereo = prose(
    'microphone',
    media('microphone', { channelCount: 2, echoCancellation: false, noiseSuppression: false }),
  );
  assert.match(stereo, /两个声道/);
  assert.doesNotMatch(stereo, /咱猜.*主要是给语音通话用的/);
  assert.match(stereo, /回声消除关着，降噪关着/);
  assert.doesNotMatch(stereo, /声音会先经过|能收到立体声|回声消除开着|降噪开着/);
  const unknown = prose('microphone', media('microphone', {}));
  assert.match(unknown, /音频输入接通了/);
  assert.doesNotMatch(unknown, /麦克风打开过了|听到了/);
});

test('an explicit virtual camera label outranks an apparent physical facing direction without copying the label', () => {
  const camera = media('camera', { facingMode: 'user', width: 1280, height: 720 });
  (camera.value as { tracks: Array<{ label: string }> }).tracks[0].label =
    'OBS Virtual Camera PRIVATE_PERSONAL_LABEL';
  const text = prose('camera', camera);
  assert.match(text, /咱猜你选的是虚拟摄像头.*视频应该由软件提供给网页/);
  assert.doesNotMatch(text, /打开的是朝向自己的那颗镜头|PRIVATE_PERSONAL_LABEL|OBS Virtual Camera/);
  assert.match(guessCopy.topics.camera.lines.join(''), /驱动改写/);
});

test('phone camera inference uses timely compatible local evidence and drops it for stale or mismatched snapshots', () => {
  const camera = media('camera', { facingMode: 'environment' });
  const observations = {
    camera,
    ua: row('ua', 'Mozilla Android Mobile', { scope: 'client_local', snapshotId: 'local' }),
    input: row(
      'input',
      { touchPoints: 5, coarse: true },
      { scope: 'client_local', snapshotId: 'local' },
    ),
  };
  assert.match(permissionAnalysis('camera', observations).join('\n'), /应该是手机后置镜头/);
  observations.ua.snapshotId = 'different';
  assert.doesNotMatch(permissionAnalysis('camera', observations).join('\n'), /应该是手机后置镜头/);
  observations.ua.snapshotId = 'local';
  camera.observedAt = '2026-11-06T02:00:00.000Z';
  assert.doesNotMatch(permissionAnalysis('camera', observations).join('\n'), /应该是手机后置镜头/);
});

test('microphone path interpretations require explicit label markers and do not infer the speaker or content', () => {
  for (const [label, expected] of [
    ['CABLE Output PRIVATE_LABEL', /先经过了软件/],
    ['USB PnP Microphone PRIVATE_LABEL', /名称里写着 USB.*通过 USB 接入的音频设备/],
    ['Bluetooth Microphone PRIVATE_LABEL', /名称里写着蓝牙.*应该是蓝牙音频设备/],
    ['Headset PRIVATE_LABEL', /咱猜你选的是耳麦输入/],
  ] as const) {
    const microphone = media('microphone', { channelCount: 1, sampleRate: 48000 });
    (microphone.value as { tracks: Array<{ label: string }> }).tracks[0].label = label;
    const text = prose('microphone', microphone);
    assert.match(text, expected);
    assert.doesNotMatch(text, /PRIVATE_LABEL|你正在说|听到了|你的年龄|你的性别/);
  }
  assert.doesNotMatch(
    prose('microphone', media('microphone', { channelCount: 1 })),
    /蓝牙音频设备|USB 接入的音频设备|先经过了软件|耳麦输入/,
  );
});

test('derived virtual-device conclusions disappear from persisted and shared permission narratives', () => {
  const camera = media('camera', { facingMode: 'user' });
  (camera.value as { tracks: Array<{ label: string }> }).tracks[0].label =
    'OBS Virtual Camera PRIVATE_LABEL';
  const session = fixture({ camera });
  session.history = [compose('camera', session.observations, [])];
  assert.match(session.history[0].lines.join('\n'), /咱猜你选的是虚拟摄像头/);
  for (const result of [checkpointSession(session), shareReport(session)])
    assert.doesNotMatch(
      JSON.stringify(result),
      /咱猜你选的是虚拟摄像头|OBS Virtual Camera|PRIVATE_LABEL/,
    );
});

test('permission interpretation cannot claim results from missing, failed, redacted or still-running records', () => {
  const valid = media('camera', { width: 640, height: 480 });
  for (const fields of [
    { status: 'not_allowed' },
    { reasonCode: 'omitted_on_restore' },
    { value: undefined },
    {
      value: {
        tracks: [{ kind: 'video', settings: { width: 640, height: 480 } }],
        tracksStopped: false,
      },
    },
  ] as Partial<Observation>[])
    assert.deepEqual(permissionAnalysis('camera', { camera: { ...valid, ...fields } }), []);
  assert.deepEqual(permissionAnalysis('camera', {}), []);
  assert.deepEqual(permissionAnalysis('summary', { camera: valid }), []);
});

test('all permission analysis branches remain readable natural text with no empty or placeholder lines', () => {
  const samples: Array<[string, Observation]> = [
    ['geolocation', row('geolocation', { latitude: 0, longitude: 0 })],
    ['geolocation', row('geolocation', { latitude: -30, longitude: 150, accuracy: 250 })],
    ...[
      {},
      { width: 640 },
      { height: 480 },
      { frameRate: 15 },
      { width: 512, height: 512 },
      { facingMode: 'left' },
      { facingMode: 'right' },
    ].map((settings) => ['camera', media('camera', settings)] as [string, Observation]),
    ...[
      {},
      { sampleRate: 44100 },
      { channelCount: 1 },
      { channelCount: 2 },
      { channelCount: 8 },
      { echoCancellation: true },
      { channelCount: 1, noiseSuppression: true },
    ].map((settings) => ['microphone', media('microphone', settings)] as [string, Observation]),
  ];
  for (const [kind, observation] of samples)
    for (const line of permissionAnalysis(kind, { [kind]: observation })) {
      assert.ok(isReadableNarration(line), `${kind}: ${line}`);
      assert.doesNotMatch(line, /\{[^{}]*\}|undefined|NaN|Infinity|\[object Object\]/);
    }
});

test('checkpoint and export remove sensitive derived permission and network narrative while keeping the live report unchanged', () => {
  const observations = {
    geolocation: row('geolocation', {
      latitude: 31.23456789,
      longitude: 121.98765432,
      accuracy: 17.43,
    }),
    camera: media('camera', { width: 1234, height: 567, frameRate: 23.45, facingMode: 'user' }),
    microphone: media('microphone', { sampleRate: 44123, channelCount: 1, echoCancellation: true }),
    network: row(
      'network',
      {
        ip: '203.0.113.217',
        family: 4,
        geo: { status: 'ok', country: 'AU', timezone: 'Australia/Sydney' },
      },
      { scope: 'network_observation' },
    ),
  };
  const session = fixture(observations);
  session.history = (['geolocation', 'camera', 'microphone', 'network', 'summary'] as const).map(
    (scene) => compose(scene, observations, []),
  );
  // Simulate prose written before a migration too: persistence must regenerate it.
  session.history
    .at(-1)!
    .lines.push(
      '旧总结：PRIVATE_TRACK_LABEL / 31.23456789 / 1234 / 44123 / 203.0.113.217 / Australia/Sydney',
    );
  const before = structuredClone(session);
  const checkpoint = checkpointSession(session);
  for (const output of [checkpoint, shareReport(session)]) {
    const serialized = JSON.stringify(output);
    for (const marker of [
      'PRIVATE_TRACK_LABEL',
      '31.23456789',
      '121.98765432',
      '17.43',
      '1234 × 567',
      '44123 Hz',
      '203.0.113.217',
      'Australia/Sydney',
    ])
      assert.ok(!serialized.includes(marker), `sensitive derived text survived: ${marker}`);
    for (const observation of Object.values(output.observations))
      assert.equal(observation.value, undefined);
    for (const kind of ['geolocation', 'camera', 'microphone'])
      assert.match(
        output.history.find((block) => block.scene === kind)!.lines.join(''),
        /敏感原值没存下来/,
      );
  }
  assert.deepEqual(session, before);
  assert.deepEqual(
    checkpoint.history.map((block) => [block.id, block.snapshotId]),
    session.history.map((block) => [block.id, block.snapshotId]),
  );
  assert.deepEqual(
    summarizeForAi(observations, [], 'permissions', ['permissions_summary'], 'test').facts,
    [{ id: 'permissionSummary', value: { geolocation: 'ok', camera: 'ok', microphone: 'ok' } }],
  );
});
