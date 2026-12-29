import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseGeolocationPlace,
  boundGeolocationPlace,
} from '../packages/network/geolocation-place';

const point = { latitude: -27.47, longitude: 153.02 };
const response = (name: string) => ({
  ...point,
  lookupSource: 'coordinates',
  countryName: name,
  principalSubdivision: name,
  city: name,
  locality: name,
  localityInfo: { administrative: [{ name, adminLevel: 6 }] },
});

test('reverse-geocoded labels cannot be invisible, control text or JavaScript placeholders', () => {
  for (const name of [
    '\u200b',
    '\u200d\u2060\ufeff',
    '\u0085',
    '地\u009f名',
    '[object Object]',
    'Infinity',
    '-Infinity',
    'undefined',
    'null',
    'NaN',
    '{district}',
    '\u202eabc',
  ]) {
    assert.equal(parseGeolocationPlace(response(name), point), undefined, JSON.stringify(name));
    assert.equal(
      boundGeolocationPlace({
        ...point,
        place: { ...point, status: 'ok', provider: 'BigDataCloud', city: name, administrative: [] },
      }),
      undefined,
      `stored place: ${JSON.stringify(name)}`,
    );
  }
});

test('ordinary Chinese, accented, apostrophe and non-Latin locality names remain readable', () => {
  for (const name of ['上海市', 'São Paulo', 'O’Connor', 'Saint-Étienne', '東京', 'Αθήνα']) {
    const place = parseGeolocationPlace(response(name), point);
    assert.ok(place, name);
    assert.equal(place.city, name);
    assert.equal(place.locality, name);
    assert.equal(place.administrative[0].name, name);
  }
});

test('a stored place needs matching valid point coordinates and a valid provider record', () => {
  const place = parseGeolocationPlace(response('Brisbane'), point)!;
  for (const patch of [
    { latitude: point.latitude + 0.001 },
    { longitude: point.longitude - 0.001 },
    { latitude: NaN },
    { longitude: Infinity },
    { provider: 'OtherProvider' },
    { latitude: '−27.47' },
    { status: 'error' },
  ]) {
    assert.equal(boundGeolocationPlace({ ...point, place: { ...place, ...patch } }), undefined);
  }
});

test('provider descriptions, landmarks, links and returned IP fields are not copied into locality evidence', () => {
  const place = parseGeolocationPlace(
    {
      ...response('Brisbane'),
      description: 'SECRET_DESCRIPTION',
      ip: 'SECRET_IP',
      nearby: 'SECRET_LANDMARK',
      localityInfo: {
        administrative: [
          { name: 'Brisbane', adminLevel: 6, description: 'SECRET_DESCRIPTION', url: 'SECRET_URL' },
        ],
        informative: [{ name: 'SECRET_LANDMARK' }],
      },
    },
    point,
  );
  assert.ok(place);
  assert.doesNotMatch(JSON.stringify(place), /SECRET_/);
});
