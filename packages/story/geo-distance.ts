/** Distance between reported points on a mean-radius Earth; not a geocoder. */
export function haversineKm(
  latitudeA: number,
  longitudeA: number,
  latitudeB: number,
  longitudeB: number,
): number | undefined {
  if (
    ![latitudeA, longitudeA, latitudeB, longitudeB].every(Number.isFinite) ||
    Math.abs(latitudeA) > 90 ||
    Math.abs(latitudeB) > 90 ||
    Math.abs(longitudeA) > 180 ||
    Math.abs(longitudeB) > 180
  )
    return undefined;
  const radians = (value: number) => (value * Math.PI) / 180;
  const deltaLatitude = radians(latitudeB - latitudeA),
    deltaLongitude = radians(longitudeB - longitudeA);
  const haversine =
    Math.sin(deltaLatitude / 2) ** 2 +
    Math.cos(radians(latitudeA)) * Math.cos(radians(latitudeB)) * Math.sin(deltaLongitude / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.sqrt(Math.min(1, Math.max(0, haversine))));
}
