<script lang="ts">
  import { onMount } from 'svelte';
  import figlet from 'figlet';
  import font from 'figlet/fonts/ANSI Shadow';
  import { defaultBranding, type Branding } from '../../../../packages/config/branding';
  import { createLogoArt, selectLogoArt } from '../presentation/logo-art';
  figlet.parseFont('ANSI Shadow', font);
  let { branding = defaultBranding }: { branding?: Branding } = $props();
  let container: HTMLElement;
  let availableWidth = $state(0);
  // The bundled font omits some ASCII punctuation as well as Unicode. Never
  // silently drop a configured character just because FIGlet has no glyph.
  let ascii = $derived(
    [branding.terminalLogo, ...branding.terminalLogoLines].every(
      (text) =>
        /^[\x20-\x7e]+$/.test(text) &&
        [...text].every(
          (char) =>
            char === ' ' || figlet.textSync(char, { font: 'ANSI Shadow' }).trim().length > 0,
        ),
    ),
  );
  let full = $derived(
    ascii ? createLogoArt(figlet.textSync(branding.terminalLogo, { font: 'ANSI Shadow' })) : null,
  );
  let split = $derived(
    ascii
      ? createLogoArt(
          branding.terminalLogoLines
            .map((line) => figlet.textSync(line, { font: 'ANSI Shadow' }).trimEnd())
            .join('\n'),
        )
      : null,
  );
  let selected = $derived(selectLogoArt(full, split, availableWidth));
  onMount(() => {
    const update = () => {
      availableWidth = container.clientWidth;
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(container);
    return () => ro.disconnect();
  });
</script>

<div class="logo-wrap" bind:this={container}>
  <span class="sr-only">{branding.terminalName}</span>
  {#if selected}
    <svg
      class="logo-art"
      class:narrow={selected.narrow}
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 {selected.art.width} {selected.art.height}"
      width={selected.width}
      height={(selected.width * selected.art.height) / selected.art.width}
    >
      <defs>
        <linearGradient id="iris-ink" x2="1" y2=".35">
          <stop stop-color="var(--pink)" /><stop offset=".54" stop-color="#d4b6ff" />
          <stop offset="1" stop-color="#aab9ff" />
        </linearGradient>
      </defs>
      <path d={selected.art.blocks} fill="url(#iris-ink)" />
      <path d={selected.art.lines} fill="none" stroke="url(#iris-ink)" stroke-width="1" />
    </svg>
  {:else}<div class="logo-compact" aria-hidden="true">{branding.terminalLogo}</div>{/if}
</div>

<style>
  .logo-art {
    display: block;
    max-width: 100%;
    height: auto;
  }
</style>
