import test from 'node:test';
import assert from 'node:assert/strict';
import type { Observation, ObservationMap } from '../packages/contracts';
import { networkContext } from '../packages/story/network-context';
import { networkSignals, networkSummary } from '../packages/story/network-analysis';
import { compose, summarizeForAi } from '../packages/story/composer';
import { evaluate } from '../packages/rules';
import { guessTopics } from '../packages/story/guess-feedback';
const at = '2026-11-07T00:00:00Z';
const row = (probeId: string, value: unknown): Observation => ({
  id: probeId,
  probeId,
  value,
  status: 'ok',
  scope: 'client_local',
  source: probeId,
  observedAt: at,
  durationMs: 0,
  snapshotId: 's',
  semantics: 'reported',
  sensitivity: 'ordinary',
});
function fixture(
  countries = ['China', 'China', 'China'],
  addresses = ['8.8.8.8', '8.8.8.8', '8.8.8.8'],
): ObservationMap {
  return {
    languages: row('languages', ['zh-CN', 'en-AU']),
    timezone: row('timezone', 'Australia/Brisbane'),
    networkRoutes: row('networkRoutes', {
      results: countries.map((country, i) => ({
        providerId: ['route-de', 'route-us', 'route-sg'][i],
        status: 'ok',
        family: 4,
        address: addresses[i],
        observedAt: at,
        durationMs: 5,
        metadata: {
          source: 'ipapi.is',
          countryName: country,
          timezone: country === 'China' ? 'Asia/Shanghai' : 'Australia/Brisbane',
        },
      })),
    }),
  };
}
const context = (o: ObservationMap) => networkContext(o, networkSignals(o));
test('Chinese preferences, Australian timezone, and China exit records yield a qualified return-route hypothesis', () => {
  const o = fixture(),
    c = context(o);
  assert.equal(c.kind, 'returnChina');
  assert.equal(c.tagged, 3);
  assert.equal(c.exits, 1);
  const text = compose('network', o, evaluate(o)).lines.join('');
  assert.match(text, /可能.*回国线路/);
  assert.match(text, /3 次标在中国/);
  assert.match(text, /同一个出口/);
  assert.doesNotMatch(text, /你住在|你人在|你的雇主|你的手机卡/);
  assert.ok(guessTopics('network', o, evaluate(o)).includes('network'));
  assert.match(networkSummary(o), /回国线路/);
});
test('Perth and China share UTC+8 yet still retain different regional settings', () => {
  const o = fixture();
  o.timezone = row('timezone', 'Australia/Perth');
  assert.equal(context(o).kind, 'returnChina');
});
test('mixed country ties are not described as a majority and endpoint Germany is not an exit country', () => {
  const o = fixture(['China', 'Australia'], ['8.8.8.8', '1.1.1.1']);
  const c = context(o);
  assert.equal(c.kind, 'mixed');
  assert.doesNotMatch(c.lines.join(''), /主要从中国|出口.*德国/);
});
test('conflicting labels for the same address are excluded instead of outvoting another country', () => {
  const o = fixture(['China', 'Australia', 'Australia'], ['8.8.8.8', '8.8.8.8', '1.1.1.1']);
  const c = context(o);
  assert.equal(c.conflicts, 1);
  assert.equal(c.tagged, 1);
  assert.equal(c.kind, 'chineseOverseasSettings');
});
test('unknown, stale and failed metadata cannot become country votes or fresh locale inferences', () => {
  const o = fixture();
  for (const r of (o.networkRoutes.value as any).results) delete r.metadata;
  assert.equal(context(o).tagged, 0);
  assert.equal(context(o).hypothesis, false);
  const stale = fixture();
  stale.timezone.observedAt = '2026-11-06T00:00:00Z';
  assert.equal(context(stale).hypothesis, false);
  const foreign = fixture();
  foreign.languages.snapshotId = 'old';
  assert.notEqual(context(foreign).kind, 'returnChina');
});
test('local composite countries do not expand AI upload scope and rejected network guesses disappear from final prose', () => {
  const o = fixture();
  const input = summarizeForAi(o, evaluate(o), 'network', ['network'], 'policy');
  assert.doesNotMatch(JSON.stringify(input), /8\.8\.8\.8|China|Brisbane.*China|countryName/);
  assert.doesNotMatch(
    compose('summary', o, evaluate(o), undefined, { rejectedGuesses: ['network'] }).lines.join(''),
    /回国线路/,
  );
});
test('regional and ingress databases disagreeing about the same IP cannot manufacture a return-China route', () => {
  const o = fixture();
  o.network = row('network', {
    ip: '8.8.8.8',
    family: 4,
    geo: { status: 'ok', country: 'AU', timezone: 'Australia/Brisbane' },
  });
  const c = context(o);
  assert.equal(c.tagged, 0);
  assert.equal(c.conflicts, 1);
  assert.equal(c.hypothesis, false);
  assert.doesNotMatch(c.lines.join(''), /回国线路/);
});
