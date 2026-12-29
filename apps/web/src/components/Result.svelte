<script lang="ts">
  import { tick } from 'svelte';
  import { defaultBranding, type Branding } from '../../../../packages/config/branding';
  import { content, interpolate, type SceneId } from '../../../../packages/story/content';
  import type { HistoryBlock, GuessTopic } from '../../../../packages/contracts';
  import {
    blockGuessTopics,
    guessCopy,
    guessReply,
  } from '../../../../packages/story/guess-feedback';
  import { confidenceCopy } from '../../../../packages/rules/confidence';
  import { readingPages, type Presentation } from '../player/presentation';
  import { replyLabel } from '../player/reply-label';
  import { chapterExplanation, explanationCopy } from '../player/chapter-explanation';
  import { hasUsableValue } from '../../../../packages/story/observations';
  import { preview, label, statusLabel } from '../format';
  import Detail from './Detail.svelte';
  import ProfilingDemo from './ProfilingDemo.svelte';
  import NetworkEvidence from './NetworkEvidence.svelte';
  import type { DetailState } from './detail-state';
  let {
    block,
    ordinal,
    branding = defaultBranding,
    presentation,
    selected,
    ondetail,
    onclose,
    wide,
    inspection,
    canFeedback = false,
    rejectedGuesses = [],
    onfeedback,
    onread,
    replySeed = 0,
  }: {
    block: HistoryBlock;
    ordinal?: number;
    branding?: Branding;
    presentation: Presentation;
    selected: boolean;
    ondetail: (id: string) => void;
    onclose: () => void;
    wide: boolean;
    inspection?: DetailState;
    canFeedback?: boolean;
    rejectedGuesses?: GuessTopic[];
    onfeedback?: (id: string, topic: GuessTopic, rejected: boolean) => boolean;
    onread?: (id: string) => void;
    replySeed?: number;
  } = $props();
  let explaining = $state(false);
  let explanation = $derived(explaining ? chapterExplanation(block) : undefined);
  async function readExplanation(event: Event) {
    if (!(event.currentTarget as HTMLDetailsElement).open) return;
    await tick();
    onread?.(`${block.id}-explanation`);
  }
  let questioning = $state(false);
  let selectedGuess = $state<GuessTopic | null>(null);
  let guesses = $derived(blockGuessTopics(block));
  async function question(topic?: GuessTopic) {
    const selected = topic ?? (guesses.length === 1 ? guesses[0] : undefined);
    if (selected && onfeedback && !onfeedback(block.id, selected, true)) return;
    questioning = true;
    selectedGuess = selected ?? null;
    await tick();
    onread?.(`${block.id}-guess-reply`);
  }
  async function closeQuestion(undo = false) {
    if (undo && selectedGuess && onfeedback && !onfeedback(block.id, selectedGuess, false)) return;
    questioning = false;
    selectedGuess = null;
    await tick();
    document.getElementById(`${block.id}-guess-button`)?.focus({ preventScroll: true });
  }
  let playing = $derived(presentation.blockId === block.id);
  let previousOutput: { blockId: string; phase: string; textChars: number } | undefined;
  $effect(() => {
    const next = {
      blockId: presentation.blockId,
      phase: presentation.phase,
      textChars: presentation.textChars,
    };
    // A deliberate continue should bring the new reply into view, not leave an
    // old expanded explanation below it. Closing never moves keyboard focus.
    if (
      previousOutput?.blockId === block.id &&
      next.blockId === block.id &&
      ((next.phase === 'dialogue' && previousOutput.phase !== 'dialogue') ||
        next.textChars > previousOutput.textChars)
    )
      explaining = false;
    previousOutput = next;
  });
  let scene = $derived(content.scenes[block.scene as SceneId]);
  let command = $derived((content.commands as any)[block.scene] as string);
  let visibleLines = $derived.by(() => {
    let offset = 0;
    return block.lines
      .map((line, index) => {
        const visible = playing
          ? line.slice(0, Math.max(0, presentation.textChars - offset))
          : line;
        offset += line.length + 2;
        return { index, text: visible, terminal: block.reportRows?.includes(index) ?? false };
      })
      .filter((line) => line.text.length > 0);
  });
  // Use the presenter's exact boundaries in live, expanded and restored views.
  // Each continue gate reveals another message, never extends the first one.
  let replies = $derived.by(() =>
    readingPages({ paragraphs: block.lines, findings: 0 }).flatMap((page) => {
      // A role change must not create a new pause or move paragraph anchors.
      const groups: { start: number; terminal: boolean; lines: typeof visibleLines }[] = [];
      for (const line of visibleLines) {
        if (line.index < page.start || line.index >= page.end) continue;
        const current = groups.at(-1);
        if (current && current.terminal === line.terminal) current.lines.push(line);
        else groups.push({ start: line.index, terminal: line.terminal, lines: [line] });
      }
      return groups;
    }),
  );
  let rows = $derived(
    block.observations.slice(0, block.scene === 'summary' ? 7 : block.scene === 'hardware' ? 6 : 5),
  );
  let number = $derived(
    ordinal
      ? String(ordinal).padStart(2, '0')
      : (content.chapters.find((c) => c.id === block.scene)?.number ?? '·'),
  );
