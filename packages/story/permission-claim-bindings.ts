import type { AiInput } from '../contracts';

const names = [
  ['geolocation', /定位|位置权限/],
  ['camera', /摄像头|相机/],
  ['microphone', /麦克风|话筒/],
] as const;
type Summary = Extract<AiInput['facts'][number], { id: 'permissionSummary' }>['value'];

/** Check explicit experiment outcomes against the named permission's status.
 * An absent summary is also used for fact-free intro/outro validation. This
 * handles bounded status claims, not arbitrary natural-language semantics. */
export function permissionClaimsMatch(text: string, summary?: Summary): boolean {
  for (const clause of text.split(
    /[。！？；，,、\n]|但是|不过|然而|并且|而且|以及|但|而|并(?=不代表|不等于|不能|无法)/,
  )) {
    const keys = names.filter(([, pattern]) => pattern.test(clause)).map(([key]) => key);
    if (!keys.length) continue;
    // Conditional explanations and limits are not claims that an event happened.
    const limitation = clause.search(
      /如果|假如|若|无法|不能|不代表|不等于|不意味着|不说明|不证明|不表示|不保证/,
    );
    const assertion = clause.search(
      /超时|取消|中断|跳过|允许|授权|支持|失败|出错|错误|成功|返回|取得|获得|读到|拿到|采集到|得到|没有|从未|未曾|未尝试|尚未尝试|还没尝试|未安装|未连接|不存在|缺少|拒绝|同意/,
    );
    if (limitation >= 0 && (assertion < 0 || limitation < assertion)) continue;
    const missingRecord =
      /本页|本次报告|当前报告|这份报告/.test(clause) &&
      /(?:没有|未保存|未记录)[^。！？]{0,16}记录/.test(clause);
    if (missingRecord) {
      if (!summary || keys.some((key) => summary[key] !== undefined)) return false;
      continue;
    }
    // A status does not establish the visitor's choice, past absence of work,
    // or whether physical hardware exists.
    if (
      /(?:你|妳|用户|访客)[^。！？]{0,6}(?:拒绝|同意|允许|授权)/.test(clause) ||
      /从未|没有进行过|未曾|没有尝试过|没有执行过|尚未尝试|还没尝试|未尝试/.test(clause) ||
      /(?:没有|不存在|未安装|未连接|缺少)[^。！？]{0,5}(?:摄像头|相机|麦克风|话筒)/.test(clause)
    )
      return false;
    const constraints: readonly [RegExp, RegExp, string][] = [
      [/超时/, /(?:没有|没|未|并非|不是)(?:发生|出现)?超时/, 'timeout'],
      [/取消|中断/, /(?:没有|没|未|并非|不是)(?:被|发生)?(?:取消|中断)/, 'cancelled'],
      [/跳过/, /(?:没有|没|未|并非|不是)(?:被)?跳过/, 'skipped'],
      [
        /未获(?:得)?(?:允许|授权|许可)|未允许/,
        /(?:并非|不是)未获(?:得)?(?:允许|授权|许可)/,
        'not_allowed',
      ],
      [/不支持|未支持/, /(?:并非|不是)(?:不支持|未支持)/, 'unsupported'],
      [/失败|出错|错误/, /(?:没有|没|未|并非|不是)(?:发生|出现)?(?:失败|出错|错误)/, 'error'],
    ];
    for (const [term, negative, status] of constraints) {
      if (!term.test(clause)) continue;
      const negated = negative.test(clause);
      if (!summary || keys.some((key) => !summary[key] || (summary[key] === status) === negated))
        return false;
    }
    const noResult =
      /(?:没有|没|未|并非|不是)(?:获得)?成功|(?:没有|未|没能|未能)(?:成功)?(?:返回|取得|获得|读到|拿到|采集到|得到)[^。！？]{0,10}(?:结果|读数|数据)|没有[^。！？]{0,8}可用(?:结果|读数|数据)/.test(
        clause,
      );
    const hasResult =
      /成功|(?:返回|取得|获得|读到|拿到|采集到|得到)(?:了)?[^。！？]{0,8}(?:结果|读数|数据)/.test(
        clause,
      );
    if (
      (noResult || hasResult) &&
      (!summary ||
        keys.some((key) => !summary[key] || ['ok', 'partial'].includes(summary[key]!) === noResult))
    )
      return false;
  }
  return true;
}
