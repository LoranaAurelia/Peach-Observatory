import type { Observation, ObservationMap } from '../packages/contracts';
import { redactObservation } from '../packages/story/privacy';

// Synthetic cases for editorial review; these do not run probes or make requests.
const at = '2026-11-06T00:00:00.000Z';
const row = (probeId: string, value: unknown, fields: Partial<Observation> = {}): Observation => ({
  id: `review:${probeId}`,
  probeId,
  value,
  status: 'ok',
  scope: 'client_local',
  source: 'synthetic editorial fixture',
  observedAt: at,
  snapshotId: 'review',
  durationMs: 1,
  semantics: 'reported',
  sensitivity: 'ordinary',
  ...fields,
});
const network = (value: unknown) =>
  row('network', value, { scope: 'network_observation', sensitivity: 'sensitive' });
const media = (kind: 'camera' | 'microphone', label: string, settings: Record<string, unknown>) =>
  row(
    kind,
    {
      tracksStopped: true,
      tracks: [{ kind: kind === 'camera' ? 'video' : 'audio', label, settings }],
    },
    { scope: `permission.${kind}`, sensitivity: 'sensitive' },
  );

function phone(): ObservationMap {
  return {
    ua: row(
      'ua',
      'Mozilla/5.0 (Linux; Android 16; K) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36',
    ),
    platform: row('platform', 'Linux armv8l'),
    input: row('input', { touchPoints: 5, coarse: true, fine: false, hover: false }),
    viewport: row('viewport', { width: 408, height: 786 }),
    screen: row('screen', {
      width: 408,
      height: 900,
      availableWidth: 408,
      availableHeight: 900,
      colorDepth: 24,
      pixelDepth: 24,
      dpr: 3,
      orientation: 'portrait-primary',
    }),
    webgl: row('webgl', {
      renderer: 'Adreno (TM) 740',
      vendor: 'Qualcomm',
      version: 'WebGL 2.0',
      maxTextureSize: 8192,
      maxVertexAttribs: 16,
    }),
    cpu: row('cpu', 8),
    memory: row('memory', 8),
    languages: row('languages', ['zh-CN', 'zh']),
    timezone: row('timezone', 'Asia/Shanghai'),
    preferences: row('preferences', { dark: true, reducedMotion: false }),
    canvas: row(
      'canvas',
      { first: 'synthetic-same', second: 'synthetic-same' },
      { sensitivity: 'sensitive' },
    ),
    privacy: row('privacy', { gpc: true, cookieEnabled: true, dnt: null }),
  };
}

function routedPhone(): ObservationMap {
  return {
    ...phone(),
    network: network({
      ip: '8.8.8.8',
      family: 4,
      geo: {
        status: 'ok',
        source: 'local MMDB',
        queriedAt: at,
        country: 'AU',
        timezone: 'Australia/Sydney',
        latitude: -33.87,
        longitude: 151.21,
        accuracyRadiusKm: 50,
      },
      intelligence: [
        {
          provider: 'ipquery',
          status: 'ok',
          queriedAt: at,
          ip: '8.8.8.8',
          family: 4,
          country: 'AU',
          timezone: 'Australia/Sydney',
          asn: 15169,
          organization: 'Synthetic Network',
          isp: 'Synthetic ISP',
          isDatacenter: true,
          isVpn: true,
          riskScore: 75,
        },
      ],
    }),
    networkRoutes: row(
      'networkRoutes',
      {
        results: [
          {
            providerId: 'route-cn',
            address: '1.1.1.1',
            family: 4,
            status: 'ok',
            observedAt: at,
            durationMs: 1,
          },
          {
            providerId: 'route-sg',
            address: '8.8.8.8',
            family: 4,
            status: 'ok',
            observedAt: at,
            durationMs: 1,
          },
        ],
      },
      { scope: 'network_observation', sensitivity: 'sensitive' },
    ),
    webrtc: row(
      'webrtc',
      {
        publicCandidates: [{ address: '1.1.1.1', family: 4, type: 'srflx', protocol: 'udp' }],
        hiddenCandidates: { private: 0, mdns: 0 },
        gathering: 'complete',
        stunConfigured: true,
      },
      { scope: 'network_observation', sensitivity: 'sensitive' },
    ),
    geolocation: row(
      'geolocation',
      { latitude: 31.23, longitude: 121.47, accuracy: 18 },
      { scope: 'permission.geolocation', sensitivity: 'sensitive' },
    ),
    camera: media('camera', 'Synthetic front camera', {
      facingMode: 'user',
      width: 1280,
      height: 720,
      frameRate: 30,
    }),
    microphone: media('microphone', 'Synthetic Bluetooth headset', {
      channelCount: 1,
      sampleRate: 48000,
      echoCancellation: true,
      noiseSuppression: true,
    }),
  };
}

