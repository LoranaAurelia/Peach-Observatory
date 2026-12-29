import { createAiFetch, readAiProxy, proxySummary, type AiFetch } from './transport';
import {
  aiDiagnostic,
  httpDiagnostic,
  responseRequestId,
  consoleAiLog,
  type AiLog,
} from './diagnostics';
import { AiValidationError, schemaFailure } from './validation-error';
import { displayBranding } from '../../../../packages/config/locale';
import { defaultBranding, type Branding } from '../../../../packages/config/branding';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import {
  NarrationSchema,
  ProviderNarrationSchema,
  type AiInput,
  type Narration,
} from '../../../../packages/contracts';
import { resolveReasoningEffort, type ServerConfig } from '../../../../packages/config/server';
import {
  aiFramingIssue,
  isRenderableNarration,
  validSceneReferences,
  sceneAnalysisContractIssue,
  sceneAnalysisIssue,
} from '../../../../packages/story/narration';
import { buildAiEvidence, sceneReferenceScope } from '../../../../packages/story/ai-evidence';
import { tokenHash } from '../admission/identity';
import { confirmedAiFailure, upstreamHttpError } from './errors';
export function assemblePrompt(
  input: AiInput,
  root = process.cwd(),
  branding: Branding = defaultBranding,
) {
  const en = input.locale === 'en';
  const labels = displayBranding(branding, en ? 'en' : 'zh-CN');
  const paths = [
    'shared/identity',
    'shared/evidence-boundary',
    'shared/output-contract',
    en ? 'style' : 'locales/zh-CN/style',
    en ? 'examples' : 'locales/zh-CN/examples',
    `tasks/${['geolocation', 'camera', 'microphone'].includes(input.stage) ? 'permission-result' : input.stage}`,
  ];
  const directory = en ? 'locales/en/' : '';
  const text = paths
    .map((p) => {
      const source = readFileSync(`${root}/server-content/prompts/${directory}${p}.md`, 'utf8');
      if (p !== 'shared/identity') return source;
      // Only these known identity slots are substituted, once.
      return source.replace(
        /\{\{(projectName|terminalName)\}\}/g,
        (_match, key: 'projectName' | 'terminalName') => JSON.stringify(labels[key]),
      );
    })
    .join('\n\n');
  return { text, hash: tokenHash(text) };
}
export type PromptSnapshot = ReturnType<typeof assemblePrompt>;
export function validateNarration(value: unknown, input: AiInput): Narration {
  const result = NarrationSchema.safeParse(value);
  if (!result.success) throw schemaFailure(result.error);
  const parsed = result.data;
  const ids = new Set<string>();
  for (const [sceneIndex, x] of parsed.scenes.entries()) {
    const where = { sceneIndex, sceneId: x.sceneId };
    if (!input.sceneIds.includes(x.sceneId as any))
      throw new AiValidationError('SCENE_UNEXPECTED', where);
    if (ids.has(x.sceneId)) throw new AiValidationError('SCENE_DUPLICATE', where);
    for (const field of ['intro', 'outro'] as const) {
      if (!isRenderableNarration(x[field], true))
        throw new AiValidationError('TEXT_UNREADABLE', { ...where, field });
    }
    if (!validSceneReferences(x, input))
      throw new AiValidationError('SCENE_REFERENCE_INVALID', where);
    if (x.analysis?.length) {
      const issue = sceneAnalysisContractIssue(x, input);
      if (issue)
        throw new AiValidationError(issue.reason, {
          ...where,
          field: 'analysis',
          paragraphIndex: issue.paragraphIndex,
        });
    }
    ids.add(x.sceneId);
  }
  if (ids.size !== input.sceneIds.length)
    throw new AiValidationError('SCENE_MISSING', {
      sceneId: input.sceneIds.find((id) => !ids.has(id)),
    });
  return parsed;
}

