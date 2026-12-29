import { guessCopy } from '../packages/story/guess-feedback';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ObservationMap, Session } from '../packages/contracts';
import { compose, summarizeForAi } from '../packages/story/composer';
import { localAnalysis, localInsightFacts } from '../packages/story/local-analysis';
import { profileAnalysis } from '../packages/story/profile-analysis';
import { checkpointSession, shareReport } from '../packages/story/privacy';
import { evaluate } from '../packages/rules';
import { copyMatrixCaseById } from './copy-matrix-catalog';

const fixture = (network = 'rtc-difference') =>
  copyMatrixCaseById(`phone__zh-shanghai__${network}__none__live`).observations;

function session(observations: ObservationMap): Session {
  return {
    id: 'voice-evidence-session',
    epoch: 1,
    createdAt: Date.now(),
    expiresAt: Date.now() + 60_000,
    stage: 'review',
    localIndex: 4,
    mode: 'standard',
    observations,
    findings: evaluate(observations),
    history: ['identity', 'hardware', 'summary'].map((scene) =>
      compose(scene as 'identity' | 'hardware' | 'summary', observations, evaluate(observations)),
    ),
    checkpointEnabled: true,
    networkConsent: true,
    aiEverSent: false,
    cleanup: [],
    closed: false,
    seed: 1,
    viewport: { following: true },
  };
}

test('the live story quotes a bounded declared model without sending it to AI or retaining it in prose', () => {
  const observations = fixture();
  observations.uaHints = {
    ...observations.ua,
    id: 'voice:model',
    probeId: 'uaHints',
    value: { platform: 'Android', model: 'SM-PRIVATE-VOICE-MODEL', architecture: 'arm' },
    sensitivity: 'identifying',
  };
  const live = session(observations);
  const text = live.history.map((block) => block.lines.join('')).join('\n');
  assert.match(text, /连型号都有：SM-PRIVATE-VOICE-MODEL/);
  assert.match(text, /连型号都有/);
  assert.ok(profileAnalysis(observations).some((line) => line.includes('SM-PRIVATE-VOICE-MODEL')));
  for (const stage of ['local', 'summary'] as const)
    assert.doesNotMatch(
      JSON.stringify(
        summarizeForAi(
          observations,
          evaluate(observations),
          stage,
          stage === 'local' ? ['identity'] : ['summary'],
          'voice',
        ),
      ),
      /SM-PRIVATE-VOICE-MODEL/,
    );
  assert.doesNotMatch(JSON.stringify(localInsightFacts(observations)), /SM-PRIVATE-VOICE-MODEL/);
  for (const saved of [checkpointSession(live), shareReport(live)])
    assert.doesNotMatch(JSON.stringify(saved), /SM-PRIVATE-VOICE-MODEL/);
  assert.match(
    JSON.stringify(live),
    /SM-PRIVATE-VOICE-MODEL/,
    'redaction does not mutate the live narrative',
  );
});

test('missing, malformed and oversized model strings never become a confident device name', () => {
  for (const model of [undefined, {}, ' ', '\u202eFAKE', 'NaN', '{model}', 'x'.repeat(97)]) {
    const observations = fixture();
    observations.uaHints = {
      ...observations.ua,
      probeId: 'uaHints',
      value: { platform: 'Android', model },
      sensitivity: 'identifying',
    };
    assert.doesNotMatch(localAnalysis('identity', observations).join(''), /连型号都有/);
  }
});

test('shorter conclusions still grade a route mismatch above a language and timezone guess', () => {
  const strong = fixture();
  const strongText = compose('network', strong, evaluate(strong)).lines.join('');
  assert.match(strongText, /应该用了代理或分流/);
  assert.match(strongText, /公网候选/);
  assert.match(guessCopy.networkReplies.rtc.join(''), /候选.*未必最后真的用上/);
  const weak = fixture('no-consent');
  const weakText = compose('locale', weak, evaluate(weak)).lines.join('');
  assert.match(weakText, /平时常用中文吧/);
  assert.match(guessCopy.topics.locale.lines.join(''), /旅行.*设置/);
  assert.doesNotMatch(weakText, /你(?:应该|肯定|必定)在中国|你是中国人|应该有代理/);
});

test('a hardware paragraph is recomposed when the original renderer was omitted from recovery', () => {
  const observations = fixture();
  observations.webgl = {
    ...observations.webgl,
    value: { renderer: 'PRIVATE_RENDERER_VOICE_MARKER' },
    sensitivity: 'identifying',
  };
  const live = session(observations);
  assert.match(JSON.stringify(live.history), /PRIVATE_RENDERER_VOICE_MARKER/);
  assert.doesNotMatch(JSON.stringify(checkpointSession(live)), /PRIVATE_RENDERER_VOICE_MARKER/);
  assert.doesNotMatch(JSON.stringify(shareReport(live)), /PRIVATE_RENDERER_VOICE_MARKER/);
});

test('a retained Linux compatibility platform never replaces a redacted Android system declaration', () => {
  const observations = copyMatrixCaseById(
    'phone__zh-shanghai__no-consent__none__redacted',
  ).observations;
  assert.equal(observations.platform.value, 'Linux armv8l');
  assert.equal(observations.ua.value, undefined);
  assert.doesNotMatch(profileAnalysis(observations).join(''), /你用的是 Linux|你在用.*Linux/);
});

test('identity does not first choose a system that a fresh equivalent declaration contradicts', () => {
  for (const source of ['hints', 'worker'] as const) {
    const observations = fixture('no-consent');
    const probeId = source === 'hints' ? 'uaHints' : 'worker';
    observations[probeId] = {
      ...observations.ua,
      id: `voice:${probeId}`,
      probeId,
      value:
        source === 'hints'
          ? { platform: 'Windows' }
          : { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0' },
    };
    const block = compose('identity', observations, evaluate(observations));
    assert.match(block.lines[0], /Chrome.*系统的说法前后不一样/);
    assert.doesNotMatch(block.lines[0], /Android 上的|Windows 上的/);
    assert.match(
      block.lines.join(''),
      source === 'hints' ? /这里写.*补充信息却写/ : /页面和后台.*结果不一样/,
    );
    for (const invalid of [
      { status: 'error' as const },
      { reasonCode: 'omitted_on_restore' },
      { snapshotId: 'other' },
      { observedAt: '2026-11-07T00:00:00.000Z' },
    ]) {
      const changed = { ...observations, [probeId]: { ...observations[probeId], ...invalid } };
      assert.match(
        compose('identity', changed, evaluate(changed)).lines[0],
        /Android.*浏览器是 Chrome/,
      );
    }
    observations.ua.value = 'Mozilla/5.0 (Linux; Android 16)';
    const unrecognizedBrowser = compose('identity', observations, evaluate(observations)).lines[0];
    assert.match(unrecognizedBrowser, /系统的说法前后不一样/);
    assert.doesNotMatch(unrecognizedBrowser, /咱先猜 Android|Windows 上的/);
  }
});
