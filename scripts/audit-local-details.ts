import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Observation, ObservationMap } from '../packages/contracts';
import { compose } from '../packages/story/composer';
import { evaluate } from '../packages/rules';
const hashA = 'a'.repeat(64),
  hashB = 'b'.repeat(64);
function row(probeId: string, value: unknown): Observation {
  return {
    id: `detail:${probeId}`,
    probeId,
    value,
    scope: 'client_local',
    status: 'ok',
    source: 'synthetic detail',
    observedAt: '2026-11-06T00:00:00.000Z',
    snapshotId: 'one-sample',
    durationMs: 1,
    semantics: 'reported',
    sensitivity: 'ordinary',
  };
}
function sample(): ObservationMap {
  return Object.fromEntries(
    Object.entries({
      ua: 'Mozilla Windows NT 10.0 PRIVATE_FULL_UA',
      platform: 'Win32',
      uaHints: { platform: 'Windows', bitness: '64', architecture: 'x86', model: 'PRIVATE_MODEL' },
      worker: {
        platform: 'Win32',
        userAgent: 'Mozilla Windows NT 10.0 PRIVATE_FULL_UA',
        languages: ['zh-CN'],
        hardwareConcurrency: 16,
      },
      capabilities: {
        webAssembly: true,
        webCodecs: true,
        webGPU: true,
        webTransport: false,
        serviceWorker: true,
      },
      screen: { width: 1920, height: 1080, dpr: 2, orientation: 'landscape-primary' },
      viewport: { width: 900, height: 700 },
      input: { touchPoints: 10, fine: true, coarse: false, hover: true },
      preferences: {
        dark: true,
        reducedMotion: true,
        p3: true,
        hdr: true,
        forcedColors: false,
        highContrast: false,
      },
      languages: ['zh-CN'],
      cpu: 16,
      memory: 8,
      webgl: { renderer: 'PRIVATE_GPU_NAME' },
      webgpu: {
        info: { description: 'PRIVATE_ADAPTER' },
        features: ['shader-f16'],
        limits: { maxTextureDimension2D: 8192 },
      },
      media: { av1: 'probably', h264: 'probably', vp9: 'maybe', hevc: '', opus: 'probably' },
      canvas: { first: hashA, second: hashA },
      audio: { sampleRate: 48000, hash: hashB },
      fonts: {
        baseline: 100,
        measurements: [
          { name: 'Arial', width: 90 },
          { name: 'Courier New', width: 100 },
        ],
      },
      storage: { quota: 10 * 2 ** 30, usage: 2 ** 30 },
      privacy: { gpc: true, dnt: '1', cookieEnabled: false },
      permissions: { geolocation: 'granted', camera: 'prompt', microphone: 'denied' },
      connection: { effectiveType: '4g', rtt: 50, downlink: 10, saveData: true },
    }).map(([key, value]) => [key, row(key, value)]),
  );
}

// Synthetic values only: this script does not run probes or call providers/models.
const fixtures: Record<string, ObservationMap> = {
  rich: sample(),
  p3: { preferences: row('preferences', { p3: true }) },
  hdr: { preferences: row('preferences', { hdr: true }) },
  contrast: { preferences: row('preferences', { forcedColors: true, highContrast: true }) },
  modest: { cpu: row('cpu', 2), memory: row('memory', 2) },
  cpu: { cpu: row('cpu', 4) },
  memory: { memory: row('memory', 4) },
  model: { uaHints: row('uaHints', { model: 'SYNTHETIC_MODEL' }) },
  hints: { uaHints: row('uaHints', { architecture: 'arm', bitness: '64' }) },
  audio: { audio: row('audio', { hash: hashA, sampleRate: 48000 }) },
  saveData: { connection: row('connection', { saveData: true }) },
};
const sections = [
  '# 本地细分文案补充审读',
  '以下均为合成资料。调用实际 compose，逐项查看完整段落；相同段落只列一次。rich 包含多种接口结果，其余情境检查单独出现时的读法。',
];
const seen = new Set<string>();
for (const [name, observations] of Object.entries(fixtures)) {
  for (const scene of ['identity', 'display', 'hardware', 'privacy'] as const) {
    const lines = compose(scene, observations, evaluate(observations)).lines.filter(
      (line) => !seen.has(line),
    );
    if (!lines.length) continue;
    lines.forEach((line) => seen.add(line));
    sections.push(`## ${name} / ${scene}`, ...lines);
  }
}
const output = resolve(process.argv[2] || '/tmp/peach-local-details.md');
await writeFile(output, sections.join('\n\n') + '\n');
console.log(
  JSON.stringify({
    output,
    fictional: true,
    cases: Object.keys(fixtures).length,
    uniqueParagraphs: seen.size,
  }),
);
