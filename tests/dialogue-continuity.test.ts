import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyReviewFixtures } from './copy-review-fixtures';
import { compose } from '../packages/story/composer';
import { evaluate } from '../packages/rules';
import { permissionAnalysis } from '../packages/story/permission-analysis';
import { profileAnalysis } from '../packages/story/profile-analysis';
import { alternativeLanguage } from '../packages/story/language-label';

const phone = () => structuredClone(copyReviewFixtures.phone.observations);

test('the spoken language alternative skips duplicate locales without changing the ordered evidence', () => {
  const o = phone();
  o.languages.value = ['zh-CN', 'zh', 'zh-Hant', 'en-AU', 'ja-JP'];
  const before = structuredClone(o);
  const block = compose('locale', o, evaluate(o));
  assert.match(block.lines[1], /中文版.*英文/);
  assert.doesNotMatch(block.lines[1], /日文|zh-|en-AU/);
  assert.deepEqual(o, before);
  for (const tags of [
    ['zh-TW', 'zh-CN'],
    ['fr-CA', 'fr'],
    ['en', 'xx-YY'],
    ['xx', 'en'],
  ])
    assert.equal(alternativeLanguage(tags), undefined);
  o.languages.reasonCode = 'omitted_on_restore';
  assert.doesNotMatch(compose('locale', o, evaluate(o)).lines.join(''), /中文版|英文/);
});

test('only matching, unretracted preferences personalise the invitation', () => {
  const o = phone();
  o.preferences.value = { dark: true, reducedMotion: true };
  const read = (rejected: string[] = []) => profileAnalysis(o, rejected).join('');
  assert.match(read(), /邀请函.*东八区.*深色.*花瓣/);
  assert.doesNotMatch(read(['display']), /深色|花瓣/);
  assert.doesNotMatch(read(['locale']), /邀请函|花瓣/);
  o.preferences.snapshotId = 'unrelated';
  assert.doesNotMatch(read(), /深色|花瓣/);
  o.preferences.snapshotId = o.languages.snapshotId;
  o.preferences.value = { dark: false, reducedMotion: true };
  assert.match(read(), /花瓣/);
  assert.doesNotMatch(read(), /深色/);
});

test('one microphone settings paragraph covers partial and full results without implying missing switches', () => {
  const o = structuredClone(copyReviewFixtures.desktop.observations);
  const read = (settings: Record<string, number | boolean>) => {
    o.microphone.value = { tracksStopped: true, tracks: [{ kind: 'audio', settings }] };
    const lines = permissionAnalysis('microphone', o);
    assert.equal(lines.length, 2);
    assert.match(lines[1], /音频输入已经停止.*没有录音/);
    assert.doesNotMatch(lines[0], /undefined|\{|\}|，，/);
    return lines[0];
  };
  assert.match(read({ channelCount: 2, sampleRate: 48000 }), /两个声道.*48000 Hz/);
  const single = read({ channelCount: 1, sampleRate: 44100, noiseSuppression: true });
  assert.match(single, /单声道.*44100 Hz.*降噪开着/);
  assert.doesNotMatch(single, /两个开关|回声消除/);
  assert.match(read({ sampleRate: 16000 }), /没提供声道数.*16000 Hz/);
  assert.doesNotMatch(read({ channelCount: 2 }), /Hz/);
});

test('a route comparison explains the change once, with the address evidence still visible', () => {
  const o = copyReviewFixtures.routes.observations;
  const spoken = compose('network', o, evaluate(o)).lines.join('');
  assert.match(spoken, /中国大陆和海外.*公网地址不一样.*WebRTC.*候选/);
  assert.equal(spoken.match(/分流/g)?.length, 1);
  assert.doesNotMatch(spoken, /走出了不同的公网地址|你可能用了通往海外的代理/);
  assert.match(profileAnalysis(o).join(''), /境内外分流.*本地 IP 数据库.*澳大利亚/);
});
