import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ObservationSchema } from '../packages/contracts';
import { evaluate } from '../packages/rules';
import { networkSignals } from '../packages/story/network-analysis';
import { coarseProfileFacts } from '../packages/story/profile-analysis';
import { permissionAnalysis } from '../packages/story/permission-analysis';
import { locationComparison } from '../packages/story/location-comparison';
import { advertisingProfile } from '../packages/story/advertising-profile';
import { hasUsableValue } from '../packages/story/observations';
import permissionCopy from '../content/locales/zh-CN/scenes/permission-analysis.json';
import {
  copyMatrixCatalog,
  createCopyMatrixCase,
  copyMatrixCaseById,
  matrixCaseId,
  MATRIX_CASE_COUNT,
  MATRIX_AXIS_NAMES,
  supplementalCopyCatalog,
  supplementalCopyCases,
  type MatrixAxes,
} from './copy-matrix-catalog';

const axes: MatrixAxes = {
  device: 'phone',
  locale: 'zh-shanghai',
  network: 'no-consent',
  permission: 'none',
  retention: 'live',
};
const make = (changes: Partial<MatrixAxes> = {}) => createCopyMatrixCase({ ...axes, ...changes });
const ids = (changes: Partial<MatrixAxes>) =>
  evaluate(make(changes).observations).map((finding) => finding.id);

test('copy matrix axes are finite, disjoint and reproducible, with valid observation statuses', () => {
  assert.equal(MATRIX_CASE_COUNT, 13440);
  const seen = new Set<string>();
  for (const axis of MATRIX_AXIS_NAMES) {
    assert.equal(
      new Set(copyMatrixCatalog[axis].map((entry) => entry.id)).size,
      copyMatrixCatalog[axis].length,
    );
    for (const item of copyMatrixCatalog[axis]) {
      const sample = make({ [axis]: item.id });
      assert.deepEqual(copyMatrixCaseById(sample.id), sample);
      assert.equal(matrixCaseId(sample.axes), sample.id);
      for (const observation of Object.values(sample.observations)) {
        assert.equal(
          ObservationSchema.safeParse(observation).success,
          true,
          `${axis}/${item.id}/${observation.probeId}`,
        );
      }
      seen.add(sample.id);
    }
  }
  assert.ok(seen.size > 30);
  assert.throws(() => copyMatrixCaseById('bad'));
  assert.throws(() => make({ network: 'made-up' }));
  assert.equal(make({ device: 'unknown' }).observations.ua, undefined);
  assert.equal(make({ locale: 'missing' }).observations.languages, undefined);
  assert.equal(make({ network: 'no-consent' }).observations.network, undefined);
  assert.equal(make({ permission: 'none' }).observations.camera, undefined);
});

test('directed supplemental cases trigger missing branches without expanding the Cartesian product', () => {
  assert.equal(MATRIX_CASE_COUNT, 13440);
  const supplemental = [...supplementalCopyCases()];
  assert.equal(supplemental.length, supplementalCopyCatalog.length);
  assert.equal(new Set(supplemental.map((item) => item.id)).size, supplemental.length);
  for (const item of supplemental) {
    assert.deepEqual(copyMatrixCaseById(item.id), item);
    const definition = supplementalCopyCatalog.find((entry) => entry.id === item.id)!;
    for (const observation of Object.values(item.observations))
      assert.ok(
        ObservationSchema.safeParse(observation).success,
        `${item.id}/${observation.probeId}`,
      );
    const findings = evaluate(item.observations);
    for (const absent of definition.absentFindings ?? [])
      assert.ok(
        !findings.some((finding) => finding.id === absent),
        `${item.id}: forbidden ${absent}`,
      );
    for (const expected of definition.expectedFindings ?? [])
      assert.ok(
        findings.some((finding) => finding.id === expected),
        `${item.id}: ${expected}`,
      );
    for (const expected of definition.expectedClaims ?? [])
      assert.ok(
        findings.some((finding) => finding.claimKey === expected),
        `${item.id}: ${expected}`,
      );
    const marketing = advertisingProfile(item.observations);
    for (const expected of definition.expectedAdvertisingTags ?? [])
      assert.ok(
        marketing.tags.some((tag) => tag.id === expected),
        `${item.id}: ${expected}`,
      );
  }
  assert.throws(() => copyMatrixCaseById('edge__unknown'));
  const redactedPlace = copyMatrixCaseById('edge__geo-place-redacted');
  assert.equal(redactedPlace.observations.geolocation.value, undefined);
  assert.equal(redactedPlace.observations.geolocation.reasonCode, 'omitted_on_restore');
  assert.deepEqual(permissionAnalysis('geolocation', redactedPlace.observations), []);
  assert.ok(
    permissionAnalysis('geolocation', copyMatrixCaseById('edge__geo-place-fine').observations)
      .join(' ')
      .includes('黄浦区'),
  );
  assert.ok(
    !permissionAnalysis(
      'geolocation',
      copyMatrixCaseById('edge__geo-place-source-mismatch').observations,
    )
      .join(' ')
      .includes('黄浦区'),
  );
  const basic = advertisingProfile(copyMatrixCaseById('edge__desktop-basic').observations);
  assert.ok(!basic.tags.some((tag) => tag.id === 'premium'));
  const overlap = locationComparison(copyMatrixCaseById('edge__location-overlap').observations);
  assert.equal(overlap?.confidence.level, 'unknown');
});

