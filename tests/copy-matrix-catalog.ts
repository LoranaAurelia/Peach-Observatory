import type { Observation, ObservationMap } from '../packages/contracts';
import { redactObservation } from '../packages/story/privacy';
import { copyReviewFixtures } from './copy-review-fixtures';

/** Every value below is fictional test input. Public address strings are parser
 * examples only: constructing or reviewing a case never contacts those hosts. */
export const MATRIX_TIME = '2026-11-06T00:00:00.000Z';
const later = '2026-11-06T00:01:00.000Z';
const row = (probeId: string, value: unknown, fields: Partial<Observation> = {}): Observation => ({
  id: `matrix:${probeId}`,
  probeId,
  value,
  status: 'ok',
  scope: 'client_local',
  source: 'fictional copy matrix fixture; no actual measurement',
  observedAt: MATRIX_TIME,
  snapshotId: 'matrix',
  durationMs: 1,
  semantics: 'reported',
  sensitivity: 'ordinary',
  ...fields,
});
const net = (probeId: string, value: unknown, fields: Partial<Observation> = {}) =>
  row(probeId, value, { scope: 'network_observation', sensitivity: 'sensitive', ...fields });
const permission = (
  probeId: 'geolocation' | 'camera' | 'microphone',
  value: unknown,
  fields: Partial<Observation> = {},
) => row(probeId, value, { scope: `permission.${probeId}`, sensitivity: 'sensitive', ...fields });
const media = (
  kind: 'camera' | 'microphone',
  label: string,
  settings: Record<string, unknown>,
  fields: Partial<Observation> = {},
) =>
  permission(
    kind,
    {
      tracksStopped: true,
      tracks: [{ kind: kind === 'camera' ? 'video' : 'audio', label, settings }],
    },
    fields,
  );
const deviceKeys = [
  'ua',
  'platform',
  'uaHints',
  'worker',
  'capabilities',
  'input',
  'viewport',
  'screen',
  'webgl',
  'webgpu',
  'cpu',
  'memory',
];
const localeKeys = ['languages', 'timezone', 'formats', 'preferences'];
const networkKeys = ['network', 'networkRoutes', 'webrtc'];
const permissionKeys = ['geolocation', 'camera', 'microphone', 'permissions'];
const pick = (map: ObservationMap, keys: string[]): ObservationMap =>
  Object.fromEntries(keys.filter((key) => map[key]).map((key) => [key, structuredClone(map[key])]));
const phone = () => pick(copyReviewFixtures.phone.observations, deviceKeys);
const graphics = (renderer: string, vendor = 'Fictional test vendor') =>
  row('webgl', {
    renderer,
    vendor,
    version: 'WebGL 2.0',
    maxTextureSize: 8192,
    maxVertexAttribs: 16,
  });
const desktop = (): ObservationMap => ({
  ...pick(copyReviewFixtures.desktop.observations, deviceKeys),
  screen: row('screen', {
    width: 1920,
    height: 1080,
    availableWidth: 1920,
    availableHeight: 1040,
    colorDepth: 24,
    pixelDepth: 24,
    dpr: 1,
    orientation: 'landscape-primary',
  }),
  webgl: graphics('ANGLE (NVIDIA, NVIDIA GeForce RTX 5080)', 'NVIDIA'),
  cpu: row('cpu', 16),
});
const preferences = (values: Record<string, boolean>) =>
  row('preferences', {
    dark: false,
    reducedMotion: false,
    highContrast: false,
    forcedColors: false,
    p3: false,
    hdr: false,
    ...values,
  });
