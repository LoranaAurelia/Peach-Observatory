import { checkAiStartup } from './ai/startup';
import { buildServer } from './app';
import { existsSync } from 'node:fs';
const dev = process.argv.includes('--dev');
if (existsSync('.env')) process.loadEnvFile('.env');
const { app, branding, server } = await buildServer({
  development: dev || process.env.NODE_ENV !== 'production',
});
if (dev) {
  const { createServer } = await import('vite');
  const vite = await createServer({ server: { middlewareMode: true }, appType: 'spa' });
  const middie = (await import('@fastify/middie')).default;
  await app.register(middie);
  app.use((req, res, next) => {
    if (req.url?.startsWith('/api/')) next();
    else vite.middlewares(req, res, next);
  });
  app.addHook('onClose', () => vite.close());
} else {
  const { registerFrontend } = await import('./frontend');
  await registerFrontend(app, undefined, branding);
}

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const port = Number(arg('--port') || process.env.PORT || 3000),
  host = arg('--host') || process.env.HOST || '127.0.0.1';
const startupController = new AbortController();
app.addHook('onClose', async () => startupController.abort());
await app.listen({ port, host });
console.log(`${branding.projectName} listening on ${host}:${port}`);
void checkAiStartup(server, { signal: startupController.signal });
for (const signal of ['SIGTERM', 'SIGINT'])
  process.on(signal, () => {
    void app.close().then(() => process.exit(0));
  });
