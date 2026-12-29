import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeIpapiMetadata, RouteMetadataSchema } from '../packages/network/route-metadata';

const anonymous = {
  // Synthetic fixture. Use a public resolver address in place of a visitor IP.
  ip: '9.9.9.9',
  is_bogon: false,
  company: 'Proxad / Free SAS',
  asn: 'AS12322 Free SAS',
  city: 'Goven',
  region: 'Brittany',
  country: 'France',
  lat: 48.0063,
  lon: -1.84667,
  timezone: 'Europe/Paris',
  docs: 'https://ipapi.is/free-tier.html?ref=api',
};

test('current keyless ipapi response yields attributed ownership and country metadata without extra fields', () => {
  const result = normalizeIpapiMetadata(anonymous, anonymous.ip);
  assert.deepEqual(result, {
    source: 'ipapi.is',
    company: 'Proxad / Free SAS',
    asn: 12322,
    organization: 'Free SAS',
    city: 'Goven',
    region: 'Brittany',
    countryName: 'France',
    timezone: 'Europe/Paris',
  });
  assert.equal(RouteMetadataSchema.safeParse(result).success, true);
  for (const key of [
    'ip',
    'address',
    'country',
    'countryCode',
    'companyType',
    'isMobile',
    'isVpn',
    'isResidential',
    'lat',
    'lon',
    'docs',
  ])
    assert.equal(key in result!, false, key);
});

test('route ownership attaches only to the same public address, including equivalent mapped IPv4', () => {
  assert.equal(normalizeIpapiMetadata(anonymous, '1.1.1.1'), undefined);
  assert.equal(normalizeIpapiMetadata({ ...anonymous, ip: '127.0.0.1' }, '127.0.0.1'), undefined);
  assert.equal(normalizeIpapiMetadata({ ...anonymous, is_bogon: true }, anonymous.ip), undefined);
  assert.equal(normalizeIpapiMetadata(anonymous, `::ffff:${anonymous.ip}`)?.asn, 12322);
  assert.equal(normalizeIpapiMetadata([anonymous], anonymous.ip), undefined);
  assert.equal(normalizeIpapiMetadata(null, anonymous.ip), undefined);
});

test('unknown anonymous fields stay absent and do not imply residential or no-proxy classifications', () => {
  assert.equal(
    normalizeIpapiMetadata(
      {
        ip: anonymous.ip,
        company: null,
        asn: null,
        city: null,
        region: null,
        country: null,
        timezone: null,
        lat: null,
        lon: null,
      },
      anonymous.ip,
    ),
    undefined,
  );
  const result = normalizeIpapiMetadata(
    {
      ...anonymous,
      company: '',
      asn: 'AS0 invalid',
      city: 1,
      region: '\u202ehidden',
      country: 'x'.repeat(161),
      timezone: 'not/a/timezone',
      is_vpn: false,
      is_mobile: false,
      type: 'isp',
    },
    anonymous.ip,
  );
  assert.equal(result, undefined);
});

test('keyed nested fields and organization types are never silently substituted for the anonymous contract', () => {
  const result = normalizeIpapiMetadata(
    {
      ip: anonymous.ip,
      company: { name: 'Acme', type: 'isp' },
      asn: { asn: 12322, org: 'Free SAS', type: 'hosting' },
      location: { country_code: 'FR', country: 'France', city: 'Goven', timezone: 'Europe/Paris' },
      is_datacenter: true,
      is_proxy: false,
    },
    anonymous.ip,
  );
  assert.equal(result, undefined);
});

test('ASN is bounded and malformed optional strings do not discard valid sibling fields', () => {
  for (const asn of [
    'AS4294967296 bad',
    'AS-1 bad',
    'AS12.3 bad',
    12322,
    { asn: 12322 },
    'AS0123 bad',
  ]) {
    const result = normalizeIpapiMetadata(
      { ip: anonymous.ip, company: 'Free SAS', asn },
      anonymous.ip,
    )!;
    assert.equal(result.asn, undefined);
    assert.equal(result.organization, undefined);
    assert.equal(result.company, 'Free SAS');
  }
  assert.deepEqual(
    normalizeIpapiMetadata({ ip: anonymous.ip, asn: 'AS4294967295' }, anonymous.ip),
    { source: 'ipapi.is', asn: 4294967295 },
  );
  assert.deepEqual(
    normalizeIpapiMetadata(
      { ip: anonymous.ip, asn: 'AS12322 bad\u0000name', country: ' France ' },
      anonymous.ip,
    ),
    { source: 'ipapi.is', asn: 12322, countryName: 'France' },
  );
  assert.equal(
    RouteMetadataSchema.safeParse({ source: 'somewhere', countryName: 'France' }).success,
    false,
  );
  assert.equal(
    RouteMetadataSchema.safeParse({ source: 'ipapi.is', companyType: 'isp' }).success,
    false,
  );
});
