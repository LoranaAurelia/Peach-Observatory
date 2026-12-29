/** Match production's single clock read so a boundary fixture cannot become
 * 24 hours plus one millisecond while its two fields are being evaluated. */
export function sessionLifetime() {
  const createdAt = Date.now();
  return { createdAt, expiresAt: createdAt + 86400000 };
}
