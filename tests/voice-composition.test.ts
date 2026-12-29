import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compose } from '../packages/story/composer';
import { content, type SceneId } from '../packages/story/content';
import { evaluate } from '../packages/rules';
import { copyMatrixCaseById } from './copy-matrix-catalog';
import { copyReviewFixtures } from './copy-review-fixtures';

const block = (fixture: string, scene: SceneId) => {
  const observations = copyReviewFixtures[fixture].observations;
  return compose(scene, observations, evaluate(observations), undefined, { mode: 'standard' });
};

test('display preferences have one explanation and a renderer and its interpretation form one paragraph', () => {
  const display = block('phone', 'display').lines.join('\n');
  assert.equal(display.match(/配色偏好/g)?.length, 1);
  const hardware = block('phone', 'hardware').lines;
  const named = hardware.findIndex((line) => line.includes('Adreno (TM) 740'));
  const interpreted = hardware.findIndex((line) => line.includes(content.variants.hardwareMobile));
  assert.ok(named >= 0 && interpreted === named);
  const privacy = block('phone', 'privacy');
  assert.ok(privacy.findings.some((finding) => finding.id === 'likelyPhone'));
  assert.ok(!privacy.lines.includes(content.findings.likelyPhone.body));
});

test('summary distinguishes absent experiments and fully readable records without zero-count warnings', () => {
  const summary = block('phone', 'summary');
  assert.match(summary.lines[1], /咱猜你/);
  assert.match(summary.lines.join('\n'), /当前能看到读数的有 \d+ 项/);
  assert.ok(summary.lines.findIndex((line) => line.includes('当前能看到读数')) > 1);
  assert.ok(summary.lines.includes(content.variants.summaryNoPermissions));
  assert.doesNotMatch(summary.lines.join('\n'), /还有 0 项没有|0 项权限实验尝试/);
  const empty = block('empty', 'summary');
  assert.equal(empty.lines[0], content.scenes.summary.missing.lead);
  assert.doesNotMatch(empty.lines.join(''), /这些记录目前都有/);
});

test('sparse summary does not end by claiming it identified a device after saying it could not', () => {
  for (const fixture of ['partial', 'locale']) {
    const text = block(fixture, 'summary').lines.join('\n');
    assert.doesNotMatch(text, /设备这边.*咱还猜不出来/);
    assert.doesNotMatch(text, /网页已经能据这些读数猜设备|设备判断仍可能偏离/);
    assert.match(text, /拿去挑广告|咱能看出的就这些/);
  }
});

test('the editorial review fixtures cover real status values and compose complete paragraphs', () => {
  assert.equal(copyReviewFixtures.software.observations.camera.status, 'not_allowed');
  assert.match(block('software', 'camera').lines.join('\n'), /没放行/);
  for (const fixture of Object.keys(copyReviewFixtures)) {
    for (const scene of Object.keys(content.scenes) as SceneId[]) {
      const lines = block(fixture, scene).lines;
      assert.ok(lines.length >= 1, `${fixture}/${scene}: a complete short result needs no padding`);
      for (const [index, line] of lines.entries()) {
        assert.ok(line.trim(), `${fixture}/${scene}/${index}`);
        assert.doesNotMatch(line, /\{\w+\}|undefined|NaN|Infinity|\[object Object\]/);
        if (index)
          assert.notEqual(line, lines[index - 1], `${fixture}/${scene}: repeated paragraph`);
      }
    }
  }
});

test('permission review and final summary adapt to no attempts and all failed attempts', () => {
  for (const permission of ['none', 'denied']) {
    const { observations } = copyMatrixCaseById(
      `phone__zh-shanghai__no-consent__${permission}__live`,
    );
    const findings = evaluate(observations);
    const review = compose('permissions_summary', observations, findings);
    const summary = compose('summary', observations, findings);
    for (const part of [review, summary])
      assert.doesNotMatch(
        part.lines.join(''),
        /另有 0 项|0 项权限实验尝试|其中 0 项|没做过的授权实验/,
      );
    if (permission === 'none') {
      assert.equal(review.lines[0], content.variants.permissionsNoneLead);
      assert.doesNotMatch(review.lines.join(''), /刚才的权限实验多告诉/);
    } else {
      assert.equal(review.lines[0], content.variants.permissionsFailedLead);
      assert.match(review.lines.join(''), /三项.*都有尝试记录.*没有可用读数/);
      assert.match(summary.lines.join(''), /三项.*都有尝试记录/);
    }
  }
});

test('successful permission results do not inherit a failed-request explanation', () => {
  const { observations } = copyMatrixCaseById('phone__zh-shanghai__same-exit__geo-fine__live');
  for (const scene of ['permissions_summary', 'summary'] as const) {
    const text = compose(scene, observations, evaluate(observations)).lines.join('');
    assert.match(text, /(?:记录里有 1 项实验试过|试过的 1 项实验|记录里的 1 项实验)/);
    assert.doesNotMatch(text, /请求可能在系统弹窗前失败|请求也可能在系统弹窗前失败/);
  }
});
