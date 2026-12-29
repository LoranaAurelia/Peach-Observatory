import { loadBranding } from './branding';
import { BrandingSchema, type Branding } from '../../../packages/config/branding';
import { localGeo } from './network/geo';
import { queryIpIntelligence } from './network/intelligence';
import { NetworkProviderIdsSchema } from '../../../packages/network/providers';
import Fastify, { type FastifyReply } from 'fastify';
import cookie from '@fastify/cookie';
import { randomUUID, randomInt } from 'node:crypto';
import { isIP } from 'node:net';
import { z } from 'zod';
import { createChallenge, verifySolution } from 'altcha-lib';
import { deriveKey } from 'altcha-lib/algorithms/pbkdf2';
import {
  loadConfig,
  serverSchema,
  securitySchema,
  validateRelationships,
  validateOriginToken,
  type ServerConfig,
  type SecurityConfig,
} from '../../../packages/config/server';
import {
  AiStageInput,
  ConsentSchema,
  cleanText,
  isPermissionAiStage,
} from '../../../packages/contracts';
import { publicConfig } from '../../../packages/config/public';
import { Database } from './sessions/database';
import { keyed, ipPrefix, randomToken, tokenHash, ServiceError } from './admission/identity';
import { Jobs } from './ai/jobs';
import { createProvider, type Provider } from './ai/provider';
import {
  cacheHeaders,
  originAuthenticated,
  preventCaching,
  contentSecurityPolicy,
} from './http-security';
const proofSchema = z
  .object({
    challengeId: z.string().uuid(),
    operationId: z.string().uuid(),
    solution: z
      .object({
        counter: z.number().int().min(0).max(100000),
        derivedKey: z.string().regex(/^[a-f0-9]{64}$/i),
        time: z.number().nonnegative().optional(),
      })
      .strict(),
    consent: ConsentSchema,
    // A browser may shorten a server lifetime, never lengthen it.
    localExpiresAt: z.number().int().positive().optional(),
    expectedSessionId: z.string().uuid().optional(),
  })
  .strict();
