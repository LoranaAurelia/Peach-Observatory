import type { AiInput, Narration } from '../contracts';
import { findingDefinition, sceneReferenceScope } from './ai-evidence';
import {
  boundEvidenceWords,
  sourceClaimsMatch,
  withoutMeasurementLimits,
} from './analysis-fact-bindings';
import { permissionClaimsMatch } from './permission-claim-bindings';
import { languageHabitIssue } from './language-claims';
// Legacy semantic and voice heuristics below are used only by offline audits.
// Live acceptance uses isRenderableNarration and sceneAnalysisContractIssue.
const malformedText =
  /[{}<>]|```|https?:|\[object Object\]|\b(?:undefined|null|NaN|Infinity|TODO|TBD|AI_INVALID|UPSTREAM|UNKNOWN|TIMEOUT|unavailable|unsupported|not_allowed|cancelled|error)\b/i;
const unsupportedFactText =
  /\b\d+(?:\.\d+)?\b|\b(?:Windows|Linux|ChromeOS|Android|iPhone|iPad|RTX|Adreno|Mali|Apple|Intel|AMD|NVIDIA)\b|绝对安全|完全匿名|已识破|已确认伪装|肯定是|真实身份|我知道你在|你住在|你的真实|已删除|清理完成/i;
const invisibleText = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/;
const visitorQuote =
  /((?:(?:你|访客)(?:刚才|曾经|之前)?(?:说|提到|写下|问|表示|留言)|(?:你的|访客的)(?:原话|留言))[^。！？\n“”「」『』‘’"']{0,10})(?:“[^”]*”|「[^」]*」|『[^』]*』|‘[^’]*’|"[^"]*"|'[^']*')/g;
const wrongSelfReference = /(?<![自忘无本超])我|(?<!你|访客)本人|本终端/u;
// Reject explicit narrator identity drift, not generic stylistic words such as
// “首先”. The UI may accurately label AI output; that is not the character
// claiming to be the model, and attributed visitor quotations remain untouched.
const machineIdentity =
  /(?:作为|身为)(?:一(?:个|名|款))?\s*(?:AI(?:助手|模型)?|人工智能(?:助手|模型)?|(?:大型|大)?语言模型|ChatGPT)|(?:咱|本助手)(?:只是|仅是|就是|是|属于|作为)(?:一(?:个|名|款))?\s*(?:AI(?:助手|模型)?|人工智能(?:助手|模型)?|(?:大型|大)?语言模型|ChatGPT)/i;
const deletionClaim =
  /(?:已(?:经)?|全部|均|都)(?:被)?(?:彻底|成功|全部|永久)?(?:删除|清理|清除|移除|销毁)|(?:记录|数据|缓存|会话)[^。！？；\n]{0,12}(?:删除|清理|清除|销毁)(?:完毕|完成|好了)/;
const deviceClaim =
  /(?:摄像头|麦克风|相机|设备|录音|录制|采集|媒体轨道|音视频轨道|轨道)[^。！？；\n]{0,18}(?:已(?:经)?|全部|均|都)(?:被)?(?:成功)?(?:关闭|开启|打开|停止|停用|结束|完成)|(?:已(?:经)?)(?:成功)?(?:关闭|开启|打开|停止|停用)[^。！？；\n]{0,12}(?:摄像头|麦克风|相机|设备|录音|录制|轨道)/;
const identificationClaim =
  /(?:已(?:经)?(?:确认|识别|查明)|确认|识别出|认定|确定)(?:了)?[^。！？；\n]{0,30}(?:你|设备|浏览器|系统|身份|位置|来自|位于|使用|国家)|(?:你的|当前的?)(?:浏览器|设备|操作系统|身份|位置|所在地)(?:就是|是|为|来自|位于|使用的是)|你(?:就是|来自|住在|位于|正在使用|使用的是)/;
function hasUnsupportedAssertion(value: string) {
  return value.split(/[。！？；，,\n]|但是|不过|然而|但/).some((clause) => {
    // Keep uncertainty explicit, while checking a subsequent contrasting clause
    // independently ("不能确认……，但设备已经关闭" still contains a claim).
    if (/无法|不能|不代表|不等于|并不意味着|尚未|还未|没有(?:证据|依据)|未能|不保证/.test(clause))
      return false;
    return (
      deletionClaim.test(clause) || deviceClaim.test(clause) || identificationClaim.test(clause)
    );
  });
}

export function isReadableNarration(value: unknown): value is string {
  // A complete history block includes program-generated numbers and facts.
  // Readability checks must not mistake those for free-form AI inventions.
  // Match the checkpoint's complete-line bound, not the smaller raw-value bound:
  // a valid browser value gains explanatory words when inserted into a template.
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 2000 ||
    !/\p{Script=Han}/u.test(value) ||
    malformedText.test(value) ||
    invisibleText.test(value)
  )
    return false;
  // A visitor's explicitly attributed first person is not the character's own
  // voice. Quotation marks alone do not grant that exemption.
  const narration = value.replace(visitorQuote, '$1');
  return !wrongSelfReference.test(narration) && !machineIdentity.test(narration);
}

/** Rendering contract only. Prose quality checks below are server diagnostics,
 * not a reason to discard a structurally usable model response. Text is rendered
 * as text by the UI, never evaluated as HTML or instructions. */
export function isRenderableNarration(value: unknown, allowEmpty = false): value is string {
  return (
    typeof value === 'string' &&
    (allowEmpty || !!value.trim()) &&
    value.length <= 2000 &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(value)
  );
}

export function isSafeAiNarration(value: unknown): value is string {
  if (!isReadableNarration(value) || unsupportedFactText.test(value)) return false;
  if (!permissionClaimsMatch(value)) return false;
  if (
    [...countryLabels.keys()].some((label) => value.includes(label)) ||
    /WebRTC|STUN|\bIP\b|(?:出口|时区|位置)[^。！？]{0,8}(?:标注|显示|位于|来自)|(?:前置|后置)[^。！？]{0,8}(?:摄像头|相机)|(?:摄像头|麦克风)[^。！？]{0,12}(?:前置|后置|声道|采样率)/i.test(
      value,
    )
  )
    return false;
  return !hasUnsupportedAssertion(value.replace(visitorQuote, '$1'));
}

// Diagnostic labels contain rule names only, never generated text or evidence.
export function aiFramingIssue(value: unknown): string | undefined {
  if (!isReadableNarration(value)) {
    if (typeof value === 'string') {
      const narration = value.replace(visitorQuote, '$1');
      if (wrongSelfReference.test(narration)) return 'VOICE_SELF_REFERENCE';
      if (machineIdentity.test(narration)) return 'VOICE_IDENTITY';
    }
    return 'TEXT_UNREADABLE';
  }
  if (unsupportedFactText.test(value)) return 'FRAMING_FACT';
  if (!permissionClaimsMatch(value)) return 'FRAMING_PERMISSION';
  if (!isSafeAiNarration(value)) return 'FRAMING_ASSERTION';
}

type SceneNarration = Narration['scenes'][number];
// A tentative question is also a guess. Match the clause-ending 吧, not a
// question mark alone; evidence and confidence checks still apply separately.
const uncertain = /猜|可能|更像|看起来|倾向|似乎|大概|推测|提示|符合|应该|吧[？?]?\s*$/;
const forbiddenAnalysis =
  /(?:真实\s*IP|直连\s*IP|代理背后|精确位置|真实位置|真实地址|真实身份|你的真实|你住在|你来自|你位于|你就是|已识破|已确认伪装|绝对安全|完全匿名|百分之百|百分百|肯定是|一定是|国籍|民族|种族|年龄|性别|健康状况|收入|职业|家庭住址|身份证|物理核心|精确内存|装机内存为|旗舰|高端|低端|骁龙|麒麟|天玑|联发科)/i;
const rawAddress =
  /(?:\d{1,3}\.){3}\d{1,3}|(?:[\da-f]{1,4}:){2,}[\da-f:]*|(?:纬度|经度|坐标)\s*[为是:：]?\s*[-+]?\d/i;
const platformNames =
  /\b(?:Windows|macOS|iOS|Android|Linux|ChromeOS|iPhone|iPad|RTX|Adreno|Qualcomm|Mali|PowerVR|Tegra|Apple|Intel|AMD|NVIDIA|Chrome|Firefox|Safari|Edge|Opera|Samsung)\b/gi;
const countryLabels = (() => {
  const display = new Intl.DisplayNames(['zh-CN'], { type: 'region', fallback: 'code' });
  const labels = new Map<string, Set<string>>();
  for (let a = 65; a <= 90; a++)
    for (let b = 65; b <= 90; b++) {
      const code = String.fromCharCode(a, b),
        name = display.of(code);
      if (name && name !== code) {
        const codes = labels.get(name) ?? new Set<string>();
        codes.add(code);
        labels.set(name, codes);
      }
    }
  labels.set('澳洲', new Set(['AU']));
  return labels;
})();

function literals(value: unknown): string[] {
  if (typeof value === 'number' || typeof value === 'string') return [String(value)];
  if (Array.isArray(value)) return value.flatMap(literals);
  if (value && typeof value === 'object') return Object.values(value).flatMap(literals);
  return [];
}
function unique(values: string[]) {
  return new Set(values).size === values.length;
}

export function validSceneReferences(scene: SceneNarration, input: AiInput): boolean {
  const scope = sceneReferenceScope(input, scene.sceneId);
  return (
    unique(scene.factRefs) &&
    unique(scene.findingRefs) &&
    scene.factRefs.every((id) => scope.factRefs.includes(id as never)) &&
    scene.findingRefs.every((id) => scope.findingRefs.includes(id as never))
  );
}

export function sceneAnalysisContractIssue(
  scene: SceneNarration,
  input: AiInput,
): { reason: string; paragraphIndex?: number } | undefined {
  if (!validSceneReferences(scene, input)) return { reason: 'SCENE_REFERENCE_INVALID' };
  if (!scene.analysis?.length) return { reason: 'ANALYSIS_EMPTY' };
  for (const [paragraphIndex, paragraph] of scene.analysis.entries()) {
    const fail = (reason: string) => ({ reason, paragraphIndex });
    if (!isRenderableNarration(paragraph.text)) return fail('TEXT_UNREADABLE');
    if (!unique(paragraph.factRefs) || !unique(paragraph.findingRefs))
      return fail('PARAGRAPH_DUPLICATE_REFERENCE');
    if (
      paragraph.factRefs.some((id) => !scene.factRefs.includes(id)) ||
      paragraph.findingRefs.some((id) => !scene.findingRefs.includes(id))
    )
      return fail('PARAGRAPH_REFERENCE_NOT_IN_SCENE');
  }
}

function groundedParagraph(
  paragraph: NonNullable<SceneNarration['analysis']>[number],
  scene: SceneNarration,
  input: AiInput,
  onIssue?: (reason: string) => void,
): boolean {
  const fail = (reason: string): false => {
    onIssue?.(reason);
    return false;
  };
  const text = paragraph.text.trim();
  const facts = input.facts.filter((fact) => paragraph.factRefs.includes(fact.id));
  const assertionText = withoutMeasurementLimits(text, facts);
  if (!isReadableNarration(text)) {
    const narration = String(text).replace(visitorQuote, '$1');
    return fail(
      wrongSelfReference.test(narration)
        ? 'VOICE_SELF_REFERENCE'
        : machineIdentity.test(narration)
          ? 'VOICE_IDENTITY'
          : 'TEXT_UNREADABLE',
    );
  }
  if (forbiddenAnalysis.test(assertionText)) return fail('ANALYSIS_FORBIDDEN_CLAIM');
  if (rawAddress.test(text)) return fail('ANALYSIS_RAW_ADDRESS');
  if (!unique(paragraph.factRefs) || !unique(paragraph.findingRefs))
    return fail('PARAGRAPH_DUPLICATE_REFERENCE');
  if (!paragraph.factRefs.length && !paragraph.findingRefs.length) return fail('PARAGRAPH_UNCITED');
  if (
    paragraph.factRefs.some((id) => !scene.factRefs.includes(id)) ||
    paragraph.findingRefs.some((id) => !scene.findingRefs.includes(id))
  )
    return fail('PARAGRAPH_REFERENCE_NOT_IN_SCENE');
  const languageIssue = languageHabitIssue(text, facts, paragraph.findingRefs);
  if (languageIssue) return fail(languageIssue);
  const ids = new Set(paragraph.findingRefs);
  const factIds = new Set(paragraph.factRefs);
  const factText = `${facts.flatMap((fact) => literals(fact.value)).join(' ')} ${boundEvidenceWords(facts)}`;
  const knownText = `${factText} ${paragraph.findingRefs.map(findingDefinition).join(' ')}`;
  // Every emitted numeral must already occur in cited evidence. Inference may
  // connect evidence, but it may not manufacture measurements or percentages.
  const numbers = new Set(
    (knownText.match(/\d+(?:\.\d+)?/g) ?? []).map((value) => String(Number(value))),
  );
  if ((text.match(/\d+(?:\.\d+)?/g) ?? []).some((value) => !numbers.has(String(Number(value)))))
    return fail('NUMBER_NOT_IN_EVIDENCE');
  if (!sourceClaimsMatch(text, facts, paragraph.findingRefs)) return fail('SOURCE_CLAIM_MISMATCH');
  const factValue = (id: string): any => facts.find((fact) => fact.id === id)?.value;
  for (const match of text.matchAll(/(\d+(?:\.\d+)?)\s*GB\b/gi))
    if (Number(match[1]) !== factValue('memory')) return fail('MEMORY_VALUE_MISMATCH');
  for (const match of text.matchAll(
    /(\d+)\s*(?:个\s*)?(?:逻辑处理器|逻辑核心|逻辑并行单元|硬件线程|线程|核心)/g,
  ))
    if (Number(match[1]) !== factValue('cpu')) return fail('CPU_VALUE_MISMATCH');
  for (const match of text.matchAll(/(\d+)\s*(?:个\s*)?(?:触点|触控点|触摸点)/g))
    if (Number(match[1]) !== factValue('input')?.touchPoints) return fail('TOUCH_VALUE_MISMATCH');
  for (const match of text.matchAll(/(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+(?:\.\d+)?)/g))
    if (
      Number(match[1]) !== factValue('viewport')?.width ||
      Number(match[2]) !== factValue('viewport')?.height
    )
      return fail('VIEWPORT_VALUE_MISMATCH');
  if (
    (text.match(platformNames) ?? []).some(
      (value) => !factText.toLowerCase().includes(value.toLowerCase()),
    )
  )
    return fail('PLATFORM_NOT_IN_EVIDENCE');
  const allowedTerms = new Set([
    'ip',
    'utc',
    'css',
    'px',
    'gb',
    'gib',
    'hz',
    'gpc',
    'dnt',
    'canvas',
    'worker',
    'webgl',
    'webgpu',
    'http',
    'webrtc',
    'stun',
    'webassembly',
    'webcodecs',
    'webtransport',
    'serviceworker',
    'ipv4',
    'ipv6',
    'ms',
    'mbps',
    'mbit/s',
    'asn',
    'isp',
    'vpn',
    'tor',
    ...(knownText.toLowerCase().match(/[a-z][a-z0-9._/+-]*/g) ?? []),
  ]);
  if (
    (text.toLowerCase().match(/[a-z][a-z0-9._/+-]*/g) ?? []).some((term) => !allowedTerms.has(term))
  )
    return fail('TERM_NOT_IN_EVIDENCE');
  const network = facts.find((fact) => fact.id === 'networkSummary');
  const country = network?.id === 'networkSummary' ? network.value.country : undefined;
  const provider = factValue('providerNetwork');
  // Exact quoted public organization names are labels, not geography claims.
  let geographyText = text;
  for (const label of [provider?.isp, provider?.organization])
    if (typeof label === 'string')
      geographyText = geographyText.split(`“${label}”`).join('').split(`「${label}」`).join('');
  for (const clause of geographyText.split(/[。！？；，,]/))
    for (const [label, codes] of countryLabels)
      if (clause.includes(label)) {
        const attributed = /IPQuery/i.test(clause)
          ? provider?.country
          : /MMDB|本地数据库/.test(clause)
            ? country
            : (country ?? provider?.country);
        if (!attributed || !codes.has(attributed)) return fail('COUNTRY_SOURCE_MISMATCH');
      }
  if (
    [...countryLabels].some(([label]) => geographyText.includes(label)) &&
    !/出口|数据库|标注|IPQuery/.test(geographyText)
  )
    return fail('COUNTRY_ATTRIBUTION_MISSING');
  if (
    text
      .split(/[。！？；，,]/)
      .some(
        (clause) =>
          /你[^。！？]{0,8}(?:在|身处|来自|生活|居住)/.test(clause) &&
          [...countryLabels.keys()].some((label) => clause.includes(label)),
      )
  )
    return fail('PERSON_LOCATION_CLAIM');
  if (/你[^。！？]{0,12}(?:经常|喜欢|每天|习惯玩|玩游戏|做开发|办公|工作)/.test(text))
    return fail('PERSON_HABIT_CLAIM');
  if (
    network?.id === 'networkSummary' &&
    !['ok', 'partial'].includes(network.value.status) &&
    /(?:已(?:经)?|成功)(?:读到|取得|读取|收到)[^。！？]{0,12}(?:出口|网络结果)|(?:出口|网络结果)[^。！？]{0,12}(?:已读到|已取得|读取成功)/.test(
      text,
    )
  )
    return fail('NETWORK_STATUS_MISMATCH');

  // Interpretations with a known failure mode need their actual combination
  // rule, rather than borrowing an unrelated cited measurement as permission.
  const deviceKinds: [RegExp, string[]][] = [
    [/手机/, ['likelyPhone', 'desktopMobile']],
    [/平板/, ['likelyTablet']],
    [/电脑|桌面环境|桌面设备/, ['desktopInput']],
    [/桌面版/, ['desktopMobile', 'desktopInput']],
  ];
  for (const clause of text.split(/[。！？；，,]/))
    for (const [device, support] of deviceKinds)
      if (device.test(clause)) {
        const caveat =
          /模拟|远程|改写|修改[^。！？]{0,8}声明|若|如果|不代表|不等于|不足以|无法(?:判断|确认)|不能(?:判断|确认)/.test(
            clause,
          );
        if (!caveat && !support.some((id) => ids.has(id))) return fail('DEVICE_RULE_MISSING');
        if (!caveat && !uncertain.test(clause)) return fail('DEVICE_CERTAINTY');
      }
  const routeFinding = ['publicRouteMismatch', 'publicRouteFork'].some((id) => ids.has(id));
  if (/WebRTC|STUN|候选.*(?:出口|路径)|(?:出口|路径).*候选/i.test(text) && !routeFinding)
    return fail('ROUTE_RULE_MISSING');
  const proxyFinding = [
    'networkLocale',
    'networkTimezone',
    'publicRouteMismatch',
    'publicRouteFork',
    'regionalRoutesDiffer',
    'providerProxySignal',
  ].some((id) => ids.has(id));
  if (
    /旅行|出行前|远程环境/i.test(text) &&
    !proxyFinding &&
    !['desktopInput', 'desktopMobile'].some((id) => ids.has(id))
  )
    return fail('TRAVEL_RULE_MISSING');
  for (const clause of text.split(/[。！？；，,]/))
    if (/代理|VPN/i.test(clause)) {
      const attributed =
        provider?.status === 'ok' &&
        /IPQuery/i.test(text) &&
        /标记|标签|标注|未知|未提供|未返回/.test(clause);
      const caveat =
        /不能|不代表|不等于|不证明|无法|未必/.test(clause) &&
        (provider?.status === 'ok' || proxyFinding);
      if (!attributed && !caveat && !(proxyFinding && uncertain.test(clause)))
        return fail('PROXY_RULE_OR_QUALIFIER_MISSING');
      if (
        !attributed &&
        !caveat &&
        /应该|大概率|很可能|基本(?:确定|可以)|强烈|明显|确定|足以判断/.test(clause) &&
        !['publicRouteMismatch', 'publicRouteFork', 'regionalRoutesDiffer'].some((id) =>
          ids.has(id),
        )
      )
        return fail('PROXY_CERTAINTY');
    }
  if (
    /你[^。！？]{0,12}(?:没有|未|没用)[^。！？]{0,6}(?:VPN|代理)|没有(?:使用)?代理|不存在代理/i.test(
      text,
    )
  )
    return fail('PROXY_ABSENCE_CLAIM');
  if (/内存|\bGB\b/i.test(text) && !factIds.has('memory') && !ids.has('memoryRounded'))
    return fail('MEMORY_REFERENCE_MISSING');
  if (/处理器|核心|线程|逻辑并行单元/.test(text) && !factIds.has('cpu'))
    return fail('CPU_REFERENCE_MISSING');
  if (
    /像素|视口/.test(text) &&
    !factIds.has('viewport') &&
    !factValue('localInsights')?.screen &&
    !['likelyPhone', 'likelyTablet', 'desktopInput'].some((id) => ids.has(id))
  )
    return fail('VIEWPORT_REFERENCE_MISSING');
  if (
    /触控|触点|触摸点|指针|悬停/.test(text) &&
    !factIds.has('input') &&
    !['likelyPhone', 'likelyTablet', 'desktopInput', 'desktopMobile'].some((id) => ids.has(id))
  )
    return fail('INPUT_REFERENCE_MISSING');
  if (
    /语言|中文|时区/.test(text) &&
    !['languages', 'timezone', 'networkSummary', 'providerNetwork'].some((id) => factIds.has(id)) &&
    !['chineseLocale', 'networkLocale', 'networkTimezone', 'workerMismatch'].some((id) =>
      ids.has(id),
    )
  )
    return fail('LOCALE_REFERENCE_MISSING');
  if (
    /摄像头|麦克风|位置权限|定位权限/.test(text) &&
    !factIds.has('permissionSummary') &&
    !factValue('localInsights')?.permissionStates
  )
    return fail('PERMISSION_REFERENCE_MISSING');
  if (
    /显卡|图形|渲染器/.test(text) &&
    !factIds.has('graphicsClass') &&
    !factIds.has('graphicsFamily') &&
    !factValue('localInsights')?.graphics &&
    !ids.has('desktopMobile')
  )
    return fail('GRAPHICS_REFERENCE_MISSING');
  if (/独显|独立显卡|集显|集成显卡|显存|高端显卡|游戏显卡/.test(assertionText))
    return fail('GRAPHICS_DETAIL_UNSUPPORTED');
  const capabilities = facts.find((fact) => fact.id === 'capabilities');
  for (const feature of [
    'webAssembly',
    'webCodecs',
    'webTransport',
    'webGPU',
    'serviceWorker',
  ] as const) {
    if (
      new RegExp(feature, 'i').test(text) &&
      capabilities?.id !== 'capabilities' &&
      !(feature === 'webGPU' && factValue('localInsights')?.graphics)
    )
      return fail('CAPABILITY_REFERENCE_MISSING');
    if (
      capabilities?.id === 'capabilities' &&
      !capabilities.value[feature] &&
      text
        .split(/[。！？；，,]/)
        .some(
          (clause) =>
            new RegExp(feature, 'i').test(clause) &&
            /支持|可用|开放/.test(clause) &&
            !/不|未|没有|无法/.test(clause),
        )
    )
      return fail('CAPABILITY_STATUS_MISMATCH');
  }
  // Never claim current resource lifecycle, actual identity, or deletion. Those
  // statements remain in exact program-owned paragraphs outside AI analysis.
  const unsupported = text.split(/[。！？；，,\n]|但是|不过|然而|但/).some((clause) => {
    if (/无法|不能|不代表|不等于|并不意味着|尚未|还未|没有(?:证据|依据)|未能|不保证/.test(clause))
      return false;
    return (
      deletionClaim.test(clause) ||
      deviceClaim.test(clause) ||
      (identificationClaim.test(clause) && !uncertain.test(clause))
    );
  });
  return unsupported ? fail('LIFECYCLE_OR_IDENTITY_CLAIM') : true;
}

export function sceneAnalysisIssue(
  scene: SceneNarration,
  input: AiInput,
): { reason: string; paragraphIndex?: number } | undefined {
  if (!validSceneReferences(scene, input)) return { reason: 'SCENE_REFERENCE_INVALID' };
  if (!scene.analysis?.length) return { reason: 'ANALYSIS_EMPTY' };
  for (const [paragraphIndex, paragraph] of scene.analysis.entries()) {
    let reason = 'ANALYSIS_GROUNDING';
    if (
      !groundedParagraph(paragraph, scene, input, (issue) => {
        reason = issue;
      })
    )
      return { reason, paragraphIndex };
  }
}

export function validateSceneAnalysis(scene: SceneNarration, input: AiInput): boolean {
  return !sceneAnalysisIssue(scene, input);
}
