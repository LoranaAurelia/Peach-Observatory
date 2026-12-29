import test from 'node:test';
import assert from 'node:assert/strict';
import { copyReviewFixtures } from './copy-review-fixtures';
import { compose } from '../packages/story/composer';
import { evaluate } from '../packages/rules';
import { content } from '../packages/story/content';

test('hardware speaks the model once and leaves the driver string in Details', () => {
  const map = structuredClone(copyReviewFixtures.desktop.observations);
  const renderer =
    'ANGLE (NVIDIA, NVIDIA GeForce RTX 5080 (0x00000000) Direct3D11 vs_5_0 ps_5_0, D3D11)';
  map.webgl.value = { renderer };
  const hardware = compose('hardware', map, evaluate(map));
  const words = hardware.lines.join('');
  assert.equal(words.match(/RTX 5080/g)?.length, 1);
  assert.doesNotMatch(words, /ANGLE|Direct3D11|0x00000000/);
  assert.deepEqual(hardware.observations.find((o) => o.probeId === 'webgl')?.value, { renderer });
});

test('a long unidentified renderer stays in the result without an invented model', () => {
  const map = structuredClone(copyReviewFixtures.desktop.observations);
  const renderer = 'ANGLE (Unknown, VERY_LONG_RENDERER_STRING_FOR_DISPLAY_ONLY, Unknown)';
  map.webgl.value = { renderer };
  const hardware = compose('hardware', map, evaluate(map));
  assert.doesNotMatch(hardware.lines.join(''), /VERY_LONG|RTX|Radeon/);
  assert.match(hardware.lines[0], /详情/);
  assert.deepEqual(hardware.observations.find((o) => o.probeId === 'webgl')?.value, { renderer });
});

test('permission review names the optional AI data and distinguishes place lookup', () => {
  const words = content.scenes.permissions_summary.lines.join('');
  assert.match(words, /略过坐标、地名和设备原名/);
  assert.match(words, /AI.*精度.*距离.*音视频设置/);
  assert.match(words, /选择查地名.*坐标.*BigDataCloud/);
  assert.doesNotMatch(words, /设置不进入 AI/);
});

test('report keeps status, scope and cleanup outside the narrator’s conclusions', () => {
  const map = copyReviewFixtures.phone.observations;
  const report = compose('summary', map, evaluate(map));
  const notes = report.reportRows?.map((index) => report.lines[index]);
  assert.ok(notes);
  assert.equal(notes.length, 4);
  assert.match(notes[0], /当前能看到读数/);
  assert.ok(notes.includes(content.variants.summaryNoPermissions));
  assert.ok(notes.includes(content.variants.summaryNetworkSkipped));
  assert.match(notes.at(-1)!, /清理临时进度/);
  assert.doesNotMatch(notes.join(''), /Android|手机|Chrome|Adreno/);
  assert.ok(!compose('display', map, evaluate(map)).reportRows);
});

test('blocked permission states never produce a spoken zero-count request', () => {
  const map = structuredClone(copyReviewFixtures.phone.observations);
  map.permissions = {
    ...map.privacy,
    probeId: 'permissions',
    id: 'permission-count',
    value: { camera: 'denied', microphone: 'denied', geolocation: 'denied' },
  };
  const read = () => compose('privacy', map, evaluate(map)).lines.join('');
  assert.match(read(), /3 项权限不允许/);
  assert.doesNotMatch(read(), /0 项需要|0 项得先问/);
  map.permissions.value = { camera: 'denied', microphone: 'prompt', geolocation: 'denied' };
  assert.match(read(), /2 项权限不允许.*1 项得先问你/);
});
