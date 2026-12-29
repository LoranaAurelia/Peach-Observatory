import { readPresentation } from './read-presentation';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { SessionController } from '../apps/web/src/session';
import { newId, AI_FACTS_VERSION, type Session, type Observation } from '../packages/contracts';
import { content } from '../packages/story/content';
import { compose } from '../packages/story/composer';
import { checkpointSession, shareReport } from '../packages/story/privacy';
import { hasUsableValue } from '../packages/story/observations';
import { evaluate, RULE_VERSION } from '../packages/rules';

function fixture(mode: Session['mode'] = 'standard'): Session {
  const now = Date.now();
  return {
    id: newId(),
    epoch: 1,
    createdAt: now,
    expiresAt: now + 60000,
    stage: 'permissions',
    localIndex: 4,
    mode,
    history: [],
    observations: {},
    findings: [],
    checkpointEnabled: false,
    networkConsent: false,
    aiEverSent: false,
    cleanup: [],
    closed: false,
    seed: 1,
    viewport: { following: true },
    contentVersion: content.boot.version,
    ruleVersion: RULE_VERSION,
    policyVersion: '2026-11-04',
    ...(mode === 'ai' ? { aiSessionId: newId(), aiDisclosureVersion: AI_FACTS_VERSION } : {}),
  };
}

for (const mode of ['standard', 'ai'] as const) {
  test(`${mode} completed camera journey exports readable counts from the redacted report without changing live history`, async () => {
    const controller = new SessionController();
    controller.store.update((view) => ({
      ...view,
      initialized: true,
      fast: true,
      session: fixture(mode),
    }));
    const originals = ['navigator', 'isSecureContext', 'document'].map(
      (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
    );
    const originalFetch = globalThis.fetch;
    let nativeCalls = 0,
      stops = 0,
      requests = 0;
    Object.defineProperty(globalThis, 'isSecureContext', { configurable: true, value: true });
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: Object.assign(new EventTarget(), { hidden: false }),
    });
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        mediaDevices: {
          getUserMedia: async () => {
            nativeCalls++;
            return {
              getTracks: () => [
                {
                  kind: 'video',
                  label: 'PRIVATE_CAMERA_LABEL',
                  getSettings: () => ({ width: 640 }),
                  stop: () => {
                    stops++;
                  },
                },
              ],
            };
          },
        },
      },
    });
    globalThis.fetch = async (path, options) => {
      requests++;
      if (String(path) === '/api/session' && options?.method === 'DELETE')
        return Response.json({ resources: [{ resource: 'server', status: 'confirmed_deleted' }] });
      assert.equal(String(path), '/api/ai/stages');
      assert.equal(options?.method, 'POST');
      const input = JSON.parse(String(options?.body));
      return Response.json({
        id: newId(),
        status: 'accepted',
        result: {
          scenes: input.sceneIds.map((sceneId: string) => ({
            sceneId,
            intro: '咱把已有的观察记在这里。',
            outro: '已有记录可以继续核对。',
            factRefs: ['permissionSummary'],
            findingRefs: [],
            analysis: [
              {
                text: '这些权限记录展示的是浏览器这一次的反馈。它们更像一次能力检查。',
                factRefs: ['permissionSummary'],
                findingRefs: [],
              },
            ],
          })),
        },
      });
    };
    try {
      await controller.preparePermission('camera');
      await controller.permission('camera');
      await controller.finish();
      if (mode === 'ai') {
        assert.equal(get(controller.store).session!.history.at(-1)!.scene, 'permissions_summary');
        readPresentation(controller.presenter);
        await controller.next(get(controller.store).session!.history.at(-1)!.id);
      }
      readPresentation(controller.presenter);
      await controller.next(get(controller.store).session!.history.at(-1)!.id);
      assert.equal(get(controller.store).session!.stage, 'review');
      const live = get(controller.store).session!;
      const before = structuredClone(live),
        requestsBeforeExport = requests;
      assert.equal(hasUsableValue(live.observations.camera), true);
      assert.match(
        live.history.find((block) => block.scene === 'summary')!.lines.join('\n'),
        /当前能看到读数的有 1 项/,
      );

      const exported = shareReport(live);
      assert.equal(exported.redacted, true);
      assert.equal(hasUsableValue(exported.observations.camera), false);
      assert.ok(!JSON.stringify(exported).includes('PRIVATE_CAMERA_LABEL'));
      const summary = exported.history.find((block) => block.scene === 'summary')!.lines.join('\n');
      assert.match(summary, /当前能看到读数的有 0 项/);
      assert.match(summary, /这次记下了 1 项观察/);
      assert.doesNotMatch(summary, /所以，咱猜你/);
      if (mode === 'ai') {
        const permissions = exported.history
          .find((block) => block.scene === 'permissions_summary')!
          .lines.join('\n');
        assert.match(permissions, /目前没有可用读数。/);
      }
      assert.deepEqual(
        get(controller.store).session,
        before,
        'export must preserve the live report, historical IDs and evidence',
      );
      assert.equal(
        requests,
        requestsBeforeExport,
        'export must not submit or retry any server or AI request',
      );
      assert.equal(nativeCalls, 1);
      assert.equal(stops, 1);
    } finally {
      globalThis.fetch = originalFetch;
      for (const [name, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      }
      controller.destroy();
    }
  });
}

test('exported current findings use retained evidence while the original measured conclusions remain untouched', () => {
  const session = fixture();
  const canvas: Observation = {
    id: newId(),
    probeId: 'canvas',
    scope: 'client_local',
    status: 'ok',
    source: 'CanvasRenderingContext2D',
    observedAt: new Date().toISOString(),
    snapshotId: newId(),
    durationMs: 1,
    semantics: 'measured',
    sensitivity: 'identifying',
    value: { first: 'same-hash', second: 'same-hash' },
  };
  session.observations = { canvas };
  session.findings = evaluate(session.observations);
  session.history = [compose('summary', session.observations, session.findings)];
  const before = structuredClone(session);
  assert.ok(session.findings.some((finding) => finding.id === 'noConflict'));

  const exported = shareReport(session);
  assert.equal(exported.observations.canvas.value, undefined);
  assert.ok(
    !exported.findings.some((finding) => ['noConflict', 'canvasStable'].includes(finding.id)),
  );
  assert.ok(exported.findings.some((finding) => finding.id === 'insufficientEvidence'));
  assert.deepEqual(session, before);
});

test('exporting an already-redacted recovery snapshot keeps readable ordinary evidence and summary counts', () => {
  const session = fixture();
  const platform: Observation = {
    id: newId(),
    probeId: 'platform',
    scope: 'client_local',
    status: 'ok',
    source: 'Navigator.platform',
    observedAt: new Date().toISOString(),
    snapshotId: newId(),
    durationMs: 1,
    semantics: 'reported',
    sensitivity: 'ordinary',
    value: 'Linux',
  };
  session.observations = { platform };
  session.findings = evaluate(session.observations);
  session.history = [
    compose('identity', session.observations, session.findings),
    compose('summary', session.observations, session.findings),
  ];
  const checkpoint = checkpointSession(session);
  const exported = shareReport(checkpoint);
  assert.equal(exported.observations.platform.value, 'Linux');
  assert.deepEqual(exported.history[0].lines, checkpoint.history[0].lines);
  assert.match(
    exported.history.find((block) => block.scene === 'summary')!.lines.join('\n'),
    /当前能看到读数的有 1 项/,
  );
});
