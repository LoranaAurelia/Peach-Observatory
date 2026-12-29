import { z } from 'zod';
import raw from '../../config/public.json';
export const publicSchema = z
  .object({
    locale: z.enum(['zh-CN', 'en']),
    version: z.string(),
    checkpointMaxAgeSeconds: z.number().int().positive().max(86400),
    commandMs: z.number().min(0).max(80),
    phraseMs: z.number().min(0).max(60),
    readingMaxParagraphs: z.number().int().min(1).max(6).default(3),
    readingMaxChars: z.number().int().min(100).max(800).default(240),
    readingMaxFindings: z.number().int().min(1).max(4).default(2),
    transitionMs: z.number().min(0).max(500),
    bootMs: z.number().min(0).max(2000),
    decorativeMs: z.number().min(1000).max(10000),
    gateDelayMs: z.number().int().min(250).max(2000),
    networkTimeoutMs: z.number().int().min(1000).max(30000),
    requestTimeoutMs: z.number().int().min(1000).max(30000),
    aiTimeoutMs: z.number().int().min(1000).max(120000),
    verificationTimeoutMs: z.number().int().min(1000).max(60000),
    checkpointDebounceMs: z.number().int().min(100).max(2000),
    spinnerMs: z.number().int().min(70).max(1000),
    rawMaxChars: z.number().int().min(1000).max(100000),
  })
  .strict();
export const publicConfig = publicSchema.parse(raw);
