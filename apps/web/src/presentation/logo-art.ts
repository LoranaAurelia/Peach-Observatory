/** ANSI Shadow uses this small alphabet. Draw its cells instead of relying on
 * OS fallback fonts to agree about the width of block and box-drawing glyphs. */
const cellWidth = 10;
const cellHeight = 16;
const supported = new Set([' ', '█', '▀', '▄', '═', '║', '╔', '╗', '╚', '╝', '·']);

export interface LogoArt {
  columns: number;
  rows: number;
  width: number;
  height: number;
  blocks: string;
  lines: string;
}

export function createLogoArt(text: string): LogoArt | null {
  const rows = text.trimEnd().split('\n');
  const columns = Math.max(0, ...rows.map((row) => [...row].length));
  if (!columns || rows.some((row) => [...row].some((char) => !supported.has(char)))) return null;
  const blocks: string[] = [],
    lines: string[] = [];
  rows.forEach((row, rowIndex) =>
    [...row].forEach((char, columnIndex) => {
      const x = columnIndex * cellWidth,
        y = rowIndex * cellHeight;
      const rectangle = (left: number, top: number, width: number, height: number) =>
        blocks.push(`M${x + left},${y + top}h${width}v${height}h${-width}Z`);
      const line = (...points: [number, number][]) =>
        lines.push(points.map(([px, py], i) => `${i ? 'L' : 'M'}${x + px},${y + py}`).join(''));
      switch (char) {
        case '█':
          rectangle(0, 0, 10, 16);
          break;
        case '▀':
          rectangle(0, 0, 10, 8);
          break;
        case '▄':
          rectangle(0, 8, 10, 8);
          break;
        case '·':
          rectangle(4, 7, 2, 2);
          break;
        case '═':
          line([0, 5], [10, 5]);
          line([0, 11], [10, 11]);
          break;
        case '║':
          line([3, 0], [3, 16]);
          line([7, 0], [7, 16]);
          break;
        case '╔':
          line([10, 5], [3, 5], [3, 16]);
          line([10, 11], [7, 11], [7, 16]);
          break;
        case '╗':
          line([0, 5], [7, 5], [7, 16]);
          line([0, 11], [3, 11], [3, 16]);
          break;
        case '╚':
          line([3, 0], [3, 11], [10, 11]);
          line([7, 0], [7, 5], [10, 5]);
          break;
        case '╝':
          line([7, 0], [7, 11], [0, 11]);
          line([3, 0], [3, 5], [0, 5]);
          break;
      }
    }),
  );
  return {
    columns,
    rows: rows.length,
    width: columns * cellWidth,
    height: rows.length * cellHeight,
    blocks: blocks.join(''),
    lines: lines.join(''),
  };
}

export function selectLogoArt(full: LogoArt | null, split: LogoArt | null, availableWidth: number) {
  if (!full || !split) return null;
  // Start with the short layout before ResizeObserver's first delivery. The
  // measured layout depends only on available space, never loaded font metrics.
  const narrow = availableWidth <= 0 || full.columns * 6.6 > availableWidth;
  const art = narrow ? split : full;
  const width = Math.min(
    availableWidth > 0 ? availableWidth : art.columns * 8.5,
    art.columns * 8.5,
  );
  // Extremely long custom names remain readable as ordinary wrapped text.
  return width / art.columns < 4.5 ? null : { art, narrow, width };
}
