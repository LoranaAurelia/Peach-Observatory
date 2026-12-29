import { z } from 'zod';
import raw from '../../config/branding.json' with { type: 'json' };

const label = (max: number) => z.string().trim().min(1).max(max)
  .refine(value => !/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/u.test(value),
    'Expected visible single-line text without control characters');
export const BrandingSchema = z.object({
  projectName: label(80),
  projectSubtitle: label(120),
  pageTitle: label(160),
  description: label(400),
  terminalName: label(80),
  terminalCaption: label(100),
  terminalLogo: label(40),
  terminalLogoLines: z.array(label(40)).min(1).max(4),
  terminalHost: z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/),
  reportFilePrefix: z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/),
}).strict();
export type Branding = z.infer<typeof BrandingSchema>;
export const defaultBranding: Branding = BrandingSchema.parse(raw);

export function readBrandingBootstrap(text: string | null | undefined): Branding {
  if (text && text.length <= 8192) {
    try { return BrandingSchema.parse(JSON.parse(text)); } catch { /* Use validated build defaults. */ }
  }
  return defaultBranding;
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]!);

/** The same renderer brands the build and startup HTML; labels remain text. */
export function renderBrandingHtml(html: string, branding: Branding): string {
  const validated = BrandingSchema.parse(branding);
  const title = `<title>${escapeHtml(validated.pageTitle)}</title>`;
  const description = `<meta name="description" content="${escapeHtml(validated.description)}" />`;
  const data = JSON.stringify(validated).replace(/[<>&\u2028\u2029]/g, char =>
    `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
  const bootstrap = `<script type="application/json" id="site-branding">${data}</script>`;
  let result = html.replace(/<title\b[^>]*>[\s\S]*?<\/title>/i, () => title)
    .replace(/<meta\b[^>]*\bname=["']description["'][^>]*>/i, () => description)
    .replace(/<script\b[^>]*\bid=["']site-branding["'][^>]*>[\s\S]*?<\/script>/gi, '');
  if (!/<title\b/i.test(result)) result = result.replace(/<head\b[^>]*>/i, match => `${match}\n${title}`);
  if (!/<meta\b[^>]*\bname=["']description["']/i.test(result)) {
    result = result.replace(/<head\b[^>]*>/i, match => `${match}\n${description}`);
  }
  return /<\/head>/i.test(result)
    ? result.replace(/<\/head>/i, () => `${bootstrap}\n</head>`)
    : `${result}\n${bootstrap}`;
}
