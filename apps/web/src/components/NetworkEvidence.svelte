<script lang="ts">
  import { labelSeparator } from '../../../../packages/config/locale';
  import type { HistoryBlock } from '../../../../packages/contracts';
  import { networkEvidence, networkEvidenceCopy as c } from './network-evidence';
  let { block }: { block: HistoryBlock } = $props();
  let reveal = $state(false);
  let cards = $derived(networkEvidence(block.observations, reveal));
  let overview = $derived(cards.find((card) => card.overview)?.overview);
  $effect(() => {
    block.id;
    reveal = false;
  });
</script>

<section class="network-evidence" aria-label={c.title}>
  {#if overview}
    <div class="network-overview" aria-label={c.overviewTitle}>
      <p class="overview-source">{c.overviewTitle}</p>
      <dl>
        {#each overview as row}<div>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>{/each}
      </dl>
    </div>
  {/if}
  <details>
    <summary>{c.expand}</summary>
    <header>
      <h3>{c.title}</h3>
      <button class="text-button" aria-pressed={reveal} onclick={() => (reveal = !reveal)}
        >{reveal ? c.hide : c.reveal}</button
      >
    </header>
    <p>{c.intro}</p>
    <p class="network-note">{c.revealNote}</p>
    <div class="network-evidence-cards">
      {#each cards as card (card.id)}
        <article>
          <header>
            <h4>{card.title}</h4>
            <span class="network-status">{card.status}</span>
          </header>
          <p class="network-source">{c.source}{labelSeparator}{card.source}</p>
          {#if card.endpoint}<p class="network-endpoint">
              {c.endpoint}{labelSeparator}<code>{card.endpoint}</code>
            </p>{/if}
          <dl>
            {#each card.rows as row}<div>
                <dt>{row.label}</dt>
                <dd>{row.value}</dd>
              </div>{/each}
          </dl>
          {#if card.note}<p class="network-note">{card.note}</p>{/if}
        </article>
      {/each}
    </div>
  </details>
</section>

<style>
  .network-evidence {
    margin-top: 18px;
    min-width: 0;
  }
  .network-overview {
    padding: 12px 14px;
    border-top: 1px solid var(--line);
    margin-bottom: 10px;
    background: #b899ca08;
  }
  .network-overview .overview-source {
    margin: 0;
    color: var(--muted, #b5a8bf);
    font-size: 0.8125rem;
  }
  .network-overview dl {
    margin-top: 6px;
  }
  .network-overview dl > div {
    padding: 5px 0;
    border: 0;
    grid-template-columns: 76px minmax(0, 1fr);
  }
  .network-overview dd {
    font-size: 14px;
  }
  .network-evidence > details > summary {
    cursor: pointer;
    font-size: 0.9375rem;
    line-height: 1.8;
    padding: 12px;
    border-top: 1px solid var(--line);
  }
  .network-evidence > details[open] > summary {
    margin-bottom: 14px;
  }
  .network-evidence > details > summary:focus-visible {
    outline: 2px solid var(--pink, #cba6c7);
    outline-offset: 3px;
  }
  .network-evidence > details > header,
  .network-evidence article > header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px;
  }
  h3,
  h4 {
    margin: 0;
    font-weight: 550;
    font-size: 14px;
    line-height: 1.6;
  }
  .network-evidence p {
    font-size: 0.875rem;
    line-height: 1.8;
    margin: 8px 0;
    overflow-wrap: anywhere;
  }
  .network-evidence-cards {
    display: grid;
    gap: 12px;
    margin-top: 12px;
  }
  article {
    border-top: 1px solid var(--line);
    padding: 14px;
    min-width: 0;
    background: var(--panel, #1b1523);
  }
  .network-status,
  .network-source {
    font-size: 0.8125rem;
    color: var(--muted, #b5a8bf);
  }
  .network-endpoint code {
    white-space: normal;
    overflow-wrap: anywhere;
    font-size: 0.8125rem;
  }
  dl {
    margin: 10px 0 0;
  }
  dl > div {
    display: grid;
    grid-template-columns: minmax(110px, 40%) minmax(0, 1fr);
    gap: 8px;
    padding: 7px 0;
    border-top: 1px solid var(--line, #413048);
  }
  dt,
  dd {
    font-size: 0.875rem;
    line-height: 1.7;
    overflow-wrap: anywhere;
    margin: 0;
  }
  dt {
    color: var(--muted, #b5a8bf);
  }
  .network-note {
    color: var(--muted, #b5a8bf);
  }
  @media (max-width: 420px) {
    article {
      padding: 11px;
    }
    dl > div {
      grid-template-columns: minmax(92px, 39%) minmax(0, 1fr);
    }
  }
</style>
