import { existsSync } from 'node:fs';
import { loadConfig } from '../packages/config/server';
import { checkAiStartup } from '../apps/server/src/ai/startup';
if (existsSync('.env')) process.loadEnvFile('.env');
const { server } = loadConfig();
if (!server.aiEnabled) {
  await checkAiStartup(server);
  process.exitCode = 1;
} else {
  process.exitCode = (await checkAiStartup({ ...server, aiStartupCheck: true })) ? 0 : 1;
}
