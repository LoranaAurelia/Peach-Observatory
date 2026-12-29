import test from 'node:test';
import assert from 'node:assert/strict';
import { compose } from '../packages/story/composer';
import { redactObservation } from '../packages/story/privacy';
import { content } from '../packages/story/content';
import { newId, type Observation, type ObservationMap } from '../packages/contracts';

function media(kind: 'camera' | 'microphone', status: 'ok' | 'partial' = 'ok'): Observation {
  return {
    id: newId(),
    probeId: kind,
    status,
    scope: `permission.${kind}`,
    source: 'MediaDevices.getUserMedia',
    observedAt: new Date().toISOString(),
    snapshotId: 'permission-sample',
    durationMs: 1,
    semantics: 'reported',
    sensitivity: 'sensitive',
    value: { tracks: [{ kind: kind === 'camera' ? 'video' : 'audio' }], tracksStopped: true },
  };
}

test('completed permission records without retained readings do not become failed requests in either summary', () => {
  const geo: Observation = {
    ...media('camera'),
    id: newId(),
    probeId: 'geolocation',
    scope: 'permission.geolocation',
    value: { latitude: 31, longitude: 121, accuracy: 20, timestamp: Date.now() },
  };
  for (const live of [
    { camera: media('camera') },
    { camera: media('camera'), microphone: media('microphone', 'partial'), geolocation: geo },
  ]) {
    const restored: ObservationMap = Object.fromEntries(
      Object.entries(live).map(([kind, observation]) => [kind, redactObservation(observation)]),
    );
    for (const scene of ['permissions_summary', 'summary'] as const) {
      const block = compose(scene, restored, []),
        text = block.lines.join('\n');
      assert.match(text, /都记着“已读取”或“取得部分结果”/);
      assert.match(text, /目前没有可用读数。/);
      assert.match(text, /敏感原值没存下来/);
      assert.doesNotMatch(text, /弹窗前失败|请求走到了哪一步|本页尝试了|其中 0 项保留|另有 0 项/);
      if (scene === 'permissions_summary')
        assert.equal(block.lines[0], content.variants.permissionsRecordedLead);
      assert.equal(block.observations.length, Object.keys(live).length);
    }
  }
});

test('mixed readable and omitted successful permission records retain both state and current readable count', () => {
  const observations: ObservationMap = {
    camera: media('camera'),
    microphone: redactObservation(media('microphone', 'partial')),
  };
  for (const scene of ['permissions_summary', 'summary'] as const) {
    const text = compose(scene, observations, []).lines.join('\n');
    assert.match(text, /(?:记录里有 2 项实验试过|试过的 2 项实验|记录里的 2 项实验)/);
    assert.match(text, /目前有 1 项保留了可用读数/);
    assert.match(text, /另有 1 项没有尝试记录/);
    assert.match(text, /敏感原值没存下来/);
    assert.doesNotMatch(text, /弹窗前失败|本页尝试了|其中 0 项保留|另有 0 项/);
  }
});
