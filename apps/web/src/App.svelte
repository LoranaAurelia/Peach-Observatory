<script lang="ts">
  import {
    labelSeparator,
    english,
    uiLocale,
    language,
    switchLanguage,
    needsOriginalLanguage,
    displayBranding,
  } from '../../../packages/config/locale';
  import { onMount, tick } from 'svelte';
  import { get } from 'svelte/store';
  import { publicConfig } from '../../../packages/config/public';
  import { content, type SceneId, interpolate } from '../../../packages/story/content';
  import { shareReport } from '../../../packages/story/privacy';
  import { formatQuotaWindow, formatDuration } from './format';
  import {
    mayHaveSubmittedAi,
    clearConfirmation,
    cleanupStatus,
    cleanupUnconfirmed,
  } from './disclosure';
  import type { PermissionKind } from '../../../packages/contracts';
  import { locationPlaceProvider } from '../../../packages/network/geolocation-place';
  import { SessionController, canRenewAi } from './session';
  import { ScrollController } from './viewport/controller';
  import { inspectTerminalInteraction } from './viewport/interaction';
  import { replyLabel } from './player/reply-label';
  import Logo from './components/Logo.svelte';
  import Telemetry from './components/Telemetry.svelte';
  import Result from './components/Result.svelte';
  import Detail from './components/Detail.svelte';
  import { DetailState } from './components/detail-state';
  import Modal from './components/Modal.svelte';
  import Busy from './components/Busy.svelte';
  import DeliveryNotice from './components/DeliveryNotice.svelte';
  import NetworkProviders from './components/NetworkProviders.svelte';
  const engine = new SessionController();
  const inspection = new DetailState();
  const view = engine.store;
  const presentation = engine.presenter.store;
  let scrollElement: HTMLElement;
  let scrollContent: HTMLElement;
  let scroll: ScrollController | undefined;
  let checkpoint = $state(true);
  let selected = $state<string | null>(null);
  let wide = $state(false);
  let following = $state(true);
  let modal = $state<'help' | 'ai' | 'permission' | 'clear' | null>(null);
  let modalTrigger = $state<HTMLElement | null>(null);
  let permissionKind = $state<PermissionKind>('geolocation');
  let permissionState = $state('unknown');
  let gateReady = $state(false);
  let bootReady = $state(false);
  let dismissedRecovery = $state(false);
  let compact = $state(false);
  const greeting = content.boot.motd[Math.floor(Math.random() * content.boot.motd.length)];
  const c = content.controls,
    n = content.nav;
  let branding = $derived(displayBranding($view.runtime.branding, uiLocale));
  let session = $derived($view.session);
  let last = $derived(session?.history.at(-1));
  let selectedBlock = $derived(session?.history.find((b) => b.id === selected));
  let chapter = $derived(
    session
      ? last
        ? content.scenes[last.scene as SceneId].title
        : (n as any)[session.stage] || n.local
      : n.entry,
  );
  let recovery = $derived(
    !session &&
      !dismissedRecovery &&
      ($view.candidate.status === 'candidate' || $view.candidate.status === 'incompatible'),
  );
  let statusLabel = $derived.by(() => {
    if (recovery) return n.recoveryLabel;
    if (!session || $view.permissionResultPending || $presentation.phase !== 'ready')
      return chapter;
    const stage = session.stage;
    return stage === 'review' || stage === 'network_gate' || stage === 'permissions'
      ? n[stage]
      : chapter;
  });
  let gateKey = $derived(
    [session?.stage, last?.id, $view.busy, $presentation.phase, $presentation.page, modal].join(
      ':',
    ),
  );
  $effect(() => {
    gateKey;
    gateReady = false;
    const t = setTimeout(() => (gateReady = true), publicConfig.gateDelayMs);
    return () => clearTimeout(t);
  });
  $effect(() => {
    const description = branding.description;
    let meta = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    if (!meta) {
      meta = document.createElement('meta');
      meta.name = 'description';
      document.head.append(meta);
    }
    meta.content = description;
  });
  onMount(() => {
    void engine.init();
    const media = matchMedia('(min-width:1120px) and (min-height:501px)');
    const update = () => (wide = media.matches);
    update();
    media.addEventListener('change', update);
    scroll = new ScrollController(scrollElement, scrollContent);
    scroll.onChange = (v) => (following = v);
    const vis = () => {
      if (document.hidden) void engine.persist();
    };
    const leave = (e: PageTransitionEvent) => void engine.suspend(!e.persisted);
    window.addEventListener('pagehide', leave);
    document.addEventListener('visibilitychange', vis);
    const id = setTimeout(() => (bootReady = true), publicConfig.bootMs);
    const resume = () => void engine.resume();
    const keyboard = (event: KeyboardEvent) => {
      if (
        event.repeat &&
        ['Enter', ' '].includes(event.key) &&
        event.target instanceof Element &&
        event.target.closest('button')
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
      if (event.key === 'Escape' && !modal) closeDetail();
      if (
        ['ArrowLeft', 'ArrowRight'].includes(event.key) &&
        event.target instanceof HTMLButtonElement
      ) {
        const group = event.target.closest('.choice-row, .entry-actions, .experiment-grid');
        if (!group) return;
        const buttons = [...group.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
        const index = buttons.indexOf(event.target);
        if (index < 0) return;
        event.preventDefault();
        buttons[
          (index + (event.key === 'ArrowRight' ? 1 : buttons.length - 1)) % buttons.length
        ]?.focus();
      }
    };
    window.addEventListener('pageshow', resume);
    window.addEventListener('keydown', keyboard, true);
    return () => {
      clearTimeout(id);
      window.removeEventListener('pageshow', resume);
      window.removeEventListener('keydown', keyboard, true);
      window.removeEventListener('pagehide', leave);
      document.removeEventListener('visibilitychange', vis);
      media.removeEventListener('change', update);
      scroll?.destroy();
      inspection.close();
      engine.destroy();
    };
  });
  function closeDetail() {
    const id = selected;
    selected = null;
    inspection.close();
    if (id) {
      const trigger = [
        ...document.querySelectorAll<HTMLButtonElement>('[data-detail-trigger]'),
      ].find((button) => button.dataset.detailTrigger === id);
      trigger?.focus({ preventScroll: wide && !compact });
    }
  }
  async function detail(id: string) {
    if (selected === id) {
      closeDetail();
      return;
    }
    inspection.select(id);
    selected = id;
    scroll?.inspect();
    await tick();
    const panel = document.getElementById(`detail-${id}`);
    if (!panel) return;
    panel.focus({ preventScroll: true });
    if (!wide || compact) {
      const bounds = scrollElement.getBoundingClientRect();
      const rect = panel.getBoundingClientRect();
      if (rect.top < bounds.top || rect.bottom > bounds.bottom) {
        // Move only the terminal viewport, leaving the surrounding page in place.
        scrollElement.scrollTop += rect.top - bounds.top - 8;
      }
    }
  }
  function recordViewport() {
    scroll?.scroll();
    if (scroll && session) engine.viewport(scroll.capture());
  }
  async function restore(force = false) {
    scroll?.beginOutput();
    await engine.restore(force);
    await tick();
    scroll?.restore(get(engine.store).session?.viewport ?? { following: true });
  }
  async function start(mode: 'standard' | 'ai' = 'standard') {
    selected = null;
    inspection.close();
    await advance(() => engine.start(checkpoint, mode));
  }
  function openModal(kind: Exclude<typeof modal, null>, trigger: HTMLElement | null = null) {
    // Capture before the modal-dependent gate can disable and blur its button.
    modalTrigger =
      trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    modal = kind;
  }
  async function askPermission(kind: PermissionKind, trigger: HTMLElement) {
    permissionKind = kind;
    permissionState = 'unknown';
    openModal('permission', trigger);
    void engine.preparePermission(kind);
    try {
      const state = (await navigator.permissions.query({ name: kind as PermissionName })).state;
      if (modal === 'permission' && permissionKind === kind) permissionState = state;
    } catch {
      if (modal === 'permission' && permissionKind === kind) permissionState = 'unsupported';
    }
  }
  function confirmPermission(resolvePlace = false) {
    modal = null;
    void advance(() => engine.permission(permissionKind, resolvePlace));
  }
  function next() {
    if (last) {
      void advance(() => engine.next(last!.id));
    }
  }
  function network(allow: boolean) {
    void advance(() => engine.network(allow));
  }
  function finish() {
    selected = null;
    inspection.close();
    void advance(() => engine.finish());
  }
  async function advance(action: () => Promise<void>) {
    scroll?.beginOutput();
    await action();
    await tick();
    scroll?.output();
  }
  async function interpret() {
    if (!gateReady || !['reading', 'more'].includes($presentation.phase)) return;
    gateReady = false;
    // Explicit “接着说” opts back into following. Later user scrolling still wins.
    if ($presentation.phase === 'more') scroll?.latest();
    else scroll?.beginOutput();
    engine.presenter.continue($view.fast);
    await tick();
    scroll?.output();
  }
  async function revealChapter() {
    if (!gateReady || !last || $presentation.phase !== 'more') return;
    gateReady = false;
    scroll?.beginOutput();
    engine.presenter.skip(true);
    await tick();
    scroll?.output();
  }
  function skipPresentation() {
    scroll?.beginOutput();
    engine.presenter.skip();
  }
  function latestReading() {
    scroll?.latest();
  }

  function key(event: KeyboardEvent) {
    if (event.repeat) return;
    if (event.key === 'Escape') closeDetail();
    if (
      event.target === scrollElement ||
      (event.target instanceof HTMLElement && event.target.matches('[data-reading], [data-block]'))
    ) {
      if (event.key === 'Enter') {
        event.preventDefault();
        if (['reading', 'more'].includes($presentation.phase)) void interpret();
        else skipPresentation();
      }
      if (event.key === '?') openModal('help');
    }
  }
  function download() {
    if (!session) return;
    const blob = new Blob([JSON.stringify(shareReport(session, branding), null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${branding.reportFilePrefix}-${new Date(session.createdAt).toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
</script>

<svelte:head><title>{branding.pageTitle}</title></svelte:head>

<div class="app-shell" class:reduced={$view.fast}>
  <header class="desktop-bar">
    <div class="brand" aria-label={branding.projectName}>
      <span class="flower" aria-hidden="true"></span><b>{branding.projectName}</b><span
        class="brand-sub">{branding.projectSubtitle}</span
      >
    </div>
    <div class="bar-right">
      {#if !session}
        <button
          class="top-button language-switch"
          lang={english ? 'zh-CN' : 'en'}
          title={language.switchTitle}
          disabled={!!$view.busy}
          onclick={switchLanguage}>{language.switchLabel}</button
        >
      {/if}
      <button
        class="top-button"
        onclick={(event) => openModal('help', event.currentTarget)}
        aria-label={c.help}
        title={c.help}
      >
        <span aria-hidden="true">?</span><b class="help-label">{c.help}</b>
      </button>
      {#if wide}
        <button
          class="icon-button collapse-toggle"
          aria-pressed={!compact}
          title={c.togglePanel}
          aria-label={c.togglePanel}
          onclick={() => (compact = !compact)}
        >
          <svg width="19" height="17" viewBox="0 0 19 17" fill="none" aria-hidden="true">
            <path stroke="currentColor" stroke-width="1.5" d="M1 1h17v15H1zM12 1v15" />
            {#if !compact}<path fill="currentColor" d="M14 3h2v11h-2z" />{/if}
          </svg>
        </button>
      {/if}
    </div>
  </header>
  <div class="workbench" class:compact class:inspecting={wide && !compact && !!selectedBlock}>
    <section class="terminal">
      <div class="terminal-bar">
        <span class="terminal-tab" aria-label={`guest@${branding.terminalHost}`}
          ><b>guest</b>@{branding.terminalHost}</span
        >
        <span class="terminal-path"
          >{session ? content.boot.terminalPath : content.boot.welcomePath}</span
        >
        {#if !following && session}
          <button class="latest" onclick={latestReading}
            >{c.latest} <span aria-hidden="true">↓</span></button
          >
        {:else}
          <span class="chapter-status">
            <i class="live-dot"></i>
            {statusLabel}
          </span>
        {/if}
      </div>
      <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions (the named scroll region needs keyboard focus for native scrolling) -->
      <div
        class="scrollback"
        bind:this={scrollElement}
        onscroll={recordViewport}
        onkeydown={key}
        onpointerdown={(event) =>
          inspectTerminalInteraction(
            event.target,
            () => scroll?.inspect(),
            () => scroll?.holdOutput(),
          )}
        onfocusin={(event) =>
          inspectTerminalInteraction(
            event.target,
            () => scroll?.inspect(),
            () => scroll?.holdOutput(),
          )}
        onpointerup={() => {
          if (window.getSelection()?.toString()) scroll?.inspect();
        }}
        role="region"
        aria-label={n.terminalHistory}
        tabindex="0"
      >
        <div
          class="scroll-content"
          class:landing={!session && !recovery && !$view.notice && !$view.busy}
          bind:this={scrollContent}
        >
          {#if !$view.initialized}<div class="initializing">
              {interpolate(n.initializing, branding)}
            </div>
          {:else if !session}
            {#if $view.notice}<div class="notice" role="status">{$view.notice}</div>{/if}
            {#if $view.busy}<Busy
                kind={$view.busy}
                started={$view.taskStarted}
                oncancel={() => engine.cancel()}
              />{/if}
            {#if ($view.candidate.status === 'candidate' || $view.candidate.status === 'incompatible') && !dismissedRecovery}
              <div class="restore-card" aria-busy={!!$view.busy}>
                <div class="eyebrow">{n.recoveryLabel}</div>
                <h1>{content.recovery.title}</h1>
                <p>{content.recovery.description}</p>
                {#if $view.candidate.status === 'candidate'}<dl class="restore-meta">
                    <div>
                      <dt>{n.sessionLabel}</dt>
                      <dd>
                        {content.scenes[$view.candidate.session.history.at(-1)?.scene as SceneId]
                          ?.title ?? n.local}
                      </dd>
                    </div>
                    <div>
                      <dt>{content.recovery.savedAt}</dt>
                      <dd>{new Date($view.candidate.savedAt).toLocaleString(uiLocale)}</dd>
                    </div>
                    <div>
                      <dt>{content.recovery.expires}</dt>
                      <dd>
                        {new Date($view.candidate.session.expiresAt).toLocaleString(uiLocale)}
                      </dd>
                    </div>
                  </dl>
                  <div class="choice-row">
                    {#if needsOriginalLanguage($view.candidate.session)}
                      <p>{language.aiResume}</p>
                      <button
                        class="primary"
                        lang={english ? 'zh-CN' : 'en'}
                        onclick={switchLanguage}
                        disabled={!!$view.busy}>{language.switchLabel}</button
                      >
                    {:else if $view.locked}<p>{content.recovery.locked}</p>
                      <button class="primary" onclick={() => restore(true)} disabled={!!$view.busy}
                        >{c.takeover}</button
                      >{:else}<button
                        class="primary"
                        onclick={() => restore()}
                        disabled={!!$view.busy}>{c.restore}</button
                      >{/if}<button onclick={() => engine.discard()} disabled={!!$view.busy}
                      >{c.discard}</button
                    >
                  </div>{:else}<p>{content.recovery.incompatible}</p>
                  <button onclick={() => engine.discard()} disabled={!!$view.busy}
                    >{c.discard}</button
                  >{/if}<button class="text-button" onclick={() => (dismissedRecovery = true)}
                  >{c.entry}</button
                >
              </div>
            {:else}
              <section class="boot" class:boot-ready={bootReady || $view.fast}>
                <div class="fastfetch">
                  <div class="boot-brand">
                    <Logo {branding} />
                    <div class="boot-caption mono">
                      <span title={`${branding.terminalName} · ${branding.terminalCaption}`}
                        >{branding.terminalCaption}</span
                      ><span>{content.boot.protocol}</span>
                      <span>v{content.boot.version}</span>
                    </div>
                  </div>
                  <div class="fetch-meta mono">
                    <div>
                      <span>{content.boot.observerLabel}</span><b>{content.boot.observer}</b>
                    </div>
                    <div><span>{content.boot.shellLabel}</span><b>{content.boot.shell}</b></div>
                    <div><span>{content.boot.themeLabel}</span><b>{content.boot.theme}</b></div>
                    <div class="palette" aria-hidden="true">
                      {#each ['#675891', '#9f95ef', '#c9b2ff', '#f1a8d1', '#ffbbb2', '#f5d79b', '#90ddcb', '#90c6ff'] as color}<span
                          style:background={color}
                        ></span>{/each}
                    </div>
                  </div>
                </div>
                <div class="welcome">
                  <span class="motd-label">{content.boot.motdLabel}</span>
                  <span>{greeting}</span>
                </div>
                <div class="observer-voice entry-voice">
                  <div class="speaker">
                    <span class="flower" aria-hidden="true"></span><strong>{n.observer}</strong
                    ><span>{n.observerRole}</span>
                  </div>
                  <h1>{content.boot.exposureLead}</h1>
                  <p>{content.boot.exposureBody}</p>
                </div>
                <div class="launch">
                  <div class="entry-actions" data-output-control>
                    <button
                      class="primary"
                      disabled={!bootReady && !$view.fast}
                      onclick={() => start()}>{c.start}</button
                    >
                    {#if $view.runtime.aiEnabled}
                      <button
                        class="secondary"
                        title={n.generative}
                        disabled={!bootReady && !$view.fast}
                        onclick={(event) => openModal('ai', event.currentTarget)}>{c.ai}</button
                      >
                    {/if}
                    <label class="checkpoint-option">
                      <input type="checkbox" bind:checked={checkpoint} />
                      <span
                        >{interpolate(content.recovery.checkpoint, {
                          duration: formatDuration(publicConfig.checkpointMaxAgeSeconds),
                        })}</span
                      >
                    </label>
                  </div>
                  {#if !bootReady && !$view.fast}
                    <button class="text-button boot-skip" onclick={() => (bootReady = true)}
                      >{c.skipBoot}</button
                    >
                  {/if}
                </div>
                {#if $view.runtimeStatus === 'loading'}
                  <p class="tiny-note" role="status">{content.runtimeConfig.loading}</p>
                {:else if $view.runtimeStatus === 'error'}
                  <div class="runtime-status" role="status">
                    <p>{content.runtimeConfig.failed}</p>
                    <button class="text-button" onclick={() => void engine.refreshRuntime()}
                      >{content.runtimeConfig.retry}</button
                    >
                  </div>
                {/if}
                <div class="privacy-brief">
                  <p>{content.local.description}</p>
                  <p>{content.local.boundary} {content.boot.permissionBoundary}</p>
                  <DeliveryNotice provider={$view.runtime.deliveryProvider} />
                </div>
              </section>
            {/if}
          {:else}
            <div class="session-prologue">
              <span>{n.sessionLabel} {session.id.slice(0, 8).toUpperCase()}</span><span
                >{new Date(session.createdAt).toLocaleTimeString()}</span
              >
              <span>{session.mode === 'ai' ? n.ai : n.standard}</span>
            </div>
            {#each session.history as block, index (block.id)}<Result
                ordinal={index + 1}
                {block}
                replySeed={session.seed}
                {branding}
                presentation={$presentation}
                selected={selected === block.id}
                ondetail={detail}
                onclose={closeDetail}
                {inspection}
                canFeedback={!$view.busy &&
                  !$view.readOnly &&
                  !session.closed &&
                  $presentation.phase === 'ready'}
                rejectedGuesses={session.rejectedGuesses}
                onfeedback={(id, topic, rejected) => engine.rejectGuess(id, topic, rejected)}
                onread={(id) => scroll?.read(id)}
                wide={wide && !compact}
              />{/each}
            {#if $view.notice}<div class="notice"><span>[INFO]</span>{$view.notice}</div>{/if}
            {#if $view.error}<div class="notice warning" role="status">
                <span>[WARN]</span>{$view.error}{#if canRenewAi($view)}<button
                    onclick={() => engine.renew()}
                    disabled={!!$view.busy}>{c.renew}</button
                  >{/if}
              </div>{/if}
            {#if $view.busy}<Busy
                kind={$view.busy}
                started={$view.taskStarted}
                oncancel={() => engine.cancel()}
              />{/if}
            {#if $view.readOnly}<div class="notice warning">
                <span>[LOCK]</span>{n.readOnly}<button onclick={download}>{c.download}</button
                ><button onclick={(event) => openModal('clear', event.currentTarget)}
                  >{c.clear}</button
                >
              </div>
            {:else if !$view.busy}
              {#if ['reading', 'more'].includes($presentation.phase)}<div
                  class="reply-gate"
                  data-output-control
                >
                  <div class="eyebrow">
                    {$presentation.phase === 'more'
                      ? interpolate(n.analysisProgress, {
                          current: $presentation.page ?? 1,
                          total: $presentation.pages ?? 1,
                        })
                      : n.waiting}
                  </div>
                  <button class="reply-button" disabled={!gateReady} onclick={interpret}
                    ><span class="reply-prefix">guest ❯</span>{replyLabel(
                      last?.scene ?? '',
                      $presentation.phase === 'reading' ? 'reading' : 'more',
                      $presentation.page ?? 0,
                      session?.seed ?? 0,
                      last?.id ?? '',
                    )}<span class="reply-arrow" aria-hidden="true">↵</span></button
                  >
                  {#if $presentation.phase === 'more'}<button
                      class="expand-chapter"
                      disabled={!gateReady}
                      onclick={revealChapter}>{c.expandChapter}</button
                    >{/if}
                </div>
              {:else if $presentation.phase !== 'ready'}<div
                  class="playback-controls"
                  data-output-control
                >
                  <span class="tiny-note">{n.presenting} · {chapter}</span><button
                    onclick={skipPresentation}>{c.skip} <kbd>↵</kbd></button
                  >
                </div>
              {:else if session.stage === 'network_gate'}
                <div class="permission-gate" data-block={`gate-${session.stage}`} tabindex="-1">
                  <div class="eyebrow">{n.consentGate}</div>
                  <h2>{content.network.title}</h2>
                  <p>{content.network.dialogue}</p>
                  <div class="consent-text">
                    <p>{content.network.description}</p>
                    <NetworkProviders
                      ids={$view.runtime.networkProviders}
                      stunUrls={$view.runtime.webrtcStunUrls}
                    />
                    <p>{content.network.scope}</p>
                    <DeliveryNotice provider={$view.runtime.deliveryProvider} />
                    {#if !$view.runtime.networkAvailable}<p class="amber">
                        {n.networkUnavailable}
                      </p>{/if}
                  </div>
                  <div class="choice-row" data-output-control>
                    <button
                      class="primary"
                      disabled={!gateReady || !$view.runtime.networkAvailable}
                      onclick={() => network(true)}>{c.networkYes}</button
                    ><button disabled={!gateReady} onclick={() => network(false)}
                      >{c.networkNo}</button
                    >
                  </div>
                </div>
              {:else if session.stage === 'permissions' && !$view.permissionResultPending}
                <div class="permission-gate" data-block={`gate-${session.stage}`} tabindex="-1">
                  <div class="eyebrow">{n.permissionGate}</div>
                  <h2>{content.permissions.title}</h2>
                  <p>{content.permissions.dialogue}</p>
                  <div class="experiment-grid" data-output-control>
                    {#each ['geolocation', 'camera', 'microphone'] as kind}<button
                        class="experiment"
                        disabled={!gateReady}
                        onclick={(event) =>
                          askPermission(kind as PermissionKind, event.currentTarget)}
                        ><span class="experiment-icon"
                          >{kind === 'geolocation' ? '⌖' : kind === 'camera' ? '◉' : '◍'}</span
                        ><strong>{(content.permissions as any)[kind].title}</strong><small
                          >{session.observations[kind]
                            ? (content.task as any)[session.observations[kind].status]
                            : n.optional}</small
                        ></button
                      >{/each}
                  </div>
                  <button class="primary" data-output-control onclick={finish} disabled={!gateReady}
                    >{c.permissionsDone}</button
                  >
                </div>
              {:else if session.stage === 'review'}
                <section class="closing" data-block="gate-review" tabindex="-1">
                  <div class="eyebrow">{n.cleanupLabel}</div>
                  <h2>{content.cleanup.title}</h2>
                  <p>{content.cleanup.intro}</p>
                  <div class="cleanup-log">
                    {#each session.cleanup as item}<div>
                        <code
                          class:amber={['unconfirmed', 'failed', 'external_policy'].includes(
                            item.status,
                          )}
                          >[{['confirmed_deleted', 'not_created'].includes(item.status)
                            ? ' OK '
                            : 'INFO'}]</code
                        ><span
                          >{(content.cleanup as any)[item.resource]}<small
                            >{cleanupStatus(item)}{item.expiresAt
                              ? ' · ' + new Date(item.expiresAt).toLocaleString(uiLocale)
                              : ''}</small
                          ></span
                        >
                      </div>{/each}
                  </div>
                  <p class="muted">{content.cleanup.page}</p>
                  {#if !mayHaveSubmittedAi(session)}<p class="muted">{content.cleanup.noAi}</p>{/if}
                  {#if session.aiAdmissionOperationId || session.aiSessionId}<p class="tiny-note">
                      {content.cleanup.quotaCookie}
                    </p>{/if}
                  <p class="tiny-note">{content.cleanup.warning}</p>
                  {#if session.cleanup.some( (i) => ['unconfirmed', 'failed'].includes(i.status), )}<button
                      onclick={() => engine.retryCleanup()}>{c.retryCleanup}</button
                    >{/if}
                  <div class="goodbye">{content.cleanup.goodbye}</div>
                  <div class="choice-row">
                    <button class="primary" onclick={download}>{c.download}</button><button
                      onclick={(event) => openModal('clear', event.currentTarget)}>{c.clear}</button
                    >
                  </div>
                </section>
              {:else if last}<div class="reply-gate" data-output-control>
                  <div class="eyebrow">
                    {n.waiting}
                  </div>
                  <button class="reply-button" disabled={!gateReady} onclick={next}
                    ><span class="reply-prefix">guest ❯</span>{$view.permissionResultPending
                      ? replyLabel(last.scene, 'permissionRead', 0, session.seed, last.id)
                      : content.scenes[last.scene as SceneId].reply}<span class="reply-arrow"
                      >↵</span
                    ></button
                  >
                </div>
              {:else if session.stage === 'local'}<button
                  class="primary"
                  data-output-control
                  onclick={() => void advance(() => engine.local())}
                  disabled={!gateReady}>{c.continueLocal}</button
                >{/if}
            {/if}
          {/if}
          <div class="end-anchor" aria-hidden="true"></div>
        </div>
      </div>
      <footer class="terminal-footer">
        <div>
          <span class="footer-mode"
            >{session
              ? session.mode === 'ai'
                ? n.aiShort
                : session.networkConsent
                  ? n.networkBadge
                  : n.localBadge
              : branding.terminalName}</span
          ><span class="footer-path"
            >{session
              ? interpolate(n.blocks, { count: String(session.history.length).padStart(2, '0') })
              : content.boot.ready}</span
          ><span class="footer-storage"
            >{session
              ? $view.readOnly
                ? n.readOnlyStorage
                : session.closed
                  ? $view.busy === 'cleanup'
                    ? content.task.cleanup
                    : cleanupUnconfirmed(session)
                      ? n.cleanupPendingStorage
                      : n.finishedStorage
                  : $view.storage === 'saved'
                    ? n.saved
                    : $view.storage === 'saving'
                      ? n.saving
                      : n.memoryOnly
              : ''}</span
          >
        </div>
        <div>
          <label class="fast-toggle"
            ><input
              type="checkbox"
              checked={$view.fast}
              onchange={(e) => engine.setFast(e.currentTarget.checked)}
            />{c.fast}</label
          >{#if session && !session.closed && !$view.readOnly && session.stage !== 'summary'}<button
              class="footer-end"
              onclick={finish}
              disabled={$view.busy === 'cleanup'}>{c.finish}</button
            >{/if}
        </div>
      </footer>
    </section>
    {#if wide && !compact}<aside class="side-column">
        {#if selectedBlock}<Detail
            block={selectedBlock}
            onclose={closeDetail}
            interaction={inspection}
          />{:else}<Telemetry
            evidence={Object.keys(session?.observations ?? {}).length}
            history={session?.history.length ?? 0}
            busy={!!$view.busy}
            {following}
            fast={$view.fast}
          />
        {/if}
      </aside>{/if}
  </div>
</div>
{#if modal === 'help'}<Modal
    title={n.aboutTitle}
    trigger={modalTrigger}
    onclose={() => (modal = null)}
    ><p>{interpolate(content.help.intro, branding)}</p>
    <p>{content.help.reading}</p>
    <p>{content.help.modes}</p>
    <h3>{n.keyboardTitle}</h3>
    <dl class="keyboard-list">
      {#each content.help.keyboard as item}<div>
          <dt><kbd>{item.key}</kbd></dt>
          <dd>{item.text}</dd>
        </div>{/each}
    </dl>
    <h3>{n.privacyTitle}</h3>
    {#each content.help.privacy as p}<p>
        {interpolate(p, { duration: formatDuration(publicConfig.checkpointMaxAgeSeconds) })}
      </p>{/each}
    <DeliveryNotice provider={$view.runtime.deliveryProvider} />
    <p>{content.help.source}</p>
    <button class="primary" onclick={() => (modal = null)}>{c.close}</button></Modal
  >
{:else if modal === 'ai'}<Modal
    title={content.ai.title}
    trigger={modalTrigger}
    onclose={() => (modal = null)}
    ><p>{content.ai.description}</p>
    <p>
      {content.ai.provider} · {$view.runtime.provider} ·
      <a href={$view.runtime.policyUrl} target="_blank" rel="noopener noreferrer"
        >{content.ai.policy} ↗</a
      >
    </p>
    <h3>{content.ai.scopeLabel}</h3>
    <p>{content.ai.scope}</p>
    <p>{content.ai.optionalScope}</p>
    <h3>{content.ai.excludedLabel}</h3>
    <p>{content.ai.excluded}</p>
    <h3>{content.ai.retentionLabel}</h3>
    <p>
      {interpolate(content.ai.retention, {
        duration: formatDuration(
          Math.min(publicConfig.checkpointMaxAgeSeconds, $view.runtime.sessionMaxAgeSeconds),
        ),
      })}
    </p>
    <h3>{content.ai.verificationLabel}</h3>
    <p>{content.ai.verification}</p>
    <p>
      {interpolate(content.ai.quota, {
        window: formatQuotaWindow($view.runtime.quotaWindowSeconds),
      })}
    </p>
    <p>{content.ai.noNetwork}</p>
    <p>{content.ai.fallback}</p>
    <DeliveryNotice provider={$view.runtime.deliveryProvider} />

    <button
      class="primary"
      disabled={!gateReady}
      onclick={() => {
        modal = null;
        void start('ai');
      }}>{c.confirmAi}</button
    ></Modal
  >
{:else if modal === 'permission'}<Modal
    title={content.permissions[permissionKind].title}
    trigger={modalTrigger}
    onclose={() => {
      modal = null;
      engine.cancelPermission();
    }}
    ><p>{content.permissions[permissionKind].body}</p>
    {#if permissionKind === 'geolocation'}
      <p>{content.permissions.geolocation.lookupBody}</p>
      <details>
        <summary>{content.permissions.geolocation.lookupTitle}</summary>
        <p>{content.permissions.geolocation.lookupLimits}</p>
        <p>{content.permissions.geolocation.retention}</p>
        <p>
          {locationPlaceProvider.name} ·
          <a href={locationPlaceProvider.docsUrl} target="_blank" rel="noopener noreferrer"
            >{content.permissions.geolocation.providerDocs} ↗</a
          >
          ·
          <a href={locationPlaceProvider.privacyUrl} target="_blank" rel="noopener noreferrer"
            >{content.permissions.geolocation.providerPrivacy} ↗</a
          >
        </p>
      </details>
    {/if}
    <p class="muted">{content.permissions.cancel}</p>
    <p class="mono">
      {content.permissions.current}{labelSeparator}{permissionState === 'granted'
        ? n.permissionGranted
        : permissionState === 'denied'
          ? n.permissionDenied
          : permissionState === 'prompt'
            ? n.permissionPrompt
            : permissionState === 'unsupported'
              ? n.permissionUnsupported
              : n.permissionUnknown}
    </p>
    {#if !$view.session?.checkpointEnabled}<p class="amber">
        {content.recovery.checkpointOffHint}
      </p>{/if}
    <div class="choice-row">
      {#if permissionKind === 'geolocation'}<button
          class="secondary"
          disabled={!$view.permissionReady || !gateReady}
          onclick={() => confirmPermission(true)}
          >{content.permissions.geolocation.lookupButton}</button
        >{/if}<button
        class="primary"
        disabled={!$view.permissionReady || !gateReady}
        onclick={() => confirmPermission(false)}
        >{permissionKind === 'geolocation'
          ? content.permissions.geolocation.localButton
          : c.confirmPermission}</button
      ><button
        onclick={() => {
          modal = null;
          engine.cancelPermission();
        }}>{c.close}</button
      >
    </div></Modal
  >
{:else if modal === 'clear'}<Modal
    title={c.clear}
    trigger={modalTrigger}
    onclose={() => (modal = null)}
    ><p>{clearConfirmation(session, $view.readOnly)}</p>
    <div class="choice-row">
      <button
        class="primary"
        disabled={!gateReady}
        onclick={() => {
          modal = null;
          selected = null;
          inspection.close();
          dismissedRecovery = false;
          void engine.clear();
          scroll?.reset();
        }}>{c.clearConfirm}</button
      ><button onclick={() => (modal = null)}>{c.close}</button>
    </div></Modal
  >{/if}
