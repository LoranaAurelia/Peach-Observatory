<script lang="ts">
  import { labelSeparator, english } from '../../../../packages/config/locale';
  import { content, interpolate } from '../../../../packages/story/content';
  import { networkProviders, type NetworkProviderId } from '../../../../packages/network/providers';
  let { ids, stunUrls }: { ids: NetworkProviderId[]; stunUrls: string[] } = $props();
  const c = content.network;
  let groups = $derived(
    [
      { name: c.providerGroups.ipquery, providers: ids.filter((id) => id === 'ipquery') },
      { name: c.providerGroups.china, providers: ids.filter((id) => id === 'route-cn') },
      {
        name: c.providerGroups.routes,
        providers: ids.filter((id) => ['route-de', 'route-us', 'route-sg'].includes(id)),
      },
      { name: c.providerGroups.echo, providers: ids.filter((id) => id.startsWith('echo-')) },
    ].filter((group) => group.providers.length),
  );
  const googleStun = (url: string) => /^stuns?:stun\.l\.google\.com(?::[0-9]{1,5})?$/i.test(url);
  let stunName = $derived(
    [
      ...(stunUrls.some(googleStun) ? [c.providerGroups.googleStun] : []),
      ...(stunUrls.some((url) => !googleStun(url)) ? [c.providerGroups.customStun] : []),
    ].join(' / '),
  );
  let names = $derived(
    [...groups.map((group) => group.name), ...(stunUrls.length ? [stunName] : [])].join(
      english ? ', ' : '、',
    ),
  );
  let count = $derived(ids.length + stunUrls.length);
</script>

{#if count}
  <h3>{c.contactsTitle}</h3>
  <p class="provider-brief">{interpolate(c.providerSummary, { names, count })}</p>
  <h3>{c.visibilityTitle}</h3>
  {#if ids.some((id) => networkProviders[id].execution === 'browser')}<p>
      {c.providerBrowser}
    </p>{/if}
  {#if ids.includes('ipquery')}<p>{c.providerServer}</p>{/if}
  {#if stunUrls.length}<p>{c.webrtcBoundary}</p>{/if}
  {#if ids.some((id) => networkProviders[id].execution === 'browser') || stunUrls.length}
    <h3>{c.localTitle}</h3>
    <p>
      {c.providerLocal}
    </p>{/if}
  <details class="provider-list">
    <summary>{c.providerDetails}</summary>
    {#each groups as group}
      <details class="provider-group">
        <summary
          ><strong>{group.name}</strong><span
            >{interpolate(c.providerEndpoints, { count: group.providers.length })}</span
          ></summary
        >
        {#each group.providers as id}
          {@const provider = networkProviders[id]}
          <section class="provider-entry">
            <h3>{provider.name}</h3>
            <p>{provider.purpose}</p>
            <p><strong>{c.providerData}{labelSeparator}</strong>{provider.dataSent}</p>
            <p>
              <strong>{c.providerEndpoint}{labelSeparator}</strong><code>{provider.endpoint}</code>
            </p>
            <p><strong>{c.providerLimits}{labelSeparator}</strong>{provider.limits}</p>
            <a href={provider.docsUrl} target="_blank" rel="noopener noreferrer"
              >{id === 'route-cn' ? c.chinaDocs : c.providerDocs} ↗</a
            >
          </section>
        {/each}
      </details>
    {/each}
    {#if stunUrls.length}
      <details class="provider-group">
        <summary
          ><strong>{stunName}</strong><span
            >{interpolate(c.providerEndpoints, { count: stunUrls.length })}</span
          ></summary
        >
        <div class="provider-entry">
          <p>{c.stunPurpose}</p>
          <ul>
            {#each stunUrls as url}<li><code>{url}</code></li>{/each}
          </ul>
          <p>{c.stunLimits}</p>
        </div>
      </details>
    {/if}
  </details>
{:else}
  <p>{c.providerNone}</p>
{/if}

<style>
  h3 {
    font-size: 0.94rem;
    margin: 18px 0 4px;
    color: var(--lavender);
  }
  .provider-brief {
    color: var(--text, #d7cddd);
  }
  .provider-list {
    margin: 16px 0;
    border-top: 1px solid var(--line);
    padding: 12px;
  }
  summary {
    cursor: pointer;
    line-height: 1.8;
    overflow-wrap: anywhere;
  }
  summary:focus-visible {
    outline: 2px solid var(--pink, #cba6c7);
    outline-offset: 4px;
  }
  .provider-group {
    margin: 12px 0 0;
    padding: 10px;
    border-top: 1px solid var(--line, #413048);
  }
  .provider-group summary span {
    font-size: 0.875rem;
    margin-left: 10px;
  }
  .provider-entry {
    margin-top: 12px;
    padding-top: 12px;
    border-top: 1px dashed var(--line, #413048);
  }
  .provider-entry h3 {
    font-size: 14px;
    margin: 0 0 8px;
    line-height: 1.7;
  }
  .provider-entry p {
    margin: 8px 0;
  }
  .provider-entry code {
    overflow-wrap: anywhere;
    white-space: normal;
  }
  .provider-entry a {
    display: inline-block;
    margin-top: 6px;
  }
  .provider-entry ul {
    padding-left: 20px;
  }
</style>