const desktop = phone();
desktop.ua = row('ua', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0.0.0 Edg/140.0.0.0');
desktop.platform = row('platform', 'Win32');
desktop.input = row('input', { touchPoints: 0, coarse: false, fine: true, hover: true });
desktop.viewport = row('viewport', { width: 1440, height: 900 });
desktop.webgl = row('webgl', {
  renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 5080)',
  vendor: 'NVIDIA',
});
desktop.camera = media('camera', 'OBS Virtual Camera', {
  width: 1920,
  height: 1080,
  frameRate: 60,
});
desktop.microphone = media('microphone', 'USB Audio Device', {
  channelCount: 2,
  sampleRate: 48000,
  echoCancellation: false,
  noiseSuppression: false,
});

const software = structuredClone(desktop);
software.webgl = row('webgl', { renderer: 'ANGLE Google SwiftShader' });
software.camera = row('camera', undefined, {
  scope: 'permission.camera',
  sensitivity: 'sensitive',
  status: 'not_allowed',
  reasonCode: 'NotAllowedError',
});
software.microphone = row('microphone', undefined, {
  scope: 'permission.microphone',
  sensitivity: 'sensitive',
  status: 'timeout',
  reasonCode: 'timeout',
});

const conflict = routedPhone();
(conflict.network.value as any).intelligence[0].country = 'CN';
(conflict.network.value as any).intelligence[0].timezone = 'Asia/Shanghai';
delete conflict.webrtc;
delete conflict.networkRoutes;

const routed = routedPhone();
export const copyReviewFixtures: Record<string, { title: string; observations: ObservationMap }> = {
  phone: { title: '中文 Android 手机，仅本地', observations: phone() },
  routes: { title: '手机、多出口、位置分离与媒体成功（合成）', observations: routed },
  desktop: { title: '桌面显卡、虚拟摄像头与 USB 音频（合成）', observations: desktop },
  software: { title: '软件渲染、拒绝与超时（合成）', observations: software },
  conflict: { title: '网络数据库互相冲突（合成）', observations: conflict },
  locale: {
    title: '中文与澳大利亚时区，只有偏好证据',
    observations: {
      languages: row('languages', ['zh-CN']),
      timezone: row('timezone', 'Australia/Brisbane'),
      preferences: row('preferences', { dark: false, reducedMotion: true }),
    },
  },
  partial: {
    title: '只返回零值、关闭项与部分设置',
    observations: {
      input: row('input', { touchPoints: 0, coarse: false, fine: true, hover: false }),
      storage: row('storage', { quota: 0, usage: 0 }),
      privacy: row('privacy', { cookieEnabled: false, gpc: false }),
      camera: media('camera', '', { width: 640 }),
    },
  },
  restored: {
    title: '敏感信息已经省略的恢复记录',
    observations: Object.fromEntries(
      Object.entries(routed).map(([key, value]) => [key, redactObservation(value)]),
    ),
  },
  empty: { title: '没有可用记录', observations: {} },
};
