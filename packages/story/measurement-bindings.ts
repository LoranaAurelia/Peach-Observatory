import type { AiInput } from '../contracts';

type Facts = AiInput['facts'];
const value = (facts: Facts, id: string): any => facts.find((fact) => fact.id === id)?.value;

/** Bind capacity units to the quantity they describe, not another numeral in
 * the same evidence bundle. This deliberately performs no unit conversion. */
export function measurementClaimsMatch(text: string, facts: Facts): boolean {
  const memory = value(facts, 'memory');
  const storage = value(facts, 'localInsights')?.storage;
  const connection = value(facts, 'connection');
  // Slash-separated measurements are separate clauses; preserve Mbit/s units.
  for (const clause of text.split(/[。！？；，,、（）()\n]|\/(?!s\b)|以及|并且|和|与|及/i)) {
    const labels = [...clause.matchAll(/内存(?:配额)?|存储(?:空间|配额)?|配额/g)];
    for (const match of clause.matchAll(/(\d+(?:\.\d+)?)\s*(GiB|GB)\b/gi)) {
      const start = match.index!,
        end = start + match[0].length;
      const ranked = labels
        .map((label) => ({
          kind: label[0].startsWith('内存') ? 'memory' : 'storage',
          distance:
            label.index! < start ? start - (label.index! + label[0].length) : label.index! - end,
        }))
        .sort((a, b) => a.distance - b.distance);
      // An unlabelled GiB value with both quantities present is ambiguous.
      const kind =
        ranked[0]?.kind ??
        (match[2].toLowerCase() === 'gb'
          ? 'memory'
          : memory !== undefined && !storage
            ? 'memory'
            : storage && memory === undefined
              ? 'storage'
              : undefined);
      if (
        !kind ||
        (ranked[1] &&
          ranked[0].distance === ranked[1].distance &&
          ranked[0].kind !== ranked[1].kind)
      )
        return false;
      const expected = kind === 'memory' ? memory : storage?.quotaGiB;
      if (kind === 'storage' && match[2].toLowerCase() !== 'gib') return false;
      if (typeof expected !== 'number' || Number(match[1]) !== expected) return false;
    }
    for (const match of clause.matchAll(/(\d+(?:\.\d+)?)\s*(?:ms\b|毫秒)/gi))
      if (
        !connection ||
        Number(match[1]) !== connection.rtt ||
        !/往返|延迟|时延|\bRTT\b/i.test(clause)
      )
        return false;
    for (const match of clause.matchAll(/(\d+(?:\.\d+)?)\s*(?:Mbps\b|Mbit\/s\b)/gi))
      if (
        !connection ||
        Number(match[1]) !== connection.downlink ||
        /上行|上传|往返|延迟|时延|\bRTT\b/i.test(clause)
      )
        return false;
  }
  return true;
}