</script>

{#snippet explanationSections(sections: ReturnType<typeof chapterExplanation>['sections'])}
  {#each sections as section (section.id)}
    <div class="explanation-evidence">
      {#if section.title}<h4>{section.title}</h4>{/if}
      <p>{section.text}</p>
    </div>
  {/each}
{/snippet}

{#snippet findingCards()}
  <div class="findings">
    {#each block.findings as f, i}<div
        class="finding"
        data-reading={`${block.id}-finding-${i}`}
        tabindex="-1"
        class:unusual={f.assessment === 'unusual' || f.assessment === 'mismatch'}
      >
        <span class="finding-symbol"
          >{f.assessment === 'consistent' ? '✓' : f.assessment === 'inconclusive' ? '·' : '?'}</span
        >
        <div>
          <strong
            >{(content.findings as any)[f.claimKey]?.title ??
              content.nav.unknownFindingTitle}</strong
          ><span
            >{(content.findings as any)[f.claimKey]?.body ?? content.nav.unknownFindingBody}</span
          ><small
            title={f.confidence ? confidenceCopy.levels[f.confidence.level].description : undefined}
            >{f.confidence
              ? confidenceCopy.levels[f.confidence.level].label
              : confidenceCopy.labels.legacy} · {interpolate(content.nav.evidenceSources, {
              count: f.evidenceIds.length,
            })}</small
          >
          {#if f.confidence && (f.confidence.conditions.length || f.confidence.counterEvidence.length)}
            <details class="confidence-details">
              <summary>{confidenceCopy.labels.detail}</summary>
              {#if f.confidence.conditions.length}<strong>{confidenceCopy.labels.conditions}</strong
                >
                <ul>
                  {#each f.confidence.conditions as condition}<li>{condition}</li>{/each}
                </ul>{/if}
              {#if f.confidence.counterEvidence.length}<strong
                  >{confidenceCopy.labels.counterEvidence}</strong
                >
                <ul>
                  {#each f.confidence.counterEvidence as counter}<li>{counter}</li>{/each}
                </ul>{/if}
            </details>
          {/if}
        </div>
      </div>{/each}
  </div>
{/snippet}

<article
  class="observation-block"
  data-block={block.id}
  data-reading={block.id}
  tabindex="-1"
  aria-labelledby={`chapter-${block.id}`}
>
  <div class="chapter-line">
    <span class="chapter-number">{number}</span>
    <h2 id={`chapter-${block.id}`}>{scene.title}</h2>
    <span class="chapter-kicker">{scene.kicker}</span>
  </div>
  <div class="command-line">
    <span class="prompt"><span>guest</span>@{branding.terminalHost}<span>:~$</span></span><code
      >{playing ? command.slice(0, presentation.commandChars) : command}</code
    >{#if playing && presentation.phase === 'typing'}<span class="cursor" aria-hidden="true">▌</span
      >{/if}
  </div>
  {#if !playing || presentation.phase !== 'typing'}
    <section class="result-box">
      <header>
        <span class="result-label"
          >{content.task.result}<small>{block.durationMs.toFixed(0)} ms</small></span
        ><button
          class="detail-button"
          data-detail-trigger={block.id}
          aria-controls={selected ? `detail-${block.id}` : undefined}
          aria-expanded={selected}
          onclick={() => ondetail(block.id)}
          >{content.controls.detail}<span aria-hidden="true">{selected ? '−' : '+'}</span></button
        >
      </header>
      <dl class="result-rows">
        {#each rows as o, i}{#if !playing || i < presentation.rows}<div>
              <dt>{label(o.probeId)}</dt>
              <dd class:unavailable={!hasUsableValue(o)} title={preview(o)}>
                {preview(o)}
              </dd>
              <span class="result-status" title={statusLabel(o)}
                >{hasUsableValue(o) ? (o.status === 'partial' ? '~' : 'OK') : '—'}</span
              >
            </div>{/if}{/each}
      </dl>
      {#if block.observations.length > rows.length}<div class="result-more">
          {interpolate(content.nav.moreFields, { count: block.observations.length - rows.length })}
        </div>{/if}
      {#if block.restored}<div class="restored-label">↳ {content.nav.restored}</div>{/if}
    </section>
    {#if block.scene === 'network' && (!playing || ['reading', 'dialogue', 'more', 'ready'].includes(presentation.phase))}<NetworkEvidence
        {block}
      />{/if}
    {#if selected && !wide}<Detail {block} {onclose} interaction={inspection} />{/if}
    {#if !playing || ['dialogue', 'more', 'ready'].includes(presentation.phase)}
      <div class="observer-turns">
        {#each replies as reply, replyIndex (reply.start)}
          <div
            class={reply.terminal ? 'terminal-record' : 'observer-voice'}
            data-reply-start={reply.start}
            data-reading={reply.start === 0
              ? `${block.id}-analysis`
              : `${block.id}-reply-${reply.start}`}
            tabindex="-1"
            role="group"
            aria-labelledby={`speaker-${block.id}-${reply.start}`}
          >
            <div class="speaker" id={`speaker-${block.id}-${reply.start}`}>
              {#if reply.terminal}
                <span class="mono">[ {content.nav.history} ]</span>
              {:else}
                <span class="flower" aria-hidden="true"></span><strong
                  >{content.nav.observer}</strong
                ><span>{content.nav.observerRole}</span>{#if replyIndex === 0}<i
                    >{block.narrationSource === 'ai'
                      ? content.nav.narrationAi
                      : block.narrationFallback
                        ? content.nav.narrationAiFallback
                        : content.nav.narrationTemplate}</i
                  >{/if}{/if}
            </div>
            {#if replyIndex === 0 && block.narrationSource === 'template' && block.narrationFallback}<p
                class="narration-source"
              >
                {content.nav.narrationFallbackReasons[block.narrationFallback]}
              </p>{/if}
            <div
              class="dialogue-text"
              aria-hidden={playing &&
                presentation.phase === 'dialogue' &&
                replyIndex === replies.length - 1}
            >
              {#each reply.lines as line, lineIndex (line.index)}<p
                  data-reading={`${block.id}-paragraph-${line.index}`}
                  tabindex="-1"
                >
                  {line.text}{#if playing && presentation.phase === 'dialogue' && replyIndex === replies.length - 1 && lineIndex === reply.lines.length - 1}<span
                      class="cursor"
                      aria-hidden="true">▎</span
                    >{/if}
                </p>{/each}
            </div>
          </div>
        {/each}
        <p class="sr-only" aria-live="polite" aria-atomic="true">
          {playing && presentation.phase === 'ready'
            ? content.nav.analysisReady
            : playing && presentation.phase === 'more'
              ? content.nav.analysisPageReady
              : ''}
        </p>
      </div>
    {/if}
    {#if !playing || presentation.phase === 'ready'}
      <div class="chapter-actions">
        {#if guesses.length && (canFeedback || questioning) && (!playing || presentation.phase === 'ready')}
          <div class="guess-conversation">
            <button
              id={`${block.id}-guess-button`}
              class="guess-button"
              aria-expanded={questioning}
              aria-controls={questioning ? `${block.id}-guess-reply` : undefined}
              onclick={() => question()}
              disabled={!canFeedback}>{guessCopy.button}</button
            >
            {#if questioning}
              <section
                id={`${block.id}-guess-reply`}
                data-reading={`${block.id}-guess-reply`}
                tabindex="-1"
                aria-labelledby={`${block.id}-guess-heading`}
                class="guess-reply"
              >
                <h3 id={`${block.id}-guess-heading`}>
                  {content.nav.observer} · {selectedGuess
                    ? guessCopy.topics[selectedGuess].label
                    : guessCopy.choose}
                </h3>
                {#if selectedGuess}
                  <p>{guessCopy.acknowledge}</p>
                  {#each guessReply(selectedGuess, block) as line}<p>{line}</p>{/each}
                  <p class="tiny-note">{guessCopy.local}</p>
                  <div class="guess-actions">
                    <button onclick={() => closeQuestion()}>{guessCopy.dismiss}</button>
                    {#if guesses.length > 1}<button
                        onclick={() => {
                          selectedGuess = null;
                        }}>{guessCopy.other}</button
                      >{/if}
                    {#if rejectedGuesses.includes(selectedGuess)}<button
                        disabled={!canFeedback}
                        onclick={() => closeQuestion(true)}>{guessCopy.undo}</button
                      >{/if}
                  </div>
                {:else}
                  <div class="guess-choices">
                    {#each guesses as topic}<button
                        disabled={!canFeedback}
                        onclick={() => question(topic)}>{guessCopy.topics[topic].label}</button
                      >{/each}
                  </div>
                  <button onclick={() => closeQuestion()}>{guessCopy.dismiss}</button>
                {/if}
              </section>
            {/if}
          </div>
        {/if}
        {#if ['privacy', 'summary'].includes(block.scene) && block.findings.length && (!playing || presentation.phase === 'ready')}
          <details class="summary-findings">
            <summary
              >{interpolate(content.nav.summaryEvidence, { count: block.findings.length })}</summary
            >
            {@render findingCards()}
          </details>
        {/if}
        <details class="chapter-question" bind:open={explaining} ontoggle={readExplanation}>
          <summary id={`${block.id}-explain-button`} data-reading-action="explain">
            {replyLabel(block.scene, 'explain', 0, replySeed, block.id)}
          </summary>
          {#if explanation}
            <section
              class="observer-voice chapter-explanation"
              data-reading={`${block.id}-explanation`}
              tabindex="-1"
              aria-labelledby={`${block.id}-explain-heading`}
            >
              <div class="speaker">
                <span class="flower" aria-hidden="true"></span><strong
                  >{content.nav.observer}</strong
                ><span>{content.nav.observerRole}</span>
              </div>
              <h3 id={`${block.id}-explain-heading`}>{explanationCopy.title}</h3>
              {#if explanation.empty}<p>{explanation.empty}</p>{/if}
              {@render explanationSections(explanation.sections.slice(0, 3))}
              {#if explanation.sections.length > 3}
                <details class="explanation-more">
                  <summary
                    >{interpolate(explanationCopy.more, {
                      count: explanation.sections.length - 3,
                    })}</summary
                  >
                  {@render explanationSections(explanation.sections.slice(3))}
                </details>
              {/if}
              <button class="text-button" onclick={() => ondetail(block.id)}
                >{explanationCopy.detail}</button
              >
              <button
                class="text-button"
                onclick={async () => {
                  explaining = false;
                  await tick();
                  document
                    .getElementById(`${block.id}-explain-button`)
                    ?.focus({ preventScroll: true });
                }}>{explanationCopy.close}</button
              >
            </section>
          {/if}
        </details>
      </div>
    {/if}
    {#if block.scene === 'summary' && (!playing || presentation.phase === 'ready')}
      <ProfilingDemo
        narration={rejectedGuesses.length ? undefined : block.profileNarration}
        {onread}
        observations={Object.fromEntries(
          block.observations.map((observation) => [observation.probeId, observation]),
        )}
        id={block.id}
      />
    {/if}{/if}
</article>

<style>
  .terminal-record {
    padding-left: clamp(14px, 1.5vw, 25px);
    border-left: 2px solid var(--line);
  }
  .terminal-record .speaker .mono {
    display: inline;
    color: var(--mint);
    font-size: 0.8125rem;
  }
  .terminal-record .dialogue-text p {
    color: var(--muted);
    font-size: 0.9rem;
    line-height: 1.7;
    margin: 3px 0;
  }
  .terminal-record + .terminal-record {
    margin-top: -22px;
  }
  .terminal-record + .terminal-record .speaker {
    position: absolute;
    clip-path: inset(50%);
    height: 1px;
    overflow: hidden;
  }
  .chapter-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0 24px;
    padding-left: clamp(14px, 1.5vw, 25px);
  }
  .chapter-actions > * {
    min-width: 0;
    max-width: 100%;
  }
  .chapter-actions > details[open],
  .chapter-actions > .guess-conversation:has(.guess-reply) {
    flex-basis: 100%;
  }
  .chapter-actions > details > summary {
    min-height: 44px;
  }
  .chapter-question {
    margin: 0;
  }
  .chapter-question > summary {
    width: fit-content;
    max-width: 100%;
    cursor: pointer;
    padding: 10px 0;
    font-size: 0.9375rem;
    color: var(--lavender);
    line-height: 1.6;
  }
  .chapter-question > summary::marker {
    color: var(--pink, #c69ab9);
  }
  .chapter-explanation {
    margin-top: 16px;
  }
  .chapter-explanation h3 {
    margin: 20px 0 10px;
    font-size: 15px;
  }
  .chapter-explanation h4 {
    margin: 0 0 8px;
    font-size: 14px;
  }
  .chapter-explanation p {
    margin: 0 0 12px;
  }
  .explanation-evidence {
    padding: 14px 0;
    border-top: 1px solid var(--line);
  }
  .explanation-evidence p:last-child {
    margin-bottom: 0;
  }
  .explanation-more {
    margin: 12px 0 16px;
  }
  .explanation-more summary {
    cursor: pointer;
    padding: 8px 0;
  }
  .observer-turns {
    display: grid;
    gap: 22px;
    margin: 24px 0 12px;
  }
  .guess-conversation {
    margin: 0;
  }
  .guess-button {
    min-height: 44px;
    padding: 6px 0;
    border: 0;
    background: transparent;
    color: var(--amber);
    font-size: 0.9375rem;
  }
  .guess-reply {
    margin-top: 16px;
    padding: 16px;
    border-left: 2px solid var(--lavender, #c5afd6);
    background: var(--panel);
  }
  .guess-reply h3 {
    margin: 0 0 12px;
    font-size: 14px;
    color: var(--lavender, #c5afd6);
  }
  .guess-reply p {
    margin: 0 0 12px;
    font-size: var(--body, 15px);
    line-height: 1.85;
    overflow-wrap: anywhere;
  }
  .guess-reply .tiny-note {
    font-size: 12px;
  }
  .guess-actions,
  .guess-choices {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 12px;
  }
  .guess-reply button {
    min-height: 44px;
    max-width: 100%;
    white-space: normal;
  }
  .dialogue-text p {
    margin: 0 0 1em;
  }
  .dialogue-text p:last-child {
    margin-bottom: 0;
  }
  .summary-findings {
    margin-top: 0;
  }
  .summary-findings > summary {
    cursor: pointer;
    padding: 10px 0;
    color: var(--lavender, #c5afd6);
    font-size: 14px;
    line-height: 1.7;
  }

  .confidence-details {
    margin-top: 10px;
    font-size: 13px;
    line-height: 1.8;
  }
  .confidence-details summary {
    cursor: pointer;
    color: #baa5c8;
    padding: 6px 0;
  }
  .confidence-details strong {
    display: block;
    font-size: 12px;
    margin-top: 8px;
  }
  .confidence-details ul {
    margin: 4px 0 10px;
    padding-left: 20px;
  }
  .observer-voice .narration-source {
    margin: 0 0 12px;
    font-size: 12px;
    line-height: 1.7;
    color: var(--muted, #a99bb4);
  }
</style>
