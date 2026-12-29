import test from 'node:test';
import assert from 'node:assert/strict';
import { deviceAssessment } from '../packages/story/device-assessment';
import { coarseProfileFacts, profileAnalysis } from '../packages/story/profile-analysis';
import { systemConflict } from '../packages/story/identity-signals';
import { evaluate } from '../packages/rules';
import { compose } from '../packages/story/composer';
import { localAnalysis } from '../packages/story/local-analysis';
import type { Observation, ObservationMap } from '../packages/contracts';
const row = (probeId: string, value: unknown): Observation => ({
  id: probeId,
  probeId,
  value,
  status: 'ok',
  scope: 'client_local',
  source: probeId,
  observedAt: '2026-11-07T00:00:00Z',
  durationMs: 0,
  snapshotId: 's',
  semantics: 'reported',
  sensitivity: 'ordinary',
});
function tablet(): ObservationMap {
  return Object.fromEntries(
    Object.entries({
      ua: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36',
      platform: 'Linux x86_64',
      input: { touchPoints: 5, coarse: true, fine: false, hover: false },
      viewport: { width: 1200, height: 800 },
      webgl: { renderer: 'Adreno (TM) 740' },
    }).map(([k, v]) => [k, row(k, v)]),
  );
}
test('desktop-mode Linux tablet becomes an Android hypothesis, not a confirmed Linux computer or a forged Android fact', () => {
  const o = tablet();
  assert.equal(deviceAssessment(o)?.kind, 'linuxAndroidTablet');
  assert.equal(deviceAssessment(o)?.hypothesis, true);
  assert.equal(coarseProfileFacts(o).systemFamily, 'Linux');
  assert.match(compose('identity', o, evaluate(o)).lines.join(''), /更像.*Android 平板/);
  assert.doesNotMatch(profileAnalysis(o).join(''), /一台 Linux 电脑/);
});
test('Android Client Hints refine a generic Linux declaration without a false tampering conflict', () => {
  const o = tablet();
  o.uaHints = row('uaHints', { platform: 'Android', architecture: 'arm', bitness: '64' });
  assert.equal(systemConflict(o), undefined);
  assert.equal(coarseProfileFacts(o).systemFamily, 'Android');
  assert.equal(deviceAssessment(o)?.shape, 'tablet');
  assert.ok(evaluate(o).some((x) => x.id === 'likelyTablet'));
});
test('touchscreen ChromeOS with a mobile GPU does not become Android desktop mode', () => {
  const o = tablet();
  o.ua = row(
    'ua',
    'Mozilla/5.0 (X11; CrOS aarch64 16000.0.0) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36',
  );
  assert.equal(deviceAssessment(o)?.kind, 'chromeOS');
  assert.equal(coarseProfileFacts(o).systemFamily, 'ChromeOS');
  assert.ok(!evaluate(o).some((x) => x.id === 'desktopMobile'));
});
test('Linux touch alone, pointer hybrids, and desktop GPU do not identify Android', () => {
  for (const mutate of [
    (o: ObservationMap) => {
      delete o.webgl;
    },
    (o: ObservationMap) => {
      o.webgl = row('webgl', { renderer: 'Intel Iris' });
    },
    (o: ObservationMap) => {
      o.input = row('input', { touchPoints: 5, coarse: true, fine: true, hover: true });
    },
  ]) {
    const o = tablet();
    mutate(o);
    assert.ok(!deviceAssessment(o)?.kind.startsWith('linuxAndroid'));
  }
});
test('desktop Safari plus multi-touch can suggest iPad but mouse-only Safari cannot', () => {
  const o = tablet();
  o.ua = row('ua', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Version/18.0 Safari/605.1.15');
  assert.equal(deviceAssessment(o)?.kind, 'ipadDesktop');
  o.input = row('input', { touchPoints: 0, coarse: false, fine: true, hover: true });
  assert.notEqual(deviceAssessment(o)?.kind, 'ipadDesktop');
});
test('stale, different-snapshot, missing and contradictory device clues are not joined', () => {
  const o = tablet();
  o.webgl.snapshotId = 'old';
  assert.notEqual(deviceAssessment(o)?.kind, 'linuxAndroidTablet');
  o.webgl.snapshotId = 's';
  o.webgl.observedAt = '2026-11-06T00:00:00Z';
  assert.notEqual(deviceAssessment(o)?.kind, 'linuxAndroidTablet');
  delete o.ua;
  assert.equal(deviceAssessment(o), undefined);
  const conflict = tablet();
  conflict.uaHints = row('uaHints', { platform: 'Windows' });
  assert.equal(deviceAssessment(conflict)?.kind, 'conflict');
});
test('explicit tablet shape survives a narrow window but a desktop mobile=false bit alone does not identify a tablet', () => {
  const o = tablet();
  o.viewport = row('viewport', { width: 390, height: 700 });
  o.uaHints = row('uaHints', { platform: 'Android', formFactors: ['Tablet'], mobile: false });
  assert.equal(deviceAssessment(o)?.shape, 'tablet');
  assert.ok(
    evaluate(o)
      .find((f) => f.id === 'likelyTablet')
      ?.evidenceIds.includes('uaHints'),
  );
  o.uaHints = row('uaHints', { platform: 'Linux', mobile: false });
  delete o.webgl;
  assert.equal(deviceAssessment(o)?.shape, undefined);
});
test('Windows version and ARM details require matching fresh Client Hints; NT 10 alone cannot identify Windows 10', () => {
  const o = tablet();
  o.ua = row('ua', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0');
  assert.doesNotMatch(localAnalysis('identity', o).join(''), /Windows 10|Windows 11/);
  for (const [version, phrase] of [
    ['13.0.0', 'Windows 11'],
    ['10.0.0', 'Windows 10'],
    ['11.0.0', ''],
  ]) {
    o.uaHints = row('uaHints', {
      platform: 'Windows',
      platformVersion: version,
      architecture: 'arm',
      bitness: '64',
    });
    const text = localAnalysis('identity', o).join('');
    if (phrase) assert.ok(text.includes(phrase));
    else assert.doesNotMatch(text, /Windows 10|Windows 11/);
    assert.match(text, /ARM64/);
  }
  o.uaHints.observedAt = '2026-11-06T00:00:00Z';
  assert.doesNotMatch(localAnalysis('identity', o).join(''), /Windows 10|Windows 11|ARM64/);
});
