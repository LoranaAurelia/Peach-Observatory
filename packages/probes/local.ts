import { runProbes, unsupported, digest, ProbeUnavailable, type ProbeDef } from './runner';
const nav = () =>
  navigator as Navigator & {
    deviceMemory?: number;
    userAgentData?: { getHighEntropyValues: (keys: string[]) => Promise<unknown> };
    connection?: { effectiveType: string; rtt: number; downlink: number; saveData: boolean };
    globalPrivacyControl?: boolean;
    gpu?: any;
  };
const mq = (q: string) => matchMedia(q).matches;
async function worker(signal?: AbortSignal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new ProbeUnavailable('cancelled'));
    const w = new Worker(new URL('./identity.worker.ts', import.meta.url), { type: 'module' });
    let settled = false;
    let timer: ReturnType<typeof setTimeout>;
    const finish = (error?: ProbeUnavailable, value?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      w.onmessage = null;
      w.onerror = null;
      w.terminate();
      if (error) reject(error);
      else resolve(value);
    };
    const abort = () => finish(new ProbeUnavailable('cancelled'));
    timer = setTimeout(() => finish(new ProbeUnavailable('timeout', 'worker_timeout')), 1800);
    w.onmessage = (e) => finish(undefined, e.data);
    w.onerror = () => finish(new ProbeUnavailable('error', 'worker_unavailable'));
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
  });
}
function webgl() {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
  if (!gl) unsupported();
  try {
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      renderer: debug
        ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)
        : gl.getParameter(gl.RENDERER),
      vendor: debug ? gl.getParameter(debug.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
      version: gl.getParameter(gl.VERSION),
      maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
      maxVertexAttribs: gl.getParameter(gl.MAX_VERTEX_ATTRIBS),
    };
  } finally {
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
async function canvas() {
  const draw = async () => {
    const c = document.createElement('canvas');
    c.width = 260;
    c.height = 64;
    const g = c.getContext('2d');
    if (!g) unsupported();
    g.fillStyle = '#c99bc4';
    g.fillRect(8, 8, 154, 42);
    g.font = '17px sans-serif';
    g.fillStyle = '#182c34';
    g.fillText('AIRISUTEK · iris ∑', 15, 35);
    g.globalCompositeOperation = 'multiply';
    g.fillStyle = '#82bca8';
    g.beginPath();
    g.arc(190, 31, 25, 0, Math.PI * 2);
    g.fill();
    return digest(g.getImageData(0, 0, 260, 64).data);
  };
  return { first: await draw(), second: await draw() };
}
async function audio() {
  if (typeof OfflineAudioContext === 'undefined') unsupported();
  const c = new OfflineAudioContext(1, 4096, 44100);
  const oscillator = c.createOscillator();
  oscillator.type = 'triangle';
  oscillator.frequency.value = 1000;
  const compressor = c.createDynamicsCompressor();
  oscillator.connect(compressor);
  compressor.connect(c.destination);
  oscillator.start();
  const b = await c.startRendering();
  return {
    sampleRate: b.sampleRate,
    hash: await digest(b.getChannelData(0).buffer as ArrayBuffer),
  };
}
function fonts() {
  const c = document.createElement('canvas');
  const g = c.getContext('2d');
  if (!g) unsupported();
  const text = 'AIRISUTEK mW0123456789';
  g.font = '16px monospace';
  const baseline = g.measureText(text).width;
  return {
    baseline,
    measurements: [
      'Arial',
      'Times New Roman',
      'Georgia',
      'Verdana',
      'Courier New',
      'Noto Sans',
    ].map((name) => {
      g.font = `16px "${name}", monospace`;
      return { name, width: Number(g.measureText(text).width.toFixed(3)) };
    }),
  };
}
async function permissions() {
  if (!navigator.permissions) unsupported();
  const output: Record<string, string> = {};
  for (const name of ['geolocation', 'camera', 'microphone']) {
    try {
      output[name] = (await navigator.permissions.query({ name: name as PermissionName })).state;
    } catch {
      output[name] = 'unsupported';
    }
  }
  return output;
}
export function localDefs(): ProbeDef[] {
  return [
    {
      id: 'ua',
      source: 'navigator.userAgent',
      sensitivity: 'identifying',
      run: () => navigator.userAgent,
    },
    { id: 'platform', source: 'navigator.platform', run: () => navigator.platform },
    {
      id: 'uaHints',
      source: 'navigator.userAgentData.getHighEntropyValues',
      sensitivity: 'identifying',
      run: () =>
        nav().userAgentData?.getHighEntropyValues([
          'architecture',
          'bitness',
          'platform',
          'platformVersion',
          'model',
          'fullVersionList',
          'formFactors',
        ]) ?? unsupported(),
    },
    {
      id: 'worker',
      source: 'WorkerNavigator (same snapshot)',
      sensitivity: 'identifying',
      run: worker,
    },
    {
      id: 'capabilities',
      source: 'Browser API existence checks',
      run: () => ({
        webAssembly: typeof WebAssembly !== 'undefined',
        webCodecs: 'VideoDecoder' in window,
        webTransport: 'WebTransport' in window,
        webGPU: 'gpu' in navigator,
        serviceWorker: 'serviceWorker' in navigator,
        secureContext: isSecureContext,
      }),
    },
    {
      id: 'screen',
      source: 'window.screen',
      run: () => ({
        width: screen.width,
        height: screen.height,
        availableWidth: screen.availWidth,
        availableHeight: screen.availHeight,
        colorDepth: screen.colorDepth,
        pixelDepth: screen.pixelDepth,
        dpr: devicePixelRatio,
        orientation: screen.orientation?.type ?? null,
      }),
    },
    {
      id: 'viewport',
      source: 'window.innerWidth / innerHeight',
      semantics: 'measured',
      run: () => ({
        width: innerWidth,
        height: innerHeight,
        visualWidth: globalThis.visualViewport?.width,
        visualHeight: globalThis.visualViewport?.height,
      }),
    },
    {
      id: 'input',
      source: 'navigator.maxTouchPoints / CSS media queries',
      run: () => ({
        touchPoints: navigator.maxTouchPoints,
        coarse: mq('(pointer:coarse)'),
        fine: mq('(pointer:fine)'),
        hover: mq('(hover:hover)'),
      }),
    },
    {
      id: 'preferences',
      source: 'CSS media queries',
      run: () => ({
        dark: mq('(prefers-color-scheme:dark)'),
        reducedMotion: mq('(prefers-reduced-motion:reduce)'),
        highContrast: mq('(prefers-contrast:more)'),
        forcedColors: mq('(forced-colors:active)'),
        p3: mq('(color-gamut:p3)'),
        hdr: mq('(dynamic-range:high)'),
      }),
    },
    { id: 'languages', source: 'navigator.languages', run: () => Array.from(navigator.languages) },
    {
      id: 'timezone',
      source: 'Intl.DateTimeFormat.resolvedOptions',
      run: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    },
    {
      id: 'formats',
      source: 'Intl (fixed sample values)',
      run: () => ({
        date: new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeZone: 'UTC' }).format(
          new Date('2026-01-02T12:00:00Z'),
        ),
        number: new Intl.NumberFormat().format(1234567.89),
        calendar: Intl.DateTimeFormat().resolvedOptions().calendar,
      }),
    },
    {
      id: 'cpu',
      source: 'navigator.hardwareConcurrency',
      run: () => navigator.hardwareConcurrency,
    },
    {
      id: 'memory',
      source: 'navigator.deviceMemory (GiB bucket)',
      semantics: 'estimated',
      run: () => nav().deviceMemory ?? unsupported(),
    },
    { id: 'webgl', source: 'WebGLRenderingContext', run: webgl },
    {
      id: 'webgpu',
      source: 'navigator.gpu.requestAdapter',
      run: async () => {
        if (!nav().gpu) unsupported();
        const a = await nav().gpu.requestAdapter();
        if (!a) return null;
        return {
          info: a.info
            ? {
                vendor: a.info.vendor,
                architecture: a.info.architecture,
                device: a.info.device,
                description: a.info.description,
              }
            : null,
          features: Array.from(a.features).slice(0, 24),
          limits: {
            maxTextureDimension2D: a.limits.maxTextureDimension2D,
            maxBufferSize: a.limits.maxBufferSize,
          },
        };
      },
    },
    {
      id: 'media',
      source: 'HTMLMediaElement.canPlayType',
      run: () => {
        const v = document.createElement('video');
        return {
          av1: v.canPlayType('video/mp4; codecs="av01.0.08M.08"'),
          h264: v.canPlayType('video/mp4; codecs="avc1.42E01E"'),
          vp9: v.canPlayType('video/webm; codecs="vp9"'),
          hevc: v.canPlayType('video/mp4; codecs="hvc1"'),
          opus: v.canPlayType('audio/ogg; codecs="opus"'),
        };
      },
    },
    {
      id: 'canvas',
      source: 'Canvas 2D + SHA-256 (two local samples)',
      sensitivity: 'identifying',
      semantics: 'measured',
      run: canvas,
    },
    {
      id: 'audio',
      source: 'OfflineAudioContext + SHA-256',
      sensitivity: 'identifying',
      semantics: 'measured',
      run: audio,
    },
    {
      id: 'fonts',
      source: 'CanvasRenderingContext2D.measureText (6-font allowlist)',
      sensitivity: 'identifying',
      semantics: 'measured',
      run: fonts,
    },
    {
      id: 'storage',
      source: 'navigator.storage.estimate',
      semantics: 'estimated',
      run: () => navigator.storage?.estimate() ?? unsupported(),
    },
    {
      id: 'privacy',
      source: 'navigator.cookieEnabled / doNotTrack / globalPrivacyControl',
      run: () => ({
        cookieEnabled: navigator.cookieEnabled,
        dnt: navigator.doNotTrack ?? null,
        gpc: nav().globalPrivacyControl ?? null,
      }),
    },
    { id: 'permissions', source: 'navigator.permissions.query (no prompts)', run: permissions },
    {
      id: 'connection',
      source: 'navigator.connection (estimated performance class)',
      semantics: 'estimated',
      run: () => {
        const c = nav().connection;
        return c
          ? {
              effectiveType: c.effectiveType,
              rtt: c.rtt,
              downlink: c.downlink,
              saveData: c.saveData,
            }
          : unsupported();
      },
    },
  ];
}
export const collectLocal = (signal?: AbortSignal) => runProbes(localDefs(), signal);
