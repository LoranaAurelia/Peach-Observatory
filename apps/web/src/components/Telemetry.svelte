<script lang="ts">
  import { onMount } from 'svelte';
  import { publicConfig } from '../../../../packages/config/public';
  import { content } from '../../../../packages/story/content';
  let {
    evidence = 0,
    history = 0,
    busy = false,
    following = true,
    fast = false,
  }: {
    evidence?: number;
    history?: number;
    busy?: boolean;
    following?: boolean;
    fast?: boolean;
  } = $props();
  const n = content.nav;
  let tick = $state(0);
  let moving = $state(false);
  const phase = Math.random() * Math.PI * 2;
  const wave = (offset: number) =>
    Array.from({ length: 81 }, (_, i) => {
      const t = i / 6 + offset + phase + tick * 0.24;
      return `${i * 3},${36 + (13 * Math.sin(t) + 6 * Math.sin(t * 2.9 + offset) + 3 * Math.cos(t * 6)) * (busy ? 1.18 : 0.86)}`;
    }).join(' ');
  onMount(() => {
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => (moving = !document.hidden && !motion.matches);
    sync();
    motion.addEventListener('change', sync);
    document.addEventListener('visibilitychange', sync);
    const timer = setInterval(() => {
      if (moving && !fast) tick++;
    }, publicConfig.decorativeMs);
    return () => {
      clearInterval(timer);
      motion.removeEventListener('change', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  });
</script>

<section class="telemetry">
  <h2>{n.session}</h2>
  <dl>
    <div>
      <dt>{n.tasks}</dt>
      <dd class:mint={busy}>{busy ? '01' : '00'}</dd>
    </div>
    <div>
      <dt>{n.evidence}</dt>
      <dd>{String(evidence).padStart(2, '0')}</dd>
    </div>
    <div>
      <dt>{n.history}</dt>
      <dd>{String(history).padStart(2, '0')}</dd>
    </div>
    <div>
      <dt>{n.scrollback}</dt>
      <dd class="mint">{following ? n.followStatus : n.readingStatus}</dd>
    </div>
  </dl>
</section>
<section class="telemetry arcana" aria-hidden="true">
  <h2>{n.arcana}<span>{n.sim}</span></h2>
  <svg class="seal" viewBox="-120 -120 240 240" fill="none" stroke-width=".9">
    <defs>
      <radialGradient id="iris-field">
        <stop stop-color="#ec8fb9" stop-opacity=".18" />
        <stop offset="1" stop-color="#ad7dff" stop-opacity="0" />
      </radialGradient>
    </defs>
    <circle r="119" fill="url(#iris-field)" />
    <g stroke="#55496f">
      <circle r="99" /><circle r="86" /><circle r="68" stroke-dasharray="2 3" />
      <path d="M-116 0H116M0-116V116" stroke-dasharray="2 5" />
      {#each Array(4) as _, i}
        <path d="M-113-91v-14h14 M-79-79l17 17" transform={`rotate(${90 * i})`} />
      {/each}
    </g>
    <g class:spin={moving && !fast} stroke="#b9a4eb">
      {#each Array(72) as _, i}
        <path
          d={i % 6 === 0 ? 'M0 -103v13' : 'M0 -96v3'}
          transform={`rotate(${5 * i})`}
          opacity={i % 6 === 0 ? 1 : 0.56}
        />
      {/each}
      <circle r="99" stroke-dasharray="80 231" stroke-width="2" />
      <circle cy="-99" r="3" fill="var(--mint)" stroke="none" />
    </g>
    <g stroke="#9884c7">
      {#each Array(5) as _, i}
        <g transform={`rotate(${72 * i})`}>
          <path d="M0 -82 48 66 -78 -25Z" opacity=".49" />
          <path d="M0-88 3-82 0-76-3-82Z" fill="#ffbbd6" stroke="none" />
          <path d="M0-62C18-60 35-30 0 0C-35-30-18-60 0-62Z" stroke="#deabe4" fill="#d78ad514" />
          <path d="M0-46Q13-29 0-15Q-13-29 0-46Z" stroke="#faaed0" />
        </g>
      {/each}
    </g>
    <path d="M0-20 4-4 20 0 4 4 0 20-4 4-20 0-4-4Z" fill="#ffcade" />
  </svg>
  <div class="link">
    <span>{n.simCoherence}</span><b>{(98.4 + Math.sin(phase + tick * 0.3) * 0.3).toFixed(1)}%</b>
  </div>
  <svg class="scope" viewBox="0 0 240 72" preserveAspectRatio="none" fill="none">
    <path
      d="M0 1H240M0 36H240M0 71H240M60 0V72M120 0V72M180 0V72"
      stroke="#50435f"
      stroke-dasharray="2 3"
    />
    <polyline points={wave(0)} stroke="var(--lavender)" stroke-width="1.4" />
    <polyline points={wave(3)} stroke="var(--pink)" stroke-width="1.4" />
  </svg>
  <dl>
    <div>
      <dt>{n.simAlignment}</dt>
      <dd>{(0.991 + Math.sin(phase + tick * 0.22) * 0.003).toFixed(3)}</dd>
    </div>
    <div>
      <dt>{n.simJitter}</dt>
      <dd>{(0.012 + Math.cos(phase + tick * 0.31) * 0.002).toFixed(3)} φ</dd>
    </div>
  </dl>
</section>

<style>
  .telemetry {
    padding: 0 clamp(18px, 1.8vw, 32px) 24px;
    --peach-face: var(--mono);
    font-size: 0.875rem;
    color: var(--muted);
  }
  .telemetry + .telemetry {
    border-top: 1px solid var(--line);
  }
  h2 {
    display: flex;
    justify-content: space-between;
    align-items: center;
    min-height: 48px;
    color: var(--lavender);
    font-size: 0.875rem;
    font-weight: 700;
    letter-spacing: 0.055em;
  }
  h2 span {
    color: var(--muted);
    font-size: 0.75rem;
    font-weight: 400;
    letter-spacing: 0;
  }
  dl {
    display: grid;
    gap: 11px;
    margin-top: 14px;
  }
  dl div,
  .link {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 10px;
  }
  dd {
    color: var(--text);
  }
  dd.mint {
    color: var(--mint);
    font-size: 0.8125rem;
  }
  .seal {
    display: block;
    width: min(100%, clamp(140px, 26dvh, 290px));
    margin: 1.5dvh auto 2.5dvh;
  }
  .spin {
    animation: revolve 120s linear infinite;
  }
  @keyframes revolve {
    to {
      transform: rotate(360deg);
    }
  }
  .scope {
    width: 100%;
    height: clamp(44px, 8dvh, 88px);
    margin: 13px 0 0;
  }
  b {
    font-size: 1.45rem;
    color: var(--pink);
    font-weight: 400;
  }
  @media (max-height: 755px) {
    .telemetry {
      padding-bottom: 14px;
    }
    dl {
      margin-top: 6px;
      gap: 6px;
    }
    .seal {
      width: min(90%, 23dvh);
      margin: 0 auto 10px;
    }
    .scope {
      height: 38px;
      margin-top: 6px;
    }
  }
</style>
