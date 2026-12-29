/** Extract a named model, without inventing a physical adapter or benchmark. */
export function graphicsModel(renderer: unknown): string | undefined {
  if (
    typeof renderer !== 'string' ||
    /SwiftShader|llvmpipe|softpipe|Software Rasterizer/i.test(renderer)
  )
    return;
  return renderer
    .match(
      /\b(?:(?:RTX|GTX)\s*\d{3,4}(?:\s*Ti)?(?:\s*SUPER)?(?:\s*Laptop\s*GPU)?|Radeon\s*(?:RX\s*)?\d{4}(?:\s*XTX|\s*XT)?|Arc\s*[AB]\d{3})\b/i,
    )?.[0]
    .replace(/\s+/g, ' ');
}
