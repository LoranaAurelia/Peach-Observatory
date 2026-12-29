import type { AiInput } from '../contracts';
import { measurementClaimsMatch } from './measurement-bindings';
import { permissionClaimsMatch } from './permission-claim-bindings';
type Facts = AiInput['facts'];
const value = (facts: Facts, id: string): any => facts.find((fact) => fact.id === id)?.value;

/** Only complete measurement-limit clauses are exempt from keyword bans.
 * A negation elsewhere in a paragraph must never hide an assertion before or
 * after it. These phrases also need the quantity they are limiting. */
export function withoutMeasurementLimits(text: string, facts: Facts): string {
  const cpu = value(facts, 'cpu'),
    memory = value(facts, 'memory'),
    storage = value(facts, 'localInsights')?.storage;
  return text
    .split(/([。！？；，,\n]|但是|不过|然而|但)/)
    .map((clause) => {
      const match = clause
        .trim()
        .match(
          /^(?:(?:这|这些|该|本次)(?:个)?(?:数字|读数|数值|估计|档位|配额|结果)?|它)?(?:也|并)?(?:不是|并非|不等于)(物理核心(?:数|数量)?|精确(?:装机)?内存(?:容量|大小)?|显存|磁盘容量|硬盘容量|剩余硬盘空间|存储设备容量)$/,
        );
      if (!match) return clause;
      const term = match[1];
      if (/物理核心/.test(term)) return cpu !== undefined ? '' : clause;
      if (/内存|显存/.test(term)) return memory !== undefined ? '' : clause;
      return storage ? '' : clause;
    })
    .join('');
}

export const graphicsWords: Record<string, string> = {
  adreno: 'Adreno Qualcomm 高通',
  mali: 'Mali ARM',
  powervr: 'PowerVR',
  tegra: 'Tegra NVIDIA 英伟达',
  nvidia: 'NVIDIA 英伟达',
  amd: 'AMD Radeon',
  intel: 'Intel 英特尔',
  apple: 'Apple 苹果图形',
  software: '软件渲染',
  other: '',
};
export function boundEvidenceWords(facts: Facts): string {
  const family = value(facts, 'graphicsFamily'),
    provider = value(facts, 'providerNetwork'),
    routes = value(facts, 'networkRoutes');
  const media = value(facts, 'localInsights')?.media;
  return [
    graphicsWords[family] ?? '',
    provider?.asn ? `AS${provider.asn}` : '',
    routes?.ipv4 ? 'IPv4' : '',
    routes?.ipv6 ? 'IPv6' : '',
    media && [...media.probably, ...media.maybe].includes('h264') ? 'H.264' : '',
    value(facts, 'browserFamily') === 'Chrome' ? 'Chromium' : '',
  ].join(' ');
}

/** Additional field-to-claim checks for categorical flags and public labels.
 * These do not turn general prose validation into a semantic truth proof. */
