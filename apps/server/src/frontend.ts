import type { FastifyInstance } from 'fastify';
import staticFiles from '@fastify/static';
import { readFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { defaultBranding, renderBrandingHtml, type Branding } from '../../../packages/config/branding';
import { cacheHeaders, immutableCache } from './http-security';

export async function registerFrontend(app: FastifyInstance, root = resolve('dist'), branding: Branding = defaultBranding) {
  // Render once from the deployment's startup configuration. HTML and /api/config
  // use one snapshot, even when dist was built with different display names.
  const index = renderBrandingHtml(readFileSync(resolve(root, 'index.html'), 'utf8'), branding);
  const sendIndex = (_req: unknown, reply: any) => {
    for (const name of cacheHeaders) reply.header(name, 'no-store');
    return reply.type('text/html; charset=utf-8').send(index);
  };
  app.get('/', sendIndex);
  app.get('/index.html', sendIndex);
  const assetPattern = /^assets\/[A-Za-z0-9._-]+-[A-Za-z0-9_-]{8,}\.(?:js|css|woff2?|ttf|otf|png|jpe?g|webp|svg|gif|ico|avif)$/;
  await app.register(staticFiles, {
    root, prefix: '/', list: false, dotfiles: 'deny', cacheControl: false,
    // Encoded aliases must also use rendered HTML, never the build-time index.
    allowedPath: path => path.replace(/^\//, '') !== 'index.html',
    setHeaders(response, path) {
      const asset = relative(root, path).split(sep).join('/');
      // Only an existing content-addressed file earns a public cache lifetime.
      // HTML, unhashed files, errors and API responses keep the no-store default.
      const policy = assetPattern.test(asset) ? immutableCache : 'no-store';
      for (const name of cacheHeaders) response.header(name, policy);
    },
  });
  app.setNotFoundHandler((req, reply) =>
    /^\/(?:api|assets)(?:\/|\?|$)/.test(req.url)
      ? reply.code(404).send({ code: 'NOT_FOUND' })
      : sendIndex(req, reply),
  );
}
