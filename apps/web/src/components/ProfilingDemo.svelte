<script lang="ts">
  import { tick } from 'svelte';
  import type { ObservationMap, Narration } from '../../../../packages/contracts';
  import {
    advertisingProfile,
    advertisingCopy as copy,
  } from '../../../../packages/story/advertising-profile';
  let {
    observations,
    id,
    onread,
    narration,
  }: {
    observations: ObservationMap;
    id: string;
    onread?: (id: string) => void;
    narration?: Narration;
  } = $props();
  let open = $state(false);
  let step = $state<0 | 1>(0);
  let hardware = $state(true);
  let locale = $state(true);
  let network = $state(true);
  let result = $derived(advertisingProfile(observations, { hardware, locale, network }));
  let reading = $derived(
    hardware && locale && network
      ? narration?.scenes.find((s) => s.sceneId === (step === 0 ? 'profile' : 'recommendations'))
      : undefined,
  );
  let readingLines = $derived(
    reading
      ? [reading.intro, ...(reading.analysis ?? []).map((p) => p.text), reading.outro].filter((s) =>
          s.trim(),
        )
      : [],
  );
  async function go(next: 0 | 1) {
    step = next;
    await tick();
    onread?.(`${id}-profile-step`);
  }
</script>

<section class="profiling-demo" aria-label={copy.kicker}>
  <button
    type="button"
    class="profile-opener"
    aria-expanded={open}
    aria-controls={`profile-${id}`}
    onclick={() => (open = !open)}
  >
    <span><small>{copy.kicker}</small><strong>{copy.title}</strong></span><span aria-hidden="true"
      >{open ? '−' : '+'}</span
    >
  </button>
  {#if open}
    <div class="profile-body" id={`profile-${id}`}>
      <p>{copy.description}</p>
      <nav class="profile-steps" aria-label={copy.stepsLabel}>
        <button
          class:active={step === 0}
          aria-current={step === 0 ? 'step' : undefined}
          onclick={() => go(0)}>{copy.tagsStep}</button
        >
        <button
          class:active={step === 1}
          aria-current={step === 1 ? 'step' : undefined}
          onclick={() => go(1)}>{copy.feedStep}</button
        >
      </nav>
      {#if !reading}<p class="profile-conclusion" aria-live="polite" aria-atomic="true">
          {result.summary}
        </p>{/if}
      <h3 class="feed-title" tabindex="-1" data-reading={`${id}-profile-step`}>
        {step === 0 ? copy.tagsStep : copy.recommendationsTitle}
      </h3>
      {#if reading}
        <div class="profile-ai" aria-label={copy.aiLabel}>
          <p class="profile-ai-label">{copy.aiLabel}</p>
          {#each readingLines as line}<p>{line}</p>{/each}
        </div>
      {:else if narration?.scenes.length && !(hardware && locale && network)}
        <p class="profile-local">{copy.changedSignals}</p>
      {/if}
      <details class="profile-local-evidence" open={!reading}>
        <summary>{copy.localDetails}</summary>
        {#if step === 0}
          <div class="profile-tags">
            {#each result.tags as tag (tag.id)}
              <article class="profile-tag">
                <h3>{tag.title}</h3>
                <p>{tag.reason}</p>
                <details class="tag-details">
                  <summary>{copy.evidenceLabel}</summary>
                  <p>{tag.evidence}</p>
                  <p class="profile-caveat">{tag.caveat}</p>
                </details>
              </article>
            {:else}<p>{copy.empty}</p>{/each}
          </div>
        {:else}
          <ol class="simulated-feed">
            {#each result.recommendations as item, index (item.id)}
              <li>
                <span class="feed-rank" aria-hidden="true"
                  >{String(index + 1).padStart(2, '0')}</span
                >
                <div>
                  <strong>{item.title}</strong>
                  <p>{item.body}</p>
                </div>
              </li>
            {/each}
          </ol>
        {/if}
      </details>
      {#if step === 0}<button class="profile-next" onclick={() => go(1)}
          >{copy.nextFeed} <span aria-hidden="true">→</span></button
        >
      {:else}<button class="text-button" onclick={() => go(0)}>{copy.backTags}</button>{/if}
      <details class="signal-controls">
        <summary>{copy.toggleTitle}</summary>
        <p>{copy.toggleHint}</p>
        <fieldset>
          <legend>{copy.groupsLabel}</legend>
          <div class="signal-switches">
            <label><input type="checkbox" bind:checked={hardware} />{copy.groups.hardware}</label>
            <label><input type="checkbox" bind:checked={locale} />{copy.groups.locale}</label>
            <label><input type="checkbox" bind:checked={network} />{copy.groups.network}</label>
          </div>
          <button
            type="button"
            class="text-button"
            onclick={() => {
              hardware = true;
              locale = true;
              network = true;
            }}>{copy.reset}</button
          >
        </fieldset>
      </details>
      <p class="profile-local">{reading ? copy.aiNotice : copy.localNotice}</p>
      <button type="button" class="text-button" onclick={() => (open = false)}>{copy.close}</button>
    </div>
  {/if}
</section>

<style>
  .profile-ai {
    padding: 14px 16px;
    border-left: 2px solid var(--lavender);
    background: transparent;
  }
  .profile-ai p {
    white-space: pre-wrap;
    margin: 0 0 1em;
  }
  .profile-ai p:last-child {
    margin-bottom: 0;
  }
  .profile-ai .profile-ai-label {
    font-size: 0.875rem;
    color: var(--pink);
  }
  .profile-local-evidence {
    margin-top: 16px;
  }
  .profile-local-evidence > summary {
    cursor: pointer;
    padding: 10px 0;
    font-size: 0.9375rem;
  }

  .profiling-demo {
    margin: 28px 0 12px;
    border-top: 1px solid var(--line);
    overflow: hidden;
  }
  .profile-opener {
    width: 100%;
    display: flex;
    gap: 12px;
    align-items: center;
    justify-content: space-between;
    padding: 18px;
    border: 0;
    border-radius: 0;
    text-align: left;
    background: #b899ca12;
    color: inherit;
  }
  .profile-opener small {
    display: block;
    color: var(--muted);
    font-size: 0.8125rem;
    margin-bottom: 6px;
    letter-spacing: 0.08em;
  }
  .profile-opener strong {
    font-size: 15px;
    line-height: 1.6;
  }
  .profile-body {
    padding: 14px 0;
  }
  .profile-body p {
    font-size: 1rem;
    line-height: 1.8;
    overflow-wrap: anywhere;
  }
  fieldset {
    padding: 12px;
    margin: 20px 0;
    border-top: 1px solid var(--line);
    min-width: 0;
  }
  legend {
    padding: 0 5px;
    font-size: 0.9375rem;
    line-height: 1.7;
  }
  .signal-switches {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 20px;
  }
  .signal-switches label {
    display: flex;
    align-items: center;
    min-height: 44px;
    gap: 9px;
    font-size: 0.9375rem;
    cursor: pointer;
  }
  input {
    accent-color: #d0a7cc;
    width: 16px;
    height: 16px;
    flex: 0 0 auto;
  }
  .profile-conclusion {
    padding-left: 12px;
    border-left: 2px solid #b899ca;
  }
  .profile-tags {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
  }
  .profile-tag {
    padding: 14px 0;
    border-top: 1px solid var(--line);
    background: transparent;
    min-width: 0;
  }
  .profile-tag h3,
  .feed-title {
    font-size: 15px;
    line-height: 1.65;
    margin: 0 0 10px;
  }
  .profile-tag p {
    margin: 8px 0;
  }

  .profile-caveat,
  .profile-local {
    color: var(--muted);
  }
  .feed-title {
    margin-top: 24px;
  }
  .simulated-feed {
    padding: 0;
    margin: 0;
    list-style: none;
    display: grid;
    gap: 10px;
  }
  .simulated-feed li {
    display: flex;
    gap: 12px;
    align-items: flex-start;
    border-left: 2px solid #9581ac;
    padding: 12px;
    background: transparent;
  }
  .simulated-feed strong {
    font-size: 14px;
  }
  .simulated-feed p {
    margin: 5px 0 0;
  }
  .profile-local {
    font-size: 0.875rem;
    margin-top: 20px;
  }
  .profile-steps {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin: 18px 0;
  }
  .profile-steps button {
    min-height: 44px;
    padding: 8px 14px;
  }
  .profile-steps .active {
    border-color: #c5afd6;
    background: #b899ca22;
  }
  .tag-details summary,
  .signal-controls > summary {
    cursor: pointer;
    min-height: 44px;
    display: flex;
    align-items: center;
    color: var(--muted);
    font-size: 0.9375rem;
  }
  .tag-details summary::before,
  .signal-controls > summary::before {
    content: '+ ';
    white-space: pre;
  }
  .tag-details[open] summary::before,
  .signal-controls[open] > summary::before {
    content: '− ';
  }
  .profile-next {
    margin: 20px 0 4px;
    min-height: 44px;
    padding: 10px 16px;
  }
  .signal-controls {
    margin-top: 22px;
    border-top: 1px solid var(--line);
  }
  .feed-rank {
    font-size: 0.875rem;
    color: var(--muted);
    line-height: 1.9;
    flex: 0 0 20px;
  }
</style>
