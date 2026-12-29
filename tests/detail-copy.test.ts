import test from 'node:test';
import assert from 'node:assert/strict';
import type { Observation } from '../packages/contracts';
import { CopyFeedback, copyText, maskedObservationText, type CopyStatus } from '../apps/web/src/components/detail-copy';

function browser(clipboard?: { writeText: (text: string) => Promise<void> }, command: 'success' | 'false' | 'throw' = 'success') {
  const originalRange = { cloneRange: () => originalRange };
  let ranges: unknown[] = [originalRange];
  const selection = {
    get rangeCount() { return ranges.length; },
    getRangeAt: () => originalRange,
    removeAllRanges: () => { ranges = []; },
    addRange: (range: unknown) => { ranges.push(range); },
  };
  const nodes = new Set<unknown>();
  const writes: string[] = [];
  let created = 0;
  const input = {
    isConnected: true, selectionStart: 2, selectionEnd: 6, selectionDirection: 'backward',
    focus(options: FocusOptions) { assert.equal(options.preventScroll, true); doc.activeElement = this; },
    setSelectionRange(start: number, end: number, direction: string) {
      this.selectionStart = start; this.selectionEnd = end; this.selectionDirection = direction;
    },
  };
  const doc = {
    activeElement: input as unknown,
    getSelection: () => selection,
    body: { append: (node: unknown) => nodes.add(node) },
    defaultView: { navigator: { clipboard }, scrollX: 0, scrollY: 0, scrollTo() {} },
    createElement(tag: string) {
      assert.equal(tag, 'textarea');
      created++;
      const area = {
        value: '', readOnly: false, tabIndex: 0, style: { cssText: '' },
        setAttribute() {},
        focus(options: FocusOptions) { assert.equal(options.preventScroll, true); doc.activeElement = this; },
        select() {
          ranges = [{ temporary: true }];
          input.selectionStart = 0;
          input.selectionEnd = 0;
        },
        remove() { nodes.delete(this); doc.activeElement = null; },
      };
      return area;
    },
    execCommand(name: string) {
      assert.equal(name, 'copy');
      const area = doc.activeElement as { value: string };
      writes.push(area.value);
      if (command === 'throw') throw new Error('blocked');
      return command === 'success';
    },
  };
  return {
    doc: doc as unknown as Document, raw: doc, input, nodes, writes,
    get created() { return created; },
    assertRestored() {
      assert.equal(doc.activeElement, input);
      assert.deepEqual(ranges, [originalRange]);
      assert.deepEqual([input.selectionStart, input.selectionEnd, input.selectionDirection], [2, 6, 'backward']);
      assert.equal(nodes.size, 0);
    },
  };
}

test('HTTP fallback copies during the click and restores focus plus page/input selections', async () => {
  const h = browser();
  const result = copyText('masked text', h.doc);
  assert.deepEqual(h.writes, ['masked text'], 'fallback runs before yielding the gesture');
  assert.equal(await result, true);
  h.assertRestored();
});

test('Clipboard API success avoids touching DOM selections', async () => {
  const writes: string[] = [];
  const h = browser({ async writeText(text) { writes.push(text); } });
  assert.equal(await copyText('safe payload', h.doc), true);
  assert.deepEqual(writes, ['safe payload']);
  assert.equal(h.created, 0);
  h.assertRestored();
});

test('Clipboard API denial falls back without claiming an unsupported copy succeeded', async () => {
  for (const command of ['success', 'false', 'throw'] as const) {
    const h = browser({ async writeText() { throw new Error('NotAllowedError'); } }, command);
    assert.equal(await copyText('safe payload', h.doc), command === 'success');
    assert.deepEqual(h.writes, ['safe payload']);
    h.assertRestored();
  }
});

test('late Clipboard API denial preserves the focus the user has since chosen', async () => {
  let reject!: (reason?: unknown) => void;
  const h = browser({ writeText: () => new Promise((_, fail) => { reject = fail; }) });
  const pending = copyText('safe payload', h.doc);
  const other = { isConnected: true, focus() { h.raw.activeElement = this; } };
  h.raw.activeElement = other;
  reject(new Error('permission denied'));
  assert.equal(await pending, true);
  assert.equal(h.raw.activeElement, other);
  assert.equal(h.nodes.size, 0);
});

