<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import { content } from '../../../../packages/story/content';
  import { restoreDialogFocus } from './modal-focus';
  let { title, trigger = null, onclose, children }: { title: string; trigger?: HTMLElement | null; onclose: () => void; children: Snippet } = $props();
  let dialog: HTMLDialogElement;
  let heading: HTMLHeadingElement;
  let returnFocus: HTMLElement | null;
  let closing = false;
  function close() {
    if (closing) return;
    closing = true;
    onclose();
  }
  onMount(() => {
    returnFocus = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    dialog.showModal();
    // Focus a neutral heading; never default to a consent/permission action.
    heading.focus({ preventScroll: true });
    return () => {
      closing = true;
      dialog.close();
      restoreDialogFocus(returnFocus, dialog);
    };
  });
</script>

<dialog bind:this={dialog} aria-label={title} onclose={close} oncancel={(event) => { event.preventDefault(); close(); }}>
  <div class="modal-heading">
    <h2 bind:this={heading} tabindex="-1">{title}</h2>
    <button class="icon-button" onclick={close} aria-label={content.controls.close}>×</button>
  </div>
  <div class="modal-content">{@render children()}</div>
</dialog>
