<script lang="ts">
  import { onDestroy } from 'svelte';
  import { publicConfig } from '../../../../packages/config/public';
  import { content, interpolate } from '../../../../packages/story/content';
  import type { HistoryBlock } from '../../../../packages/contracts';
  import { label, statusLabel, syntax, observedTime } from '../format';
  import { maskObservation, maskedObservationText } from './detail-copy';
  import { DetailState } from './detail-state';
  let {
    block,
    onclose,
    interaction: providedInteraction,
  }: {
    block: HistoryBlock;
    onclose: () => void;
    interaction?: DetailState;
  } = $props();
  const localInteraction = new DetailState();
  let interaction = $derived(providedInteraction ?? localInteraction);
  let detailStore = $derived(interaction.store);
  let tab = $derived($detailStore.tab);
  let reveal = $derived($detailStore.reveal);
  let copyStatus = $derived($detailStore.copyStatus);
  let manualCopy = $derived($detailStore.manualCopy);
  let manualField = $state<HTMLTextAreaElement | undefined>();
  let copyLabel = $derived(
    copyStatus === 'copied'
      ? content.controls.copied
      : copyStatus === 'failed'
        ? content.controls.copyFailed
        : content.controls.copy,
  );
  const rawLimit = publicConfig.rawMaxChars;
  // A new result never inherits another result's reveal or copy feedback, but
  // remounting the same selected result at a breakpoint retains its controls.
  $effect(() => {
    interaction.select(block.id);
  });
  onDestroy(() => localInteraction.close());
  let raw = $derived(
    JSON.stringify(
      block.observations.map((o) => (reveal ? o : maskObservation(o))),
      null,
      2,
    ),
  );
</script>

<section
  class="detail-panel"
  id={`detail-${block.id}`}
  aria-label={content.controls.detail}
  tabindex="-1"
>
  <header>
    <span>{content.nav.inspector} <small>{block.scene.toUpperCase()}</small></span><button
      class="icon-button"
      aria-label={content.controls.close}
      onclick={onclose}>×</button
    >
  </header>
  <div class="detail-tabs">
    <button
      aria-pressed={tab === 'explain'}
      class:active={tab === 'explain'}
      onclick={() => interaction.setTab('explain')}>{content.controls.explain}</button
    >
    <button
      aria-pressed={tab === 'raw'}
      class:active={tab === 'raw'}
      onclick={() => interaction.setTab('raw')}>{content.controls.raw}</button
    >
  </div>
  {#if tab === 'explain'}<div class="explanations">
      {#each block.observations as o}<article>
          <div class="explain-title">
            <h4>{label(o.probeId)}</h4>
            <span class="status-text" class:muted={o.status !== 'ok'}>{statusLabel(o)}</span>
          </div>
          <p>{(content.details as any)[o.probeId]?.explanation ?? content.task.unknown}</p>
          <code>{content.nav.source}: {o.source}</code>
          <code>{content.nav.semantics}: {content.nav[o.semantics]}</code>
          <code>{content.nav.snapshot}: {o.snapshotId}</code>
          <time datetime={o.observedAt}>{content.nav.observedAt}: {observedTime(o.observedAt)}</time
          >
        </article>{/each}
      {#each block.findings as finding}<article>
          <div class="explain-title">
            <h4>
              {(content.findings as any)[finding.claimKey]?.title ??
                content.nav.unknownFindingTitle}
            </h4>
          </div>
          <p>
            {(content.findings as any)[finding.claimKey]?.body ?? content.nav.unknownFindingBody}
          </p>
          <code>{content.nav.assessment}: {finding.assessment}</code>
          <code>{content.nav.strength}: {content.nav[finding.strength]}</code>
          <code>{content.nav.evidenceRefs}: {finding.evidenceIds.join(', ')}</code>
        </article>{/each}
    </div>{:else}
    <div class="raw-tools">
      <p class="raw-notice">{reveal ? content.nav.rawView : content.nav.maskedView}</p>
      <button
        class="text-button"
        aria-pressed={reveal}
        title={content.controls.revealHint}
        onclick={() => interaction.toggleReveal()}
        >{reveal ? content.controls.hide : content.controls.reveal}</button
      >
      <button
        class="text-button"
        title={content.controls.copyRawHint}
        disabled={copyStatus === 'pending'}
        aria-busy={copyStatus === 'pending'}
        onclick={() => void interaction.copy(block.observations)}>{copyLabel}</button
      >
      {#if raw.length > rawLimit}<p class="raw-notice">
          {interpolate(content.nav.rawTruncated, { count: rawLimit })}
        </p>{/if}
    </div>
    {#if manualCopy}<div class="manual-copy">
        <p id={`manual-copy-hint-${block.id}`}>{content.controls.manualCopyHint}</p>
        <textarea
          bind:this={manualField}
          readonly
          spellcheck="false"
          rows="8"
          aria-label={content.controls.manualCopyLabel}
          aria-describedby={`manual-copy-hint-${block.id}`}
          value={maskedObservationText(block.observations)}
        ></textarea>
        <button
          class="text-button"
          onclick={() => {
            manualField?.focus({ preventScroll: true });
            manualField?.select();
          }}>{content.controls.manualCopyLabel}</button
        >
      </div>{/if}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (scrollable raw text supports keyboard reading) -->
    <pre class="raw-json" tabindex="0">{#each syntax(raw.slice(0, rawLimit)) as token}<span
          class="json-{token.kind}">{token.text}</span
        >{/each}</pre>
  {/if}
</section>

<style>
  .manual-copy {
    margin: 12px 0;
  }
  .manual-copy p {
    font-size: 12px;
    line-height: 1.6;
    color: #b7a8c3;
  }
  .manual-copy textarea {
    display: block;
    box-sizing: border-box;
    width: 100%;
    min-width: 0;
    max-width: 100%;
    padding: 8px;
    border: 1px solid var(--line);
    background: var(--bg);
    color: inherit;
    --peach-face: var(--mono);
    font: 12px/1.5 var(--mono);
    resize: vertical;
  }
</style>
