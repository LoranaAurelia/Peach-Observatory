import type { ServerConfig } from '../../../../packages/config/server';
import { createAiFetch, readAiProxy, proxySummary, type AiFetch } from './transport';
import { aiDiagnostic, httpDiagnostic, consoleAiLog, type AiLog } from './diagnostics';

/** Read-only auth/model reachability check, no generation, report, or session. */
export async function checkAiStartup(
  config: ServerConfig,
  options: {
    env?: NodeJS.ProcessEnv;
    request?: AiFetch;
    log?: AiLog;
    signal?: AbortSignal;
  } = {},
): Promise<boolean> {
  const env = options.env ?? process.env,
    log = options.log ?? consoleAiLog;
  if (!config.aiEnabled) {
    log({
      event: 'startup_skipped',
      reason: 'AI_DISABLED',
      keyPresent: !!env.OPENAI_API_KEY?.trim(),
      hint: 'AI 未启用；仅设置 Key 不会开启。检查 aiEnabled 或 AIRISU_AI_ENABLED。',
    });
    return true;
  }
  const proxy = readAiProxy(env);
  if (!config.aiStartupCheck) {
    log({ event: 'startup_skipped', reason: 'CHECK_DISABLED', ...proxySummary(proxy) });
    return true;
  }
  const request = options.request ?? createAiFetch(proxy, config.aiStartupTimeoutMs);
  const url = new URL(config.endpoint);
  url.pathname = '/v1/models/' + encodeURIComponent(config.model);
  url.search = '';
  url.hash = '';
  const started = Date.now();
  log({ event: 'startup_check', ...proxySummary(proxy), timeoutMs: config.aiStartupTimeoutMs });
  try {
    const response = await request(url.href, {
      method: 'GET',
      redirect: 'error',
      headers: { Authorization: `Bearer ${env.OPENAI_API_KEY?.trim()}` },
      signal: AbortSignal.any([
        AbortSignal.timeout(config.aiStartupTimeoutMs),
        ...(options.signal ? [options.signal] : []),
      ]),
    });
    const detail = response.ok ? undefined : httpDiagnostic(response);
    await response.body?.cancel();
    log({
      event: response.ok ? 'startup_ok' : 'startup_failed',
      elapsedMs: Date.now() - started,
      ...(detail ?? {
        httpStatus: response.status,
        hint: '模型查询可达且认证通过；尚未验证 Responses 生成、余额或输出格式。仅有生成权限的 Key 也可能无法查询模型。',
      }),
    });
    return response.ok;
  } catch (error) {
    log({ event: 'startup_failed', elapsedMs: Date.now() - started, ...aiDiagnostic(error) });
    return false;
  }
}