/** Advisory only: never changes acceptance, text, billing or retry behavior. */
export function narrationQualityIssues(narration: Narration, input: AiInput) {
  const issues: {
    reason: string;
    sceneIndex: number;
    sceneId: string;
    field: string;
    paragraphIndex?: number;
  }[] = [];
  for (const [sceneIndex, scene] of narration.scenes.entries()) {
    const where = { sceneIndex, sceneId: scene.sceneId };
    // Mandarin editorial heuristics would flag every English sentence.
    // The structural and evidence-reference checks above apply to both.
    if (input.locale === 'en') {
      for (const [field, text] of [
        ['intro', scene.intro],
        ['outro', scene.outro],
        ...(scene.analysis ?? []).map((p) => ['analysis', p.text]),
      ]) {
        if (/\p{Script=Han}{5,}/u.test(text) && !/[a-z]{3}/i.test(text))
          issues.push({ reason: 'LANGUAGE_MISMATCH', ...where, field });
      }
      continue;
    }
    for (const field of ['intro', 'outro'] as const) {
      const reason = aiFramingIssue(scene[field]);
      if (reason) issues.push({ reason, ...where, field });
    }
    if (scene.analysis?.length) {
      const issue = sceneAnalysisIssue(scene, input);
      if (issue) issues.push({ ...issue, ...where, field: 'analysis' });
    }
  }
  return issues;
}
function parseJson(text: string, reason: string): any {
  try {
    return JSON.parse(text);
  } catch {
    throw new AiValidationError(reason);
  }
}

export type Provider = (
  input: AiInput,
  signal: AbortSignal,
  prompt?: PromptSnapshot,
) => Promise<Narration>;
export function providerBody(config: ServerConfig, input: AiInput, prompt: PromptSnapshot) {
  const {
    operationId: _operationId,
    observationId: _observationId,
    expectedSessionId: _sessionId,
    policyVersion: _policy,
    ...report
  } = input;
  const evidence = buildAiEvidence(input);
  const reasoningEffort = resolveReasoningEffort(config);
  return {
    model: config.model,
    store: false,
    max_output_tokens: config.maxOutputTokens,
    ...(reasoningEffort ? { reasoning: { effort: reasoningEffort } } : {}),
    instructions: prompt.text,
    input: [
      {
        role: 'user',
        content: [{ type: 'input_text', text: JSON.stringify({ ...report, ...evidence }) }],
      },
    ],
    text: {
      format: {
        type: 'json_schema',
        name: 'airisu_narration',
        strict: true,
        schema: z.toJSONSchema(ProviderNarrationSchema, { target: 'draft-7' }),
      },
    },
  };
}
async function boundedText(response: Response, maxBytes: number) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel();
    throw new AiValidationError('RESPONSE_TOO_LARGE');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new AiValidationError('RESPONSE_BODY_MISSING');
  const decoder = new TextDecoder();
  let result = '',
    size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new AiValidationError('RESPONSE_TOO_LARGE');
      }
      result += decoder.decode(value, { stream: true });
    }
    return result + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}
