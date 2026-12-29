<script lang="ts">
  import { labelSeparator } from '../../../../packages/config/locale';
  import type { DeliveryProvider } from '../../../../packages/contracts';
  import { content } from '../../../../packages/story/content';
  let { provider }: { provider: DeliveryProvider | null } = $props();
</script>

{#if provider}
  <div class="delivery-notice">
    <p>
      {content.delivery.provider}{labelSeparator}{provider.name} ·
      <a href={provider.policyUrl} target="_blank" rel="noopener noreferrer"
        >{content.delivery.policy} ↗</a
      >
    </p>
    <p>{content.delivery.visibility}</p>
    <p>{content.delivery.localBoundary}</p>
  </div>
{/if}

<style>
  .delivery-notice {
    overflow-wrap: anywhere;
  }
</style>
