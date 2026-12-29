import { mount } from 'svelte';
import '../apps/web/src/style.css';
import ProfilingDemo from '../apps/web/src/components/ProfilingDemo.svelte';
import type { Observation } from '../packages/contracts';
const row = (probeId: string, value: unknown): Observation => ({
  id: `fixture-${probeId}`,
  probeId,
  value,
  status: 'ok',
  scope: 'client_local',
  source: 'synthetic QA fixture',
  observedAt: '2026-11-06T00:00:00Z',
  snapshotId: 'qa',
  durationMs: 0,
  semantics: 'reported',
  sensitivity: 'ordinary',
});
mount(ProfilingDemo, {
  target: document.getElementById('profile-fixture')!,
  props: {
    id: 'synthetic',
    observations: {
      ua: row('ua', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0.0.0'),
      webgl: row('webgl', { renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 5080)' }),
      cpu: row('cpu', 16),
      memory: row('memory', 8),
      input: row('input', { touchPoints: 0, coarse: false, fine: true, hover: true }),
      viewport: row('viewport', { width: 1440, height: 900 }),
      languages: row('languages', ['zh-CN', 'en-US']),
      timezone: row('timezone', 'Asia/Shanghai'),
    },
  },
});
