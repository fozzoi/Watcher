import AsyncStorage from '@react-native-async-storage/async-storage';
import type { AxiosRequestConfig } from 'axios';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import { Platform } from 'react-native';

/**
 * Reads the cloud session token that `cloudSync` stores and turns it into an
 * `Authorization` header for the endpoints that are optionally authenticated.
 *
 * Why this exists
 * ───────────────
 * The API applies stricter per-identity rate limits and daily AI quotas to
 * signed-in callers, and it binds push-token rows to the account that claimed
 * them. None of that works if the client sends AI / push requests anonymously,
 * which is what it used to do even after a successful Google login.
 *
 * The token is cached briefly because AI screens can fire several requests in a
 * row and every AsyncStorage read is a bridge hop. It is never cached for
 * longer than a few seconds, and callers can drop the cache after login/logout
 * with `invalidateApiAuthCache()`.
 */

export const AUTH_TOKEN_STORAGE_KEY = 'cloud_auth_token';

const CACHE_TTL_MS = 15 * 1000;

let cachedToken: string | null = null;
let cachedAt = 0;
let cachePrimed = false;
let pendingRead: Promise<string | null> | null = null;

async function readToken(): Promise<string | null> {
  try {
    const token = await AsyncStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
    cachedToken = token && token.trim() ? token.trim() : null;
  } catch {
    cachedToken = null;
  }
  cachedAt = Date.now();
  cachePrimed = true;
  return cachedToken;
}

/** Current bearer token, or null when the user is signed out. */
export async function getApiAuthToken(options: { forceRefresh?: boolean } = {}): Promise<string | null> {
  const fresh = cachePrimed && options.forceRefresh !== true && Date.now() - cachedAt < CACHE_TTL_MS;
  if (fresh) return cachedToken;

  if (pendingRead) return pendingRead;

  pendingRead = readToken().finally(() => {
    pendingRead = null;
  });
  return pendingRead;
}

let cachedDeviceHeaders: Record<string, string> | null = null;

function getDeviceHeaders(): Record<string, string> {
  if (cachedDeviceHeaders) return cachedDeviceHeaders;
  const headers: Record<string, string> = {
    'x-client-platform': Platform.OS,
  };
  const deviceName = Device.deviceName || [Device.brand, Device.modelName].filter(Boolean).join(' ');
  if (deviceName) headers['x-device-name'] = String(deviceName).slice(0, 120);
  if (Device.modelName) headers['x-device-model'] = String(Device.modelName).slice(0, 120);
  if (Device.brand) headers['x-device-brand'] = String(Device.brand).slice(0, 80);
  const osLabel = [Device.osName || Platform.OS, Device.osVersion].filter(Boolean).join(' ');
  if (osLabel) headers['x-device-os'] = String(osLabel).slice(0, 80);
  const appVersion = Constants.expoConfig?.version;
  if (appVersion) headers['x-app-version'] = String(appVersion).slice(0, 40);
  cachedDeviceHeaders = headers;
  return headers;
}

/**
 * Headers to spread into an axios request. Always includes device metadata and
 * adds Authorization when signed in.
 */
export async function getApiAuthHeaders(): Promise<Record<string, string>> {
  const token = await getApiAuthToken();
  const deviceHeaders = getDeviceHeaders();
  return token ? { ...deviceHeaders, Authorization: `Bearer ${token}` } : deviceHeaders;
}

/** Merge auth headers into an axios config without discarding caller headers. */
export async function withApiAuth(config: AxiosRequestConfig = {}): Promise<AxiosRequestConfig> {
  const headers = await getApiAuthHeaders();
  return {
    ...config,
    headers: { ...(config.headers || {}), ...headers },
  };
}

/** Call after login/logout so the next request re-reads storage. */
export function invalidateApiAuthCache(): void {
  cachedToken = null;
  cachedAt = 0;
  cachePrimed = false;
  pendingRead = null;
}