export interface ServerOptions {
  branding?: Branding;
  server?: ServerConfig;
  security?: SecurityConfig;
  database?: string;
  secret?: string;
  provider?: Provider;
  development?: boolean;
  originToken?: string;
}
export async function buildServer(options: ServerOptions = {}) {
  const loaded =
    options.server && options.security
      ? {
          server: serverSchema.parse(options.server),
          security: securitySchema.parse(options.security),
        }
      : loadConfig();
  const { server, security } = loaded;
  const branding = options.branding ? BrandingSchema.parse(options.branding) : loadBranding();
  validateRelationships(server, security);
  const originToken = options.originToken ?? process.env.AIRISU_ORIGIN_TOKEN;
  validateOriginToken(security.originAuthRequired, originToken);
  const development = options.development ?? process.env.NODE_ENV !== 'production';
  const secret = options.secret || process.env.AIRISU_HMAC_SECRET || randomToken();
  const secrets = [secret, process.env.AIRISU_PREVIOUS_HMAC_SECRET].filter(Boolean) as string[];
  if (!development && !security.allowedOrigins.length)
    throw new Error('Production requires AIRISU_ORIGIN or allowedOrigins');
  const geo = localGeo(server.geoDatabasePath);
  const db = new Database(
    options.database ?? process.env.AIRISU_DATABASE ?? 'runtime/session.sqlite',
  );
  const jobs = new Jobs(
    db,
    server,
    security,
    options.provider ?? createProvider(server, branding),
    branding,
  );
  const app = Fastify({
    logger: false,
    bodyLimit: 32768,
    requestTimeout: security.httpRequestTimeoutMs,
    connectionTimeout: security.httpConnectionTimeoutMs,
    keepAliveTimeout: Math.min(5000, security.httpConnectionTimeoutMs),
    http: {
      headersTimeout: Math.min(10000, security.httpRequestTimeoutMs),
      // Node checks total header/body receive deadlines periodically. Bound
      // the overshoot instead of inheriting its 30-second check interval.
      connectionsCheckingInterval: 1000,
    },
    trustProxy: security.trustedProxies.length ? security.trustedProxies : false,
    clientErrorHandler(error, socket) {
      // Parser and receive-timeout errors can precede every request hook.
      // Keep these responses out of shared caches without reflecting input.
      if (error.code === 'ECONNRESET' || socket.destroyed || socket.writableEnded) return;
      if (!socket.writable) {
        socket.destroy();
        return;
      }
      const status =
        error.code === 'ERR_HTTP_REQUEST_TIMEOUT'
          ? '408 Request Timeout'
          : error.code === 'HPE_HEADER_OVERFLOW'
            ? '431 Request Header Fields Too Large'
            : '400 Bad Request';
      const body = '{"code":"INPUT"}';
      socket.end(
        [
          `HTTP/1.1 ${status}`,
          'Connection: close',
          'Content-Type: application/json',
          `Content-Length: ${Buffer.byteLength(body)}`,
          'X-Content-Type-Options: nosniff',
          ...cacheHeaders.map((name) => `${name}: no-store`),
          '',
          body,
        ].join('\r\n'),
        () => socket.destroy(),
      );
    },
    frameworkErrors(error, _req, reply) {
      // Malformed URL escapes can fail before route hooks run. Preserve the
      // same cache boundary without reflecting the attacker's raw URL.
      const response: FastifyReply = reply;
      preventCaching(response);
      response.header('X-Content-Type-Options', 'nosniff');
      const status =
        error.code === 'FST_ERR_BAD_URL'
          ? 400
          : error.code === 'FST_ERR_MAX_PARAM_LENGTH'
            ? 414
            : 500;
      response.code(status).send({ code: status < 500 ? 'INPUT' : 'UNKNOWN' });
    },
  });
  await app.register(cookie, { secret: secrets });
  const cookieOptions = {
    httpOnly: true,
    secure: !development,
    sameSite: 'strict' as const,
    path: '/',
    signed: true,
  };
  const buckets = new Map<string, { n: number; expires: number }>();
  const cleanup = () => {
    try {
      db.sweep();
      jobs.stopExpired();
    } catch {
      // A temporary local storage failure must not escape a timer callback.
      // Expiry checks remain in auth/Jobs; a later cleanup retries deletion.
    }
    for (const [k, v] of buckets) if (v.expires <= Date.now()) buckets.delete(k);
    try {
      for (const [id, timer] of deadlineTimers) {
        if (!db.get('SELECT id FROM sessions WHERE id=?', id)) {
          clearTimeout(timer);
          deadlineTimers.delete(id);
        }
      }
    } catch {}
  };
  const interval = setInterval(cleanup, security.cleanupSeconds * 1000);
  interval.unref();
  const deadlineTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const deadline = (s: any) => {
    if (deadlineTimers.has(s.id)) return;
    const t = setTimeout(
      () => {
        try {
          jobs.cancel(s.id);
          db.removeSession(s.id);
        } catch {
          // The logical deadline still applies in auth and Jobs. If SQLite
          // cannot delete now, periodic cleanup will try again when writable.
        } finally {
          deadlineTimers.delete(s.id);
        }
      },
      Math.max(1, s.expires - Date.now()),
    );
    t.unref();
    deadlineTimers.set(s.id, t);
  };
  const budgetAvailable = () => {
    const day = new Date().toISOString().slice(0, 10);
    if (
      (db.get('SELECT reserved FROM daily WHERE day=?', day)?.reserved ?? 0) >=
      server.dailyBudgetUsd
    )
      throw new ServiceError('BUDGET', 429);
  };
  for (const s of db.all('SELECT * FROM sessions')) deadline(s);
  app.addHook('onClose', async () => {
    clearInterval(interval);
    for (const t of deadlineTimers.values()) clearTimeout(t);
    jobs.close();
    db.close();
  });
  app.addHook('onRequest', async (req, reply) => {
    preventCaching(reply);
    reply
      .header('X-Content-Type-Options', 'nosniff')
      .header('Referrer-Policy', 'same-origin')
      .header(
        'Permissions-Policy',
        'camera=(self), microphone=(self), geolocation=(self), usb=(), bluetooth=(), payment=()',
      )
      .header('X-Frame-Options', development ? 'SAMEORIGIN' : 'DENY');
    if (!development)
      reply.header('Content-Security-Policy', contentSecurityPolicy(server.networkProviders));
    if (security.originAuthRequired && !originAuthenticated(req, originToken!))
      throw new ServiceError('ORIGIN_AUTH', 403);
    if (!req.routeOptions.url?.startsWith('/api/') && !req.url.startsWith('/api/')) return;
    if (req.headers['sec-fetch-site'] === 'cross-site') throw new ServiceError('ORIGIN', 403);
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const origin = req.headers.origin;
      let okay = !!origin && security.allowedOrigins.includes(origin);
      if (development && origin) {
        try {
          okay ||= new URL(origin).host === req.headers.host;
        } catch {}
      }
      if (!okay) throw new ServiceError('ORIGIN', 403);
      if (
        req.method === 'POST' &&
        String(req.headers['content-type']).split(';')[0].trim().toLowerCase() !==
          'application/json'
      )
        throw new ServiceError('INPUT', 415);
    }
    if (req.url !== '/api/health' && req.url !== '/api/config') {
      const k = keyed(secret, 'rate:' + ipPrefix(req.ip));
      const now = Date.now();
      let bucket = buckets.get(k);
      if (!bucket || bucket.expires <= now) {
        bucket = { n: 0, expires: now + 60000 };
        buckets.set(k, bucket);
      }
      if (++bucket.n > security.maxRequestsPerMinute) throw new ServiceError('RATE', 429);
    }
  });
  app.setErrorHandler((err, _, reply) => {
    if (err instanceof ServiceError)
      return reply.code(err.status).send({ code: err.code, ...err.extra });
    if (err instanceof z.ZodError) return reply.code(400).send({ code: 'INPUT' });
    if (
      ['FST_ERR_CTP_INVALID_JSON_BODY', 'FST_ERR_CTP_EMPTY_JSON_BODY'].includes((err as any).code)
    )
      return reply.code(400).send({ code: 'INPUT' });
    const status = (err as any).statusCode;
    return reply
      .code(Number.isInteger(status) && status >= 400 && status < 500 ? status : 500)
      .send({ code: 'UNKNOWN' });
  });
  app.addHook('onSend', async (_req, reply, payload) => {
    // A conditional/range error or future cookie-setting route must not inherit
    // a static asset's public lifetime, including a failure in a later hook.
    if (reply.statusCode >= 400 || reply.getHeader('set-cookie')) preventCaching(reply);
    return payload;
  });
  const readCookie = (req: any, name: string) => {
    const v = req.cookies[name];
    if (!v) return undefined;
    const r = req.unsignCookie(v);
    return r.valid ? r.value : undefined;
  };
  const subject = (req: any, reply: any, create = false) => {
    let raw = readCookie(req, 'airisu_quota');
    if (!raw && create) {
      raw = randomToken();
      reply.setCookie('airisu_quota', raw, { ...cookieOptions, maxAge: 86400 });
    }
    if (!raw) throw new ServiceError('PROOF', 403);
    return raw;
  };
  const quotaKeys = (raw: string, ip: string) =>
    secrets.flatMap((k) => [keyed(k, 'subject:' + raw), keyed(k, 'ip:' + ipPrefix(ip))]);
  const quotaCheck = (raw: string, ip: string) => {
    for (const k of quotaKeys(raw, ip)) {
      const q = db.get('SELECT * FROM quota WHERE key=? AND expires>?', k, Date.now());
      if (q) throw new ServiceError('QUOTA', 429, { retryAt: q.expires });
    }
  };
  const auth = (req: any, cleanupExpired = true) => {
    const t = readCookie(req, 'airisu_session');
    if (!t) throw new ServiceError('SESSION', 401);
    const s = db.get('SELECT * FROM sessions WHERE token=?', tokenHash(t));
    if (!s || s.expires <= Date.now() || (!s.started && s.reservation <= Date.now())) {
      if (s && cleanupExpired) {
        jobs.cancel(s.id);
        db.removeSession(s.id);
      }
      throw new ServiceError('SESSION', 410);
    }
    return s;
  };
  const setSession = (reply: any, s: any) => {
    const raw = secrets
      .map((k) => keyed(k, 'session:' + s.id + ':' + s.subject))
      .find((v) => tokenHash(v) === s.token);
    if (!raw) throw new ServiceError('SESSION', 410);
    reply.setCookie('airisu_session', raw, {
      ...cookieOptions,
      maxAge: Math.max(0, Math.floor((s.expires - Date.now()) / 1000)),
    });
  };
  const aiEnabled = () => {
    if (!server.aiEnabled) throw new ServiceError('AI_DISABLED', 503);
  };
  app.get('/api/health', async () => ({ status: 'ok', version: publicConfig.version }));
  app.get('/api/config', async () => ({
    branding,
    networkAvailable: true,
    webrtcStunUrls: server.webrtcStunUrls,
    networkProviders: server.networkProviders,
    aiEnabled: server.aiEnabled,
    provider: server.provider,
    policyUrl: server.policyUrl,
    policyVersion: server.policyVersion,
    quotaWindowSeconds: security.quotaWindowSeconds,
    sessionMaxAgeSeconds: server.sessionMaxAgeSeconds,
    deliveryProvider: security.deliveryProvider,
  }));
  app.post('/api/observe/network', async (req, reply) => {
    const input = z
      .object({ consent: z.literal(true), providers: NetworkProviderIdsSchema.default([]) })
      .strict()
      .parse(req.body);
    // Older clients only consented to same-origin observation. Outbound lookup
    // requires an explicit, currently configured provider ID in this request.
    if (input.providers.some((id) => !server.networkProviders.includes(id)))
      throw new ServiceError('CONSENT', 409);
    const observedAt = new Date().toISOString();
    const headers = Object.fromEntries(
      [
        'user-agent',
        'accept-language',
        'accept',
        'sec-ch-ua',
        'sec-ch-ua-mobile',
        'sec-ch-ua-platform',
      ]
        .filter((k) => req.headers[k] !== undefined)
        .map((k) => [k, cleanText(req.headers[k], 512)]),
    );
    const controller = new AbortController();
    const disconnected = () => {
      if (!reply.raw.writableEnded) controller.abort();
    };
    req.raw.once('aborted', disconnected);
    reply.raw.once('close', disconnected);
    let intelligence;
    try {
      intelligence = input.providers.includes('ipquery')
        ? [await queryIpIntelligence(req.ip, controller.signal)]
        : [];
    } finally {
      req.raw.removeListener('aborted', disconnected);
      reply.raw.removeListener('close', disconnected);
    }
    return {
      ip: req.ip,
      family: isIP(req.ip),
      headers,
      protocol: {
        http: req.raw.httpVersion,
        // A configured proxy address alone does not establish that this
        // request arrived through one. Only a forwarding chain accepted at
        // the socket's trust boundary provides evidence of a proxy hop.
        observationPoint:
          (req.ips?.length ?? 0) > 1 ? 'configured-proxy-to-application' : 'application-connection',
        visitorTls: 'unavailable',
      },
      geo: geo(req.ip),
      intelligence,
      observedAt,
    };
  });
  app.post('/api/verification/challenge', async (req, reply) => {
    aiEnabled();
    const input = z
      .discriminatedUnion('action', [
        z.object({ action: z.literal('create') }).strict(),
        z.object({ action: z.literal('renew'), expectedSessionId: z.string().uuid() }).strict(),
      ])
      .parse(req.body);
    let s: any;
    if (input.action === 'renew') {
      s = auth(req, false);
      if (input.expectedSessionId !== s.id) throw new ServiceError('SESSION', 409);
    }
    const raw = subject(req, reply, true);
    if (input.action === 'create') {
      quotaCheck(raw, req.ip);
      budgetAvailable();
    }
    const id = randomUUID(),
      now = Date.now(),
      expires = Math.min(now + security.challengeSeconds * 1000, s?.expires ?? Infinity);
    const challenge = await createChallenge({
      algorithm: 'PBKDF2/SHA-256',
      cost: security.verificationCost,
      counter: randomInt(12, 25),
      deriveKey,
      hmacSignatureSecret: secret,
      hmacKeySignatureSecret: keyed(secret, 'pow-key'),
      expiresAt: new Date(expires),
      data: { id, action: input.action },
    });
    db.run(
      'INSERT INTO challenges(id,subject,action,sid,challenge,expires) VALUES(?,?,?,?,?,?)',
      id,
      keyed(secret, 'subject:' + raw),
      input.action,
      s?.id ?? null,
      JSON.stringify(challenge),
      expires,
    );
    return { id, challenge, expiresAt: expires };
  });
  async function admission(req: any, reply: any, renew = false) {
    aiEnabled();
    const input = proofSchema.parse(req.body);
    if ((renew && !input.expectedSessionId) || (!renew && input.expectedSessionId))
      throw new ServiceError('INPUT');
    // A shared cookie may have been replaced by another tab between the local
    // page's creation and renewal. Do not issue or consume proof for that session.
    const existing = renew ? auth(req, false) : undefined;
    if (renew && input.expectedSessionId !== existing.id) throw new ServiceError('SESSION', 409);
    if (input.consent.policyVersion !== server.policyVersion)
      throw new ServiceError('CONSENT', 409);
    const raw = subject(req, reply);
    const c = db.get('SELECT * FROM challenges WHERE id=?', input.challengeId);
    const subjectKeys = secrets.map((k) => keyed(k, 'subject:' + raw));
    if (
      !c ||
      c.expires <= Date.now() ||
      !subjectKeys.includes(c.subject) ||
      c.action !== (renew ? 'renew' : 'create')
    )
      throw new ServiceError('PROOF', 403);
    if (renew && c.sid !== existing.id) throw new ServiceError('PROOF', 403);
    if (c.consumed) {
      if (c.operation !== input.operationId) throw new ServiceError('PROOF', 403);
      const s = db.get(
        'SELECT * FROM sessions WHERE id=? AND expires>?',
        c.session_created,
        Date.now(),
      );
      if (!s || (!s.started && s.reservation <= Date.now())) throw new ServiceError('SESSION', 410);
      setSession(reply, s);
      return { id: s.id, expiresAt: s.expires, admittedUntil: s.admitted };
    }
    const challenge = JSON.parse(c.challenge);
    const results = await Promise.all(
      secrets.map((k) =>
        verifySolution({
          challenge,
          solution: input.solution,
          deriveKey,
          hmacSignatureSecret: k,
          hmacKeySignatureSecret: keyed(k, 'pow-key'),
        }),
      ),
    );
    if (!results.some((r) => r.verified)) throw new ServiceError('PROOF', 403);
    const s = db.atomic(() => {
      const row = db.get('SELECT * FROM challenges WHERE id=?', c.id);
      if (!row || row.expires <= Date.now()) throw new ServiceError('PROOF', 403);
      if (row.consumed) {
        if (row.operation === input.operationId) {
          const reused = db.get('SELECT * FROM sessions WHERE id=?', row.session_created);
          if (
            reused &&
            reused.expires > Date.now() &&
            (reused.started || reused.reservation > Date.now())
          )
            return reused;
        }
        throw new ServiceError('PROOF', 403);
      }
      const now = Date.now();
      let session: any;
      if (renew) {
        // Do not begin a nested deletion transaction if the reservation expired
        // while the asynchronous proof verifier was running.
        session = auth(req, false);
        db.run(
          'UPDATE sessions SET admitted=? WHERE id=?',
          Math.min(now + security.admissionSeconds * 1000, session.expires),
          session.id,
        );
        session = db.get('SELECT * FROM sessions WHERE id=?', session.id);
      } else {
        quotaCheck(raw, req.ip);
        // Challenge creation is only a preflight. Recheck after proof verification
        // in the same transaction which consumes the proof and reserves quota.
        budgetAvailable();
        const id = randomUUID(),
          sub = keyed(secret, 'subject:' + raw),
          ip = keyed(secret, 'ip:' + ipPrefix(req.ip));
        const expires = Math.min(
          now + server.sessionMaxAgeSeconds * 1000,
          input.localExpiresAt ?? Infinity,
        );
        if (expires <= now) throw new ServiceError('SESSION', 410);
        const reservation = Math.min(now + security.reservationSeconds * 1000, expires);
        const token = keyed(secret, 'session:' + id + ':' + sub);
        db.run(
          'INSERT INTO sessions(id,token,subject,ipkey,created,expires,admitted,reservation,policy) VALUES(?,?,?,?,?,?,?,?,?)',
          id,
          tokenHash(token),
          sub,
          ip,
          now,
          expires,
          Math.min(now + security.admissionSeconds * 1000, expires),
          reservation,
          server.policyVersion,
        );
        for (const k of [sub, ip])
          db.run('INSERT OR REPLACE INTO quota(key,sid,expires) VALUES(?,?,?)', k, id, reservation);
        session = db.get('SELECT * FROM sessions WHERE id=?', id);
      }
      db.run(
        'UPDATE challenges SET consumed=1,operation=?,session_created=?,expires=MIN(expires,?) WHERE id=?',
        input.operationId,
        session.id,
        session.expires,
        c.id,
      );
      return session;
    });
    setSession(reply, s);
    deadline(s);
    return { id: s.id, expiresAt: s.expires, admittedUntil: s.admitted };
  }
  app.post('/api/ai/sessions', (req, reply) => admission(req, reply));
  app.post('/api/verification/renew', (req, reply) => admission(req, reply, true));
  app.get('/api/ai/session', async (req) => {
    const s = auth(req);
    return {
      id: s.id,
      expiresAt: s.expires,
      admittedUntil: s.admitted,
      policyVersion: s.policy,
      provider: server.provider,
      jobs: db.all('SELECT * FROM jobs WHERE sid=?', s.id).map((r) => jobs.publicJob(r)),
    };
  });
  app.post('/api/ai/stages', async (req) => {
    aiEnabled();
    const s = auth(req);
    const input = AiStageInput.parse(req.body);
    if (input.expectedSessionId && input.expectedSessionId !== s.id)
      throw new ServiceError('SESSION', 409);
    if (
      !input.sceneIds.length ||
      new Set(input.sceneIds).size !== input.sceneIds.length ||
      new Set(input.facts.map((fact) => fact.id)).size !== input.facts.length ||
      new Set(input.findingIds).size !== input.findingIds.length
    )
      throw new ServiceError('INPUT');
    if (Buffer.byteLength(JSON.stringify(input)) > server.maxInputBytes)
      throw new ServiceError('INPUT', 413);
    const sceneMap = {
      local: ['identity', 'display', 'locale', 'hardware', 'privacy'],
      network: ['network'],
      geolocation: ['geolocation'],
      camera: ['camera'],
      microphone: ['microphone'],
      permissions: ['geolocation', 'camera', 'microphone', 'permissions_summary'],
      summary: ['summary', 'profile', 'recommendations'],
    };
    if (input.sceneIds.some((id) => !sceneMap[input.stage].includes(id)))
      throw new ServiceError('INPUT');
    if (isPermissionAiStage(input.stage) !== !!input.observationId) throw new ServiceError('INPUT');
    return jobs.create(s, input);
  });
  app.get('/api/ai/stages/:id', async (req) => {
    const s = auth(req);
    const id = (req.params as any).id;
    const row = db.get(
      'SELECT * FROM jobs WHERE id=? AND sid=? AND expires>?',
      id,
      s.id,
      Date.now(),
    );
    if (!row) throw new ServiceError('SESSION', 404);
    return jobs.publicJob(row);
  });
  app.post('/api/ai/cancel', async (req) => {
    const input = z
      .object({ expectedSessionId: z.string().uuid().optional() })
      .strict()
      .parse(req.body ?? {});
    const s = auth(req);
    if (input.expectedSessionId && input.expectedSessionId !== s.id)
      throw new ServiceError('SESSION', 409);
    jobs.cancel(s.id);
    return { status: 'uncertain' };
  });
  app.delete('/api/session', async (req, reply) => {
    const input = z
      .object({ expectedSessionId: z.string().uuid().optional() })
      .strict()
      .parse(req.body ?? {});
    let s: any;
    try {
      s = auth(req);
    } catch (e) {
      if (!(e instanceof ServiceError)) throw e;
    }
    if (input.expectedSessionId && s && input.expectedSessionId !== s.id)
      throw new ServiceError('SESSION', 409);
    if (s) {
      jobs.cancel(s.id);
      db.removeSession(s.id);
      clearTimeout(deadlineTimers.get(s.id));
      deadlineTimers.delete(s.id);
    }
    reply.clearCookie('airisu_session', {
      path: '/',
      httpOnly: true,
      secure: !development,
      sameSite: 'strict',
    });
    const raw = readCookie(req, 'airisu_quota');
    const remaining = raw
      ? Math.max(
          0,
          ...quotaKeys(raw, req.ip).map(
            (k) => db.get('SELECT expires FROM quota WHERE key=?', k)?.expires ?? 0,
          ),
        )
      : 0;
    return {
      resources: [
        {
          resource: 'server',
          status: s ? 'confirmed_deleted' : input.expectedSessionId ? 'unconfirmed' : 'not_created',
        },
        {
          resource: 'quota',
          status: remaining > Date.now() ? 'retained_until' : 'not_created',
          expiresAt: remaining || undefined,
        },
      ],
    };
  });
  return { app, db, jobs, branding, server };
}
