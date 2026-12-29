import { z } from 'zod';
import { publicAddress } from './address';
import { RouteMetadataSchema } from './route-metadata';
export const BROWSER_ROUTE_IDS = [
  'route-cn',
  'route-de',
  'route-us',
  'route-sg',
  'echo-v4',
  'echo-v6',
] as const;
export const NetworkRouteSchema = z
  .object({
    providerId: z.enum(BROWSER_ROUTE_IDS),
    status: z.enum(['ok', 'error', 'timeout', 'cancelled', 'unsupported', 'rate_limited']),
    address: z.string().max(64).optional(),
    family: z.union([z.literal(4), z.literal(6)]).optional(),
    observedAt: z.iso.datetime(),
    durationMs: z.number().finite().min(0).max(120_000),
    reasonCode: z.string().max(80).optional(),
    metadata: RouteMetadataSchema.optional(),
  })
  .strict()
  .superRefine((r, ctx) => {
    if (
      (r.status !== 'ok' || !['route-de', 'route-us', 'route-sg'].includes(r.providerId)) &&
      r.metadata !== undefined
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Only successful regional provider responses carry network metadata',
      });
    if (r.status === 'ok') {
      const ip = publicAddress(r.address);
      if (
        !ip ||
        ip.family !== r.family ||
        ((r.providerId === 'echo-v4' || r.providerId === 'route-cn') && ip.family !== 4) ||
        (r.providerId === 'echo-v6' && ip.family !== 6)
      )
        ctx.addIssue({
          code: 'custom',
          message: 'A successful route must contain its actual public address family',
        });
    } else if (r.address !== undefined || r.family !== undefined)
      ctx.addIssue({ code: 'custom', message: 'A failed route cannot carry an address' });
  });
export const NetworkRoutesSchema = z
  .object({
    results: z
      .array(NetworkRouteSchema)
      .min(1)
      .max(BROWSER_ROUTE_IDS.length)
      .refine((rows) => new Set(rows.map((r) => r.providerId)).size === rows.length),
  })
  .strict();
export type NetworkRoute = z.infer<typeof NetworkRouteSchema>;
export type NetworkRoutes = z.infer<typeof NetworkRoutesSchema>;
