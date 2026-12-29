<script lang="ts">
  import { onMount } from 'svelte';
  import { publicConfig } from '../../../../packages/config/public';
  import { content } from '../../../../packages/story/content';
  let { kind, started, oncancel }: { kind: string; started: number; oncancel: () => void } =
    $props();
  let elapsed = $state(0);
  let frame = $state(0);
  onMount(() => {
    const id = setInterval(() => {
      if (document.hidden) return;
      elapsed = (performance.now() - started) / 1000;
      frame++;
    }, publicConfig.spinnerMs);
    return () => clearInterval(id);
  });
</script>

<div class="busy-box">
  <div class="busy-line">
    <span class="spinner" aria-hidden="true">{['/', '—', '\\', '|'][frame % 4]}</span><span
      role="status">{(content.task as any)[kind] ?? content.task.running}</span
    ><code>{Math.max(0, elapsed).toFixed(1)}s</code>
  </div>
  <div class="busy-track"><span></span></div>
  {#if !['starting', 'cleanup'].includes(kind)}<button class="text-button" onclick={oncancel}
      >{kind === 'ai' ? content.controls.fallback : content.controls.cancel}</button
    >{/if}
</div>