export function createProvider(
  config: ServerConfig,
  branding: Branding = defaultBranding,
  options: { request?: AiFetch; log?: AiLog; apiKey?: string } = {},
): Provider {
  const proxy = readAiProxy();
  const route = proxySummary(proxy);
  const request = options.request ?? createAiFetch(proxy, config.upstreamTimeoutMs);
  const log = options.log ?? consoleAiLog;
  const apiKey = options.apiKey ?? process.env.OPENAI_API_KEY?.trim();
  return async (input, signal, preparedPrompt) => {
    const started = Date.now();
    let reported = false;
    let phase = 'request';
    let httpStatus: number | undefined;
    let requestId: string | undefined;
    let responseStatus: string | undefined;
    try {
      const prompt = preparedPrompt ?? assemblePrompt(input, process.cwd(), branding);
      const response = await request(config.endpoint, {
        method: 'POST',
        // The configured endpoint is also the declared data recipient. Even if
        // fetch strips Authorization, a 307/308 would forward the report and
        // private prompt to the redirect target. Never follow provider redirects.
        redirect: 'error',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        signal,
        body: JSON.stringify(providerBody(config, input, prompt)),
      });
      httpStatus = response.status;
      requestId = responseRequestId(response);
      if (!response.ok) {
        log({
          event: 'request_failed',
          ...route,
          stage: input.stage,
          elapsedMs: Date.now() - started,
          ...httpDiagnostic(response),
        });
        reported = true;
        await response.body?.cancel();
        throw new Error(upstreamHttpError(response.status));
      }
      phase = 'response_body';
      const raw = await boundedText(response, 160000);
      phase = 'validation';
      try {
        phase = 'response_json';
        const data = parseJson(raw, 'RESPONSE_JSON');
        phase = 'response_envelope';
        if (!data || typeof data !== 'object' || Array.isArray(data))
          throw new AiValidationError('RESPONSE_ENVELOPE');
        responseStatus = [
          'completed',
          'incomplete',
          'failed',
          'in_progress',
          'queued',
          'cancelled',
        ].includes(data.status)
          ? data.status
          : undefined;
        if (data.status === 'incomplete' && data.incomplete_details?.reason === 'max_output_tokens')
          throw new Error('AI_OUTPUT_LIMIT');
        if (data.status === 'incomplete' && data.incomplete_details?.reason === 'content_filter')
          throw new Error('AI_REFUSED');
        if (data.status === 'failed') throw new Error('AI_UPSTREAM');
        if (data.status !== 'completed') throw new AiValidationError('RESPONSE_STATUS');
        if (!Array.isArray(data.output)) throw new AiValidationError('OUTPUT_MISSING');
        if (
          data.output.some(
            (item: any) =>
              Array.isArray(item?.content) &&
              item.content.some((part: any) => part?.type === 'refusal'),
          )
        )
          throw new Error('AI_REFUSED');
        const text = data.output
          .flatMap((x: any) => (Array.isArray(x?.content) ? x.content : []))
          .filter((x: any) => x?.type === 'output_text' && typeof x.text === 'string')
          .map((x: any) => x.text)
          .join('');
        // Legacy framing-only objects remain readable from old checkpoints, but
        // a newly completed response must contain the requested analysis. Do not
        // report success and quietly substitute a template for an empty body.
        if (!text) throw new AiValidationError('OUTPUT_TEXT_MISSING');
        phase = 'narration_json';
        const value = parseJson(text, 'NARRATION_JSON');
        phase = 'narration_schema';
        const receivedResult = ProviderNarrationSchema.safeParse(value);
        if (!receivedResult.success) throw schemaFailure(receivedResult.error);
        const received = receivedResult.data;
        phase = 'narration_validation';
        const narration = validateNarration(received, input);
        for (const [sceneIndex, scene] of received.scenes.entries()) {
          const scope = sceneReferenceScope(input, scene.sceneId);
          if (!scene.analysis.length && (scope.factRefs.length || scope.findingRefs.length))
            throw new AiValidationError('ANALYSIS_EMPTY', {
              sceneId: scene.sceneId,
              sceneIndex,
              field: 'analysis',
            });
        }
        // Only the output contract gates live prose; semantic audits are offline tools.
        return narration;
      } catch (error) {
        // A completed but malformed response is a validation failure, not an
        // ambiguous transport outcome eligible for an unsafe automatic retry.
        if (error instanceof Error && confirmedAiFailure(error.message)) throw error;
        throw new AiValidationError('VALIDATION_UNKNOWN');
      }
    } catch (error) {
      if (!reported)
        log({
          event: 'request_failed',
          ...route,
          stage: input.stage,
          phase,
          httpStatus,
          requestId,
          responseStatus,
          elapsedMs: Date.now() - started,
          ...aiDiagnostic(error),
        });
      throw error;
    }
  };
}