interface Variant {
  id: string;
  label: string;
  observations: ObservationMap;
}
const variant = (id: string, label: string, observations: ObservationMap): Variant => ({
  id,
  label,
  observations,
});
const deviceVariants: Variant[] = [
  variant('phone', '触控 Android 手机', phone()),
  variant('tablet', '宽视口 Android 平板', {
    ...phone(),
    ua: row(
      'ua',
      'Mozilla/5.0 (Linux; Android 16; Tablet) AppleWebKit/537.36 Chrome/140.0 Safari/537.36',
    ),
    viewport: row('viewport', { width: 800, height: 1280 }),
    screen: row('screen', {
      width: 800,
      height: 1280,
      availableWidth: 800,
      availableHeight: 1280,
      colorDepth: 24,
      pixelDepth: 24,
      dpr: 2,
      orientation: 'portrait-primary',
    }),
    webgl: graphics('Mali-G715', 'Arm'),
  }),
  variant('desktop', '鼠标操作的 Windows 电脑', desktop()),
  variant('desktop-mobile', '桌面声明但移动图形与触控', {
    ...phone(),
    ua: row('ua', 'Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0 Safari/537.36'),
    platform: row('platform', 'Linux x86_64'),
  }),
  variant('software', '桌面环境的软件渲染', {
    ...desktop(),
    webgl: graphics('ANGLE Google SwiftShader'),
  }),
  variant('unknown', '设备字段全部缺失', {}),
  variant('declaration-conflict', '页面、Worker 与设备提示冲突', {
    ...desktop(),
    worker: row('worker', { platform: 'MacIntel' }, { sensitivity: 'identifying' }),
    uaHints: row(
      'uaHints',
      { platform: 'macOS', architecture: 'arm', bitness: '64' },
      { sensitivity: 'identifying' },
    ),
  }),
  variant('gpu-only', '只有图形声明', {
    webgl: graphics('ANGLE (NVIDIA, NVIDIA GeForce RTX 5080)', 'NVIDIA'),
  }),
];
const localeVariants: Variant[] = [
  variant('zh-shanghai', '中文、东八区、深色', {
    languages: row('languages', ['zh-CN', 'zh']),
    timezone: row('timezone', 'Asia/Shanghai'),
    preferences: preferences({ dark: true, reducedMotion: false }),
  }),
  variant('zh-brisbane', '中文、澳大利亚时区、减少动态', {
    languages: row('languages', ['zh-CN']),
    timezone: row('timezone', 'Australia/Brisbane'),
    preferences: preferences({ dark: false, reducedMotion: true }),
  }),
  variant('en-newyork', '英语、纽约时区', {
    languages: row('languages', ['en-US', 'en']),
    timezone: row('timezone', 'America/New_York'),
    preferences: preferences({ dark: false, reducedMotion: false }),
  }),
  variant('en-shanghai', '英语、东八区、广色域', {
    languages: row('languages', ['en-US']),
    timezone: row('timezone', 'Asia/Shanghai'),
    preferences: preferences({ dark: true, reducedMotion: false, p3: true, hdr: true }),
  }),
  variant('timezone-only', '只有时区', { timezone: row('timezone', 'Asia/Shanghai') }),
  variant('language-only', '只有中文偏好', { languages: row('languages', ['zh-CN']) }),
  variant('missing', '语言、时区与显示偏好均缺失', {}),
];
const http = (geo: Record<string, unknown> = { status: 'unavailable' }) =>
  net('network', { ip: '8.8.8.8', family: 4, geo });
const australianGeo = () => ({
  status: 'ok',
  source: 'local MMDB',
  queriedAt: MATRIX_TIME,
  country: 'AU',
  timezone: 'Australia/Sydney',
  latitude: -33.87,
  longitude: 151.21,
  accuracyRadiusKm: 50,
});
const echo = (providerId: string, address: string, time = MATRIX_TIME) => ({
  providerId,
  address,
  family: address.includes(':') ? 6 : 4,
  status: 'ok',
  observedAt: time,
  durationMs: 1,
});
const rtc = (address: string, time = MATRIX_TIME) =>
  net(
    'webrtc',
    {
      publicCandidates: [
        { address, family: address.includes(':') ? 6 : 4, type: 'srflx', protocol: 'udp' },
      ],
      hiddenCandidates: { private: 0, mdns: 0 },
      gathering: 'complete',
      stunConfigured: true,
    },
    { observedAt: time },
  );
