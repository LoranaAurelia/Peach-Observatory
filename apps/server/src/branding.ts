import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BrandingSchema, type Branding } from '../../../packages/config/branding';

export function loadBranding(root = process.cwd()): Branding {
  try {
    return BrandingSchema.parse(JSON.parse(readFileSync(resolve(root, 'config/branding.json'), 'utf8')));
  } catch (error) {
    throw new Error('Invalid config/branding.json', { cause: error });
  }
}