test('device axis actually reaches phone, tablet, desktop, disguise, software, unknown, conflict and GPU-only branches', () => {
  assert.ok(ids({ device: 'phone' }).includes('likelyPhone'));
  assert.ok(ids({ device: 'tablet' }).includes('likelyTablet'));
  assert.ok(ids({ device: 'desktop' }).includes('desktopInput'));
  assert.ok(ids({ device: 'desktop-mobile' }).includes('desktopMobile'));
  assert.equal(
    coarseProfileFacts(make({ device: 'software' }).observations).graphicsClass,
    'software',
  );
  assert.ok(ids({ device: 'declaration-conflict' }).includes('workerMismatch'));
  for (const device of ['unknown', 'gpu-only'])
    assert.ok(
      !ids({ device }).some((id) =>
        ['likelyPhone', 'likelyTablet', 'desktopInput', 'desktopMobile'].includes(id),
      ),
    );
  assert.equal(
    coarseProfileFacts(make({ device: 'gpu-only' }).observations).graphicsFamily,
    'nvidia',
  );
  assert.equal(
    coarseProfileFacts(make({ device: 'unknown' }).observations).browserFamily,
    undefined,
  );
});

test('network axis reaches route discrepancies and source conflict without upgrading IPv4/IPv6 or stale results', () => {
  assert.ok(ids({ network: 'domestic-split' }).includes('regionalRoutesDiffer'));
  assert.equal(
    evaluate(make({ network: 'domestic-split' }).observations).find(
      (finding) => finding.id === 'regionalRoutesDiffer',
    )?.claimKey,
    'regionalDomesticSplit',
  );
  assert.ok(ids({ network: 'rtc-difference' }).includes('publicRouteMismatch'));
  assert.ok(ids({ network: 'geo-conflict' }).includes('networkGeoConflict'));
  assert.ok(ids({ network: 'dual-stack' }).includes('dualStackReachable'));
  for (const network of ['same-exit', 'dual-stack', 'stale-routes']) {
    const actual = ids({ network });
    assert.ok(
      !actual.some((id) =>
        ['regionalRoutesDiffer', 'publicRouteMismatch', 'publicRouteFork'].includes(id),
      ),
      network,
    );
  }
  assert.ok(ids({ network: 'provider-labels' }).includes('providerProxySignal'));
  assert.ok(ids({ network: 'provider-labels' }).includes('providerHostingSignal'));
  assert.equal(
    networkSignals(make({ network: 'private-ingress' }).observations).privateIngress,
    true,
  );
  assert.deepEqual(networkSignals(make({ network: 'no-geography' }).observations).geo, {});
  assert.equal(make({ network: 'failed' }).observations.network.status, 'error');
  assert.equal(
    networkSignals(make({ network: 'timezone-only' }).observations).geo.country,
    undefined,
  );
  assert.ok(ids({ network: 'timezone-only' }).includes('networkTimezone'));
});