const routes = (...results: ReturnType<typeof echo>[]) => net('networkRoutes', { results });
const networkVariants: Variant[] = [
  variant('no-consent', '未同意网络观察', {}),
  variant('failed', '网络观察失败', {
    network: net('network', undefined, { status: 'error', reasonCode: 'network_error' }),
  }),
  variant('no-geography', '有公网来源但无地理资料', { network: http() }),
  variant('private-ingress', '只看到私网反代入口', {
    network: net('network', { ip: '127.0.0.1', family: 4 }),
  }),
  variant('same-exit', 'HTTP、STUN、区域请求同出口', {
    network: http(australianGeo()),
    webrtc: rtc('8.8.8.8'),
    networkRoutes: routes(echo('route-cn', '8.8.8.8'), echo('route-sg', '8.8.8.8')),
  }),
  variant('domestic-split', '大陆与海外同协议族出口不同', {
    network: http(australianGeo()),
    networkRoutes: routes(echo('route-cn', '1.1.1.1'), echo('route-sg', '8.8.8.8')),
  }),
  variant('rtc-difference', 'HTTP 与 STUN 同协议族出口不同', {
    network: http(australianGeo()),
    webrtc: rtc('1.1.1.1'),
  }),
  variant('dual-stack', '只有 IPv4 与 IPv6 差别', {
    network: http(australianGeo()),
    webrtc: rtc('2606:4700:4700::1111'),
    networkRoutes: routes(echo('echo-v4', '8.8.8.8'), echo('echo-v6', '2606:4700:4700::1111')),
  }),
  variant('geo-conflict', '相同出口的国家与时区标注冲突', {
    network: net('network', {
      ip: '8.8.8.8',
      family: 4,
      geo: australianGeo(),
      intelligence: [
        {
          provider: 'ipquery',
          status: 'ok',
          queriedAt: MATRIX_TIME,
          ip: '8.8.8.8',
          family: 4,
          country: 'CN',
          timezone: 'Asia/Shanghai',
        },
      ],
    }),
  }),
  variant('timezone-only', '出口资料只有时区', {
    network: http({
      status: 'ok',
      source: 'local MMDB',
      queriedAt: MATRIX_TIME,
      timezone: 'Australia/Sydney',
    }),
  }),
  variant('stale-routes', '区域与 STUN 记录已超出比较时间窗', {
    network: http(australianGeo()),
    webrtc: rtc('1.1.1.1', later),
    networkRoutes: routes(echo('route-cn', '1.1.1.1', later), echo('route-sg', '8.8.8.8')),
  }),
  variant('provider-labels', '来源明确的 ASN 与代理机房标签', {
    network: net('network', {
      ip: '8.8.8.8',
      family: 4,
      intelligence: [
        {
          provider: 'ipquery',
          status: 'ok',
          queriedAt: MATRIX_TIME,
          ip: '8.8.8.8',
          family: 4,
          country: 'AU',
          timezone: 'Australia/Sydney',
          asn: 64501,
          isp: 'Fictional Test ISP',
          organization: 'Fictional Test Network',
          isVpn: true,
          isDatacenter: true,
          isMobile: false,
          riskScore: 75,
        },
      ],
    }),
  }),
];
const permissionVariants: Variant[] = [
  variant('none', '三项权限均未尝试', {}),
  variant(
    'denied',
    '三项权限均未放行',
    Object.fromEntries(
      ['geolocation', 'camera', 'microphone'].map((kind) => [
        kind,
        permission(kind as 'geolocation' | 'camera' | 'microphone', undefined, {
          status: 'not_allowed',
          reasonCode: 'NotAllowedError',
        }),
      ]),
    ),
  ),
  variant(
    'timeout',
    '三项权限均等待超时',
    Object.fromEntries(
      ['geolocation', 'camera', 'microphone'].map((kind) => [
        kind,
        permission(kind as 'geolocation' | 'camera' | 'microphone', undefined, {
          status: 'timeout',
          reasonCode: 'timeout',
        }),
      ]),
    ),
  ),
  variant('geo-fine', '精度较小的浏览器定位', {
    geolocation: permission('geolocation', { latitude: 31.23, longitude: 121.47, accuracy: 18 }),
  }),
  variant('geo-coarse', '只有较粗浏览器定位', {
    geolocation: permission('geolocation', {
      latitude: 31.23,
      longitude: 121.47,
      accuracy: 150000,
    }),
  }),
  variant('camera-front', '面向使用者的视频轨道', {
    camera: media('camera', 'Fictional front camera', {
      facingMode: 'user',
      width: 1280,
      height: 720,
      frameRate: 30,
    }),
  }),
  variant('camera-rear', '朝外的竖向视频轨道', {
    camera: media('camera', 'Fictional rear camera', {
      facingMode: 'environment',
      width: 720,
      height: 1280,
      frameRate: 30,
    }),
  }),
  variant('camera-virtual', '虚拟摄像头声明', {
    camera: media('camera', 'OBS Virtual Camera', { width: 1920, height: 1080, frameRate: 60 }),
  }),
  variant('microphone', '蓝牙单声道输入与语音处理', {
    microphone: media('microphone', 'Fictional Bluetooth headset', {
      channelCount: 1,
      sampleRate: 48000,
      echoCancellation: true,
      noiseSuppression: true,
    }),
  }),
  variant('partial', '部分参数及相互不同的权限结果', {
    camera: media('camera', '', { width: 640 }, { status: 'partial' }),
    microphone: permission('microphone', undefined, {
      status: 'not_allowed',
      reasonCode: 'NotAllowedError',
    }),
    geolocation: permission('geolocation', undefined, {
      status: 'unsupported',
      reasonCode: 'unsupported',
    }),
  }),
];

