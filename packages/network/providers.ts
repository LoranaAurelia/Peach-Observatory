import { english } from '../config/locale';
import providerCopyZh from '../../content/locales/zh-CN/consent/network-providers.json';
import providerCopyEn from '../../content/locales/en/consent/network-providers.json';
import { z } from 'zod';
const providerCopy = english ? providerCopyEn : providerCopyZh;

export const NETWORK_PROVIDER_IDS = [
  'ipquery',
  'route-cn',
  'route-de',
  'route-us',
  'route-sg',
  'echo-v4',
  'echo-v6',
] as const;
export const NetworkProviderIdSchema = z.enum(NETWORK_PROVIDER_IDS);
export const NetworkProviderIdsSchema = z
  .array(NetworkProviderIdSchema)
  .max(NETWORK_PROVIDER_IDS.length)
  .refine((ids) => new Set(ids).size === ids.length, 'Network providers must not repeat');
export type NetworkProviderId = (typeof NETWORK_PROVIDER_IDS)[number];
export interface NetworkProvider {
  id: NetworkProviderId;
  name: string;
  endpoint: string;
  docsUrl: string;
  execution: 'browser' | 'server';
  dataSent: string;
  purpose: string;
  limits: string;
  regionLabel?: string;
}

const browserData = providerCopy.browserData;
const regionLimits = providerCopy.regionLimits;

/** Fixed, documented HTTPS destinations. Configuration contains IDs only, never URLs or keys. */
export const networkProviders = {
  ipquery: {
    id: 'ipquery',
    name: providerCopy.providers['ipquery'].name,
    endpoint: 'https://api.ipquery.io/{ip}?format=json',
    docsUrl: 'https://ipquery.io/developers/api',
    execution: 'server',
    dataSent: providerCopy.providers['ipquery'].dataSent,
    purpose: providerCopy.providers['ipquery'].purpose,
    limits: providerCopy.providers['ipquery'].limits,
  },
  'route-cn': {
    id: 'route-cn',
    name: providerCopy.providers['route-cn'].name,
    endpoint: 'https://test.ustc.edu.cn/backend/getIP.php?cors=true',
    docsUrl: 'https://test.ustc.edu.cn/index.php',
    execution: 'browser',
    regionLabel: providerCopy.providers['route-cn'].regionLabel,
    dataSent: browserData,
    purpose: providerCopy.providers['route-cn'].purpose,
    limits: providerCopy.providers['route-cn'].limits,
  },
  'route-de': {
    id: 'route-de',
    name: providerCopy.providers['route-de'].name,
    endpoint: 'https://de.ipapi.is/',
    docsUrl: 'https://ipapi.is/developers.html',
    execution: 'browser',
    regionLabel: providerCopy.providers['route-de'].regionLabel,
    dataSent: browserData,
    purpose: providerCopy.providers['route-de'].purpose,
    limits: regionLimits,
  },
  'route-us': {
    id: 'route-us',
    name: providerCopy.providers['route-us'].name,
    endpoint: 'https://us.ipapi.is/',
    docsUrl: 'https://ipapi.is/developers.html',
    execution: 'browser',
    regionLabel: providerCopy.providers['route-us'].regionLabel,
    dataSent: browserData,
    purpose: providerCopy.providers['route-us'].purpose,
    limits: regionLimits,
  },
  'route-sg': {
    id: 'route-sg',
    name: providerCopy.providers['route-sg'].name,
    endpoint: 'https://sg.ipapi.is/',
    docsUrl: 'https://ipapi.is/developers.html',
    execution: 'browser',
    regionLabel: providerCopy.providers['route-sg'].regionLabel,
    dataSent: browserData,
    purpose: providerCopy.providers['route-sg'].purpose,
    limits: regionLimits,
  },
  'echo-v4': {
    id: 'echo-v4',
    name: providerCopy.providers['echo-v4'].name,
    endpoint: 'https://api.ipify.org?format=json',
    docsUrl: 'https://www.ipify.org/',
    execution: 'browser',
    dataSent: browserData,
    purpose: providerCopy.providers['echo-v4'].purpose,
    limits: providerCopy.providers['echo-v4'].limits,
  },
  'echo-v6': {
    id: 'echo-v6',
    name: providerCopy.providers['echo-v6'].name,
    endpoint: 'https://api6.ipify.org?format=json',
    docsUrl: 'https://www.ipify.org/',
    execution: 'browser',
    dataSent: browserData,
    purpose: providerCopy.providers['echo-v6'].purpose,
    limits: providerCopy.providers['echo-v6'].limits,
  },
} as const satisfies Record<NetworkProviderId, NetworkProvider>;