test('locale and permission variants hit distinct live interpretation branches', () => {
  assert.ok(ids({ locale: 'zh-shanghai' }).includes('chineseLocale'));
  for (const locale of [
    'zh-brisbane',
    'en-newyork',
    'en-shanghai',
    'timezone-only',
    'language-only',
    'missing',
  ])
    assert.ok(!ids({ locale }).includes('chineseLocale'), locale);
  for (const permission of ['denied', 'timeout']) {
    const observations = make({ permission }).observations;
    for (const kind of ['geolocation', 'camera', 'microphone']) {
      assert.equal(observations[kind].status, permission === 'denied' ? 'not_allowed' : 'timeout');
      assert.equal(hasUsableValue(observations[kind], kind), false);
    }
  }
  const cameraCases = [
    ['camera-front', permissionCopy.camera.phoneUser],
    ['camera-rear', permissionCopy.camera.phoneEnvironment],
    ['camera-virtual', permissionCopy.camera.virtual],
  ];
  for (const [permission, expected] of cameraCases)
    assert.equal(permissionAnalysis('camera', make({ permission }).observations)[0], expected);
  const fine = permissionAnalysis(
    'geolocation',
    make({ permission: 'geo-fine' }).observations,
  ).join('');
  const coarse = permissionAnalysis(
    'geolocation',
    make({ permission: 'geo-coarse' }).observations,
  ).join('');
  assert.ok(fine.includes(permissionCopy.geolocation.scales.building));
  assert.ok(coarse.includes(permissionCopy.geolocation.scales.region));
  assert.ok(
    permissionAnalysis('microphone', make({ permission: 'microphone' }).observations).includes(
      permissionCopy.microphone.bluetooth,
    ),
  );
  assert.equal(make({ permission: 'partial' }).observations.camera.status, 'partial');
  assert.ok(hasUsableValue(make({ permission: 'partial' }).observations.camera, 'camera'));
});

test('redacted axis removes sensitive evidence rather than relabeling live data, and source conflict survives location comparison', () => {
  const restored = make({
    network: 'rtc-difference',
    permission: 'geo-fine',
    retention: 'redacted',
  });
  for (const key of ['network', 'webrtc', 'geolocation']) {
    assert.notEqual(restored.originals[key].value, undefined);
    assert.equal(restored.observations[key].value, undefined);
    assert.equal(restored.observations[key].reasonCode, 'omitted_on_restore');
  }
  assert.ok(
    !evaluate(restored.observations).some((finding) =>
      ['publicRouteMismatch', 'locationComparison'].includes(finding.id),
    ),
  );
  const ordinary = make({ device: 'desktop', retention: 'redacted' });
  assert.deepEqual(ordinary.observations.preferences.value, ordinary.originals.preferences.value);
  assert.deepEqual(ordinary.observations.webgl.value, ordinary.originals.webgl.value);
  assert.equal(
    locationComparison(make({ network: 'geo-conflict', permission: 'geo-fine' }).observations)
      ?.confidence.level,
    'conflict',
  );
  assert.equal(
    locationComparison(make({ network: 'same-exit', permission: 'geo-fine' }).observations)
      ?.confidence.level,
    'conditional',
  );
});

test('matrix advertising cases exercise premium, software, mobile and route labels while all-off has none', () => {
  assert.ok(
    advertisingProfile(make({ device: 'desktop' }).observations).tags.some(
      (tag) => tag.id === 'premium',
    ),
  );
  assert.ok(
    advertisingProfile(make({ device: 'software' }).observations).tags.some(
      (tag) => tag.id === 'software',
    ),
  );
  assert.ok(
    advertisingProfile(make({ device: 'phone' }).observations).tags.some(
      (tag) => tag.id === 'mobile',
    ),
  );
  assert.ok(
    advertisingProfile(make({ network: 'domestic-split' }).observations).tags.some(
      (tag) => tag.id === 'network',
    ),
  );
  const none = advertisingProfile(
    make({ device: 'desktop', network: 'domestic-split' }).observations,
    { hardware: false, locale: false, network: false },
  );
  assert.deepEqual(none.tags, []);
  assert.deepEqual(
    none.recommendations.map((entry) => entry.id),
    ['generic', 'explore'],
  );
});
