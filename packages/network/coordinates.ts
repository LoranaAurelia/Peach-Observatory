export interface NetworkCoordinates {
  latitude: number;
  longitude: number;
}

/** IP databases provide an approximate network centroid, never device GPS.
 * Keep only a complete finite pair; 0/0 is commonly a missing-value marker. */
export function normalizeNetworkCoordinates(
  latitude: unknown,
  longitude: unknown,
): NetworkCoordinates | undefined {
  if (
    typeof latitude !== 'number' ||
    !Number.isFinite(latitude) ||
    latitude < -90 ||
    latitude > 90 ||
    typeof longitude !== 'number' ||
    !Number.isFinite(longitude) ||
    longitude < -180 ||
    longitude > 180 ||
    (latitude === 0 && longitude === 0)
  )
    return undefined;
  return { latitude, longitude };
}