export const copyMatrixCatalog = {
  device: deviceVariants,
  locale: localeVariants,
  network: networkVariants,
  permission: permissionVariants,
  retention: [
    { id: 'live', label: '当前页面完整证据' },
    { id: 'redacted', label: '敏感值省略后的恢复证据' },
  ],
};
export type MatrixAxes = {
  device: string;
  locale: string;
  network: string;
  permission: string;
  retention: string;
};
export const MATRIX_AXIS_NAMES = [
  'device',
  'locale',
  'network',
  'permission',
  'retention',
] as const;
const overwrittenKeys = new Set([...deviceKeys, ...localeKeys, ...networkKeys, ...permissionKeys]);
const base = Object.fromEntries(
  Object.entries(copyReviewFixtures.phone.observations).filter(
    ([key]) => !overwrittenKeys.has(key),
  ),
);

export function matrixCaseId(axes: MatrixAxes): string {
  return MATRIX_AXIS_NAMES.map((axis) => axes[axis]).join('__');
}
export function matrixSeed(id: string): number {
  let result = 0;
  for (const char of id) result = (Math.imul(result, 31) + char.charCodeAt(0)) >>> 0;
  return result;
}
export function createCopyMatrixCase(axes: MatrixAxes) {
  const originals: ObservationMap = structuredClone(base);
  const labels: Record<string, string> = {};
  for (const axis of MATRIX_AXIS_NAMES) {
    const item = copyMatrixCatalog[axis].find((candidate) => candidate.id === axes[axis]);
    if (!item) throw new Error(`Unknown ${axis} variant: ${axes[axis]}`);
    labels[axis] = item.label;
    if ('observations' in item) Object.assign(originals, structuredClone(item.observations));
  }
  // Keep deliberate stale timestamps, but align all ordinary fixtures and IDs.
  for (const [key, value] of Object.entries(originals)) {
    value.id = `matrix:${key}`;
    value.snapshotId = 'matrix';
    value.source = 'fictional copy matrix fixture; no actual measurement';
    if (value.observedAt !== later) value.observedAt = MATRIX_TIME;
  }
  const observations =
    axes.retention === 'redacted'
      ? Object.fromEntries(
          Object.entries(originals).map(([key, value]) => [key, redactObservation(value)]),
        )
      : structuredClone(originals);
  const id = matrixCaseId(axes);
  return { id, axes: { ...axes }, labels, seed: matrixSeed(id), originals, observations };
}
export function copyMatrixCaseById(id: string) {
  if (id.startsWith('edge__')) return createSupplementalCopyCase(id);
  const parts = id.split('__');
  if (parts.length !== MATRIX_AXIS_NAMES.length)
    throw new Error('A case ID must contain all five axis IDs separated by __');
  return createCopyMatrixCase(
    Object.fromEntries(MATRIX_AXIS_NAMES.map((axis, index) => [axis, parts[index]])) as MatrixAxes,
  );
}
export function* copyMatrixCases() {
  for (const device of copyMatrixCatalog.device)
    for (const locale of copyMatrixCatalog.locale)
      for (const network of copyMatrixCatalog.network)
        for (const permission of copyMatrixCatalog.permission)
          for (const retention of copyMatrixCatalog.retention)
            yield createCopyMatrixCase({
              device: device.id,
              locale: locale.id,
              network: network.id,
              permission: permission.id,
              retention: retention.id,
            });
}
export const MATRIX_CASE_COUNT = MATRIX_AXIS_NAMES.reduce(
  (count, axis) => count * copyMatrixCatalog[axis].length,
  1,
);