test('an invalidated copy cannot start a fallback write after its API request rejects', async () => {
  let reject!: (reason?: unknown) => void;
  const h = browser({ writeText: () => new Promise((_, fail) => { reject = fail; }) });
  const aborter = new AbortController();
  const pending = copyText('old result', h.doc, aborter.signal);
  aborter.abort();
  reject(new Error('denied after changing results'));
  assert.equal(await pending, false);
  assert.deepEqual(h.writes, []);
  assert.equal(h.created, 0);
  h.assertRestored();
});

test('unavailable clipboard and selection copy return failure without changing focus', async () => {
  const h = browser();
  Object.defineProperty(h.doc, 'execCommand', { value: undefined });
  assert.equal(await copyText('safe payload', h.doc), false);
  assert.equal(h.created, 0);
  h.assertRestored();
});

test('copy payload always masks network and permission values while preserving permitted ordinary facts', () => {
  const base: Observation = {
    id: 'o', probeId: 'network', scope: 'network_observation', status: 'ok',
    source: 'test', observedAt: new Date().toISOString(), durationMs: 1,
    snapshotId: 'snapshot', semantics: 'reported', sensitivity: 'identifying',
  };
  const observations: Observation[] = [
    { ...base, value: { ip: '203.0.113.45', headers: { 'user-agent': 'sensitive-agent' } } },
    { ...base, id: 'geo', probeId: 'geolocation', scope: 'permission.geolocation', sensitivity: 'sensitive', value: { latitude: 51.501, longitude: -0.142, accuracy: 5 } },
    { ...base, id: 'platform', probeId: 'platform', scope: 'client_local', sensitivity: 'ordinary', value: 'Linux' },
  ];
  const text = maskedObservationText(observations);
  const parsed = JSON.parse(text);
  assert.equal(parsed[0].value, undefined);
  assert.equal(parsed[1].value, undefined);
  assert.equal(parsed[0].reasonCode, 'masked_in_view');
  assert.equal(parsed[2].value, 'Linux');
  for (const secret of ['203.0.113.45', 'sensitive-agent', '51.501', '-0.142']) assert.equal(text.includes(secret), false);
  assert.equal((observations[0].value as { ip: string }).ip, '203.0.113.45', 'revealed original remains unchanged');
});

test('late copy completion cannot cancel or overwrite the next result feedback', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const statuses: CopyStatus[] = [];
  const resolve = new Map<string, (result: boolean) => void>();
  const feedback = new CopyFeedback((status) => statuses.push(status), (text) => new Promise((done) => resolve.set(text, done)));
  const old = feedback.copy('A');
  feedback.reset();
  const current = feedback.copy('B');
  resolve.get('B')!(true);
  await current;
  assert.equal(statuses.at(-1), 'copied');
  resolve.get('A')!(false);
  await old;
  assert.equal(statuses.at(-1), 'copied');
  t.mock.timers.tick(2000);
  assert.equal(statuses.at(-1), 'idle', 'the current result timer survives stale completion');
});

test('reset invalidates pending work even when reopening the same result, and pending clicks are deduplicated', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const statuses: CopyStatus[] = [];
  const complete: ((result: boolean) => void)[] = [];
  const signals: AbortSignal[] = [];
  const feedback = new CopyFeedback((status) => statuses.push(status), (_, signal) => {
    signals.push(signal);
    return new Promise((done) => complete.push(done));
  });
  const old = feedback.copy('A');
  await feedback.copy('A');
  assert.equal(complete.length, 1);
  feedback.reset();
  assert.equal(signals[0].aborted, true);
  const reopened = feedback.copy('A');
  complete[0](true);
  await old;
  assert.equal(statuses.at(-1), 'pending');
  complete[1](false);
  await reopened;
  assert.equal(statuses.at(-1), 'failed');
  feedback.reset();
  const count = statuses.length;
  t.mock.timers.tick(2000);
  assert.equal(statuses.length, count, 'disposed/reset views receive no timer feedback');
});

test('unexpected copy errors become failure feedback and reset after the timeout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const statuses: CopyStatus[] = [];
  const feedback = new CopyFeedback((status) => statuses.push(status), async () => { throw new Error('unavailable'); });
  await feedback.copy('safe payload');
  assert.deepEqual(statuses, ['pending', 'failed']);
  t.mock.timers.tick(2000);
  assert.equal(statuses.at(-1), 'idle');
});