export function sourceClaimsMatch(
  text: string,
  facts: Facts,
  findingRefs: readonly string[] = [],
): boolean {
  if (!measurementClaimsMatch(text, facts)) return false;
  if (!permissionClaimsMatch(text, value(facts, 'permissionSummary'))) return false;
  const provider = value(facts, 'providerNetwork'),
    local = value(facts, 'localInsights');
  const family = value(facts, 'graphicsFamily'),
    routes = value(facts, 'networkRoutes');
  if (
    text
      .split(/[。！？；，,]/)
      .some(
        (clause) =>
          /(?:住宅|家宽|家庭宽带|企业专线|商业宽带)/.test(clause) &&
          !/不能|不代表|不等于|不证明|无法/.test(clause),
      )
  )
    return false;
  if (
    /高通|英伟达|英特尔|苹果图形/.test(text) &&
    (text.match(/高通|英伟达|英特尔|苹果图形/g) ?? []).some(
      (label) => !graphicsWords[family]?.includes(label),
    )
  )
    return false;
  if (/IPQuery|\bASN\b|\bAS\d|运营商|\bISP\b|风险分/i.test(text) && !provider) return false;
  if (
    /IPQuery/i.test(text) &&
    provider?.status !== 'ok' &&
    /标记为|标成|标注为|归类为|风险分(?:为|是)|运营商(?:为|是)/.test(text)
  )
    return false;
  for (const match of text.matchAll(/\bAS\s*(\d+)\b/gi))
    if (Number(match[1]) !== provider?.asn || !/IPQuery/i.test(text)) return false;
  for (const match of text.matchAll(/风险分(?:数)?(?:为|是|：|:)?\s*(\d+)/g))
    if (Number(match[1]) !== provider?.riskScore || !/IPQuery/i.test(text)) return false;
  if (/运营商|\bISP\b|组织(?:名称|标注|字段|为|是)|机构(?:名称|标注|为|是)/i.test(text)) {
    const labels = [provider?.isp, provider?.organization].filter(
      (entry): entry is string => typeof entry === 'string',
    );
    if (
      labels.length &&
      !labels.some((label) => text.includes(`“${label}”`) || text.includes(`「${label}」`))
    )
      return false;
    if (!labels.length && !/未知|未提供|没有(?:可用|返回)|未返回/.test(text)) return false;
    if (!/IPQuery/i.test(text)) return false;
  }
  const categories: [RegExp, string][] = [
    [/\bVPN\b/i, 'vpn'],
    [/\bTor\b/i, 'tor'],
    [/代理(?:标记|标签)|标记[^。！？]{0,6}代理/, 'proxy'],
    [/数据中心|机房|托管(?:网络|出口|标记)/, 'datacenter'],
    [/移动(?:网络|运营商|出口|标记)/, 'mobile'],
  ];
  for (const [term, key] of categories)
    for (const clause of text.split(/[。！？；，,]/)) {
      if (!term.test(clause) || !/标记|标注|归类|标签|识别|判断/.test(clause)) continue;
      if (!/IPQuery/i.test(text) || provider?.status !== 'ok') return false;
      const flag = provider.flags?.[key];
      const negative =
        /未标记|没有[^。！？]{0,10}(?:标记|标签)|未列为|未被标|标记为否|没有被标/.test(clause);
      const unknown = /未知|未提供|未返回|没有返回/.test(clause);
      if (unknown ? flag !== undefined : negative ? flag !== false : flag !== true) return false;
    }
  if (
    /IPv4.*IPv6|IPv6.*IPv4|双栈/.test(text) &&
    /成功|可达|打通/.test(text) &&
    (!routes?.ipv4 || !routes?.ipv6)
  )
    return false;
  if (/分流|多出口/.test(text) && /已经(?:确认|证明)|确定|必然/.test(text)) return false;

  if (/音频(?:上下文|摘要)|采样率/.test(text) && !local?.audio) return false;
  for (const match of text.matchAll(/(\d+(?:\.\d+)?)\s*Hz\b/gi))
    if (Number(match[1]) !== local?.audio?.sampleRate) return false;
  if (/字体|字形/.test(text) && !local?.fonts) return false;
  if (/宋体|黑体|微软雅黑|苹方|已安装[^。！？]{0,12}字体/.test(text)) return false;
  if (/存储|配额/.test(text) && !local?.storage) return false;
  if (/磁盘容量|硬盘容量|剩余硬盘|存储设备容量/.test(withoutMeasurementLimits(text, facts)))
    return false;
  for (const match of text.matchAll(/(\d+(?:\.\d+)?)\s*%/g))
    if (Number(match[1]) !== local?.storage?.usagePercent || !/存储|配额|占用/.test(text))
      return false;
  const likelySupport = findingRefs.some((id) =>
    [
      'likelyPhone',
      'likelyTablet',
      'desktopInput',
      'desktopMobile',
      'publicRouteMismatch',
      'publicRouteFork',
      'regionalRoutesDiffer',
    ].includes(id),
  );
  if (
    /百分之|成把握/.test(text) ||
    text
      .split(/[。！？；，,]/)
      .some(
        (clause) =>
          /概率/.test(clause) &&
          !/不是|不等于|不代表|不能|并非/.test(clause) &&
          !(/大概率/.test(clause) && likelySupport),
      )
  )
    return false;
  if (/AV1|H\.?264|VP9|HEVC|Opus/i.test(text) && !local?.media) return false;
  for (const codec of ['av1', 'h264', 'vp9', 'hevc', 'opus']) {
    const match = codec === 'h264' ? /H\.?264/i : new RegExp(codec, 'i');
    if (!match.test(text)) continue;
    const probably = local?.media?.probably.includes(codec),
      maybe = local?.media?.maybe.includes(codec);
    if (!probably && !maybe) return false;
    if (maybe && !probably && !/可能|待验证|不确定|提示/.test(text)) return false;
  }
  if (/保证[^。！？]{0,12}播放|一定能播放|全部解码|完整播放/.test(text)) return false;
  return true;
}