interface SupplementalVariant {
  id: string;
  label: string;
  axes?: Partial<MatrixAxes>;
  observations: ObservationMap;
  expectedFindings?: string[];
  absentFindings?: string[];
  expectedClaims?: string[];
  expectedAdvertisingTags?: string[];
}
/** Directed boundaries omitted from the main product, not extra Cartesian axes. */
const cityPosition = (accuracy: number | undefined, overrides: Record<string, unknown> = {}) => ({
  latitude: 31.23,
  longitude: 121.47,
  ...(accuracy === undefined ? {} : { accuracy }),
  place: {
    status: 'ok',
    provider: 'BigDataCloud',
    latitude: 31.23,
    longitude: 121.47,
    country: '中国',
    region: '上海市',
    city: '上海市',
    locality: '黄浦区',
    administrative: [{ name: '黄浦区', level: 6 }],
    queryStarted: true,
    ...overrides,
  },
});

export const supplementalCopyCatalog: SupplementalVariant[] = [
  ...(
    [
      ['geo-place-fine', '定位结果有城市与区县，误差18米', cityPosition(18)],
      ['geo-place-coarse', '坐标对应区县但定位误差150公里', cityPosition(150000)],
      ['geo-place-no-accuracy', '地名已返回但缺少误差估计', cityPosition(undefined)],
      [
        'geo-place-source-mismatch',
        '地名对应另一组坐标，不能归给当前定位',
        cityPosition(18, { latitude: -33.86, longitude: 151.21 }),
      ],
      [
        'geo-place-failed',
        '地名查询失败，仍展示真实设备坐标',
        cityPosition(18, { status: 'error' }),
      ],
      ['geo-place-timeout', '地名查询超时，不能补成成功', cityPosition(18, { status: 'timeout' })],
      [
        'geo-place-skipped',
        '只选择本页坐标，没有联系提供商',
        cityPosition(18, { status: 'skipped', queryStarted: false }),
      ],
    ] as const
  ).map(([id, label, value]) => ({
    id: `edge__${id}`,
    label,
    observations: { geolocation: permission('geolocation', value) },
  })),
  {
    id: 'edge__geo-place-redacted',
    label: '定位地名和坐标都不进入恢复记录',
    axes: { retention: 'redacted' },
    observations: { geolocation: permission('geolocation', cityPosition(18)) },
  },
  {
    id: 'edge__hints-only-conflict',
    label: 'Worker缺失时页面与设备提示仍有系统冲突',
    axes: { device: 'unknown' },
    observations: {
      ua: row('ua', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0.0.0'),
      uaHints: row('uaHints', { platform: 'Android' }, { sensitivity: 'identifying' }),
    },
    absentFindings: ['noConflict', 'insufficientEvidence'],
  },
  {
    id: 'edge__orphaned-geography',
    label: '有地理标签却没有可关联的公网出口地址',
    observations: {
      network: net('network', {
        family: 4,
        geo: {
          status: 'ok',
          source: 'local MMDB',
          queriedAt: MATRIX_TIME,
          country: 'AU',
          timezone: 'Australia/Sydney',
        },
      }),
    },
    absentFindings: ['networkLocale', 'networkTimezone', 'networkGeoConflict'],
  },
  {
    id: 'edge__canvas-varies',
    label: '同一次画布实验产生不同摘要',
    observations: {
      canvas: row(
        'canvas',
        { first: 'fictional-first', second: 'fictional-second' },
        { sensitivity: 'sensitive' },
      ),
    },
    expectedFindings: ['canvasVaries'],
  },
  {
    id: 'edge__connection-class',
    label: '网络性能档位不能当成接入制式',
    observations: {
      connection: row('connection', {
        effectiveType: '4g',
        downlink: 10,
        rtt: 50,
        saveData: false,
      }),
    },
    expectedFindings: ['networkClass'],
  },
  {
    id: 'edge__rtc-fork',
    label: 'STUN 同时看到 HTTP 出口和另一个出口',
    axes: { network: 'no-geography' },
    observations: {
      webrtc: net('webrtc', {
        publicCandidates: ['8.8.8.8', '1.1.1.1'].map((address) => ({
          address,
          family: 4,
          type: 'srflx',
          protocol: 'udp',
        })),
        hiddenCandidates: { private: 0, mdns: 0 },
        gathering: 'complete',
        stunConfigured: true,
      }),
    },
    expectedFindings: ['publicRouteFork'],
  },
  {
    id: 'edge__provider-mobile',
    label: '公共数据库的移动网络标记',
    observations: {
      network: net('network', {
        ip: '8.8.8.8',
        family: 4,
        intelligence: [
          {
            provider: 'ipquery',
            status: 'ok',
            queriedAt: MATRIX_TIME,
            ip: '8.8.8.8',
            family: 4,
            country: 'AU',
            isMobile: true,
          },
        ],
      }),
    },
    expectedFindings: ['providerMobileSignal'],
  },
  {
    id: 'edge__regional-global-split',
    label: '非中国大陆入口之间出现出口差异',
    axes: { network: 'no-geography' },
    observations: {
      networkRoutes: routes(echo('route-sg', '1.1.1.1'), echo('route-us', '8.8.8.8')),
    },
    expectedClaims: ['regionalRoutesDiffer'],
  },
  {
    id: 'edge__location-overlap',
    label: '设备坐标与 IP 地理误差范围重叠',
    axes: { network: 'same-exit' },
    observations: {
      geolocation: permission('geolocation', { latitude: -33.87, longitude: 151.21, accuracy: 18 }),
    },
    expectedFindings: ['locationComparison'],
    expectedClaims: ['locationComparisonUnknown'],
  },
  {
    id: 'edge__desktop-basic',
    label: '普通桌面图形环境不触发高预算标签',
    axes: { device: 'desktop' },
    observations: { webgl: graphics('ANGLE (Intel, Intel UHD Graphics 620)', 'Intel') },
    expectedAdvertisingTags: ['pc'],
  },
];

function createSupplementalCopyCase(id: string): ReturnType<typeof createCopyMatrixCase> {
  const variant = supplementalCopyCatalog.find((entry) => entry.id === id);
  if (!variant) throw new Error(`Unknown supplemental case: ${id}`);
  const item = createCopyMatrixCase({
    device: 'phone',
    locale: 'zh-shanghai',
    network: 'no-consent',
    permission: 'none',
    retention: 'live',
    ...variant.axes,
  });
  Object.assign(item.originals, structuredClone(variant.observations));
  return {
    ...item,
    id,
    labels: { ...item.labels, supplemental: variant.label },
    seed: matrixSeed(id),
    observations:
      item.axes.retention === 'redacted'
        ? Object.fromEntries(
            Object.entries(item.originals).map(([key, value]) => [key, redactObservation(value)]),
          )
        : structuredClone(item.originals),
  };
}

export function* supplementalCopyCases() {
  for (const variant of supplementalCopyCatalog) yield createSupplementalCopyCase(variant.id);
}
