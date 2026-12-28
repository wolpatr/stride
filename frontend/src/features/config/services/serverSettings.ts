import type { PublicServerSettings } from '@/features/config/types'

import { setAllowedRedirectUris } from '@/composables/useSafeRedirect'
import { getStorageItem, setStorageItem } from '@/lib/storage'
import { apiFetch } from '@/services/http'
import { getApiBaseUrl } from '@/services/runtime'

import { DEFAULT_MAP_CONFIG } from '../defaults'

/** Prefix of the local cache key holding the last public settings from one server. */
const SETTINGS_CACHE_PREFIX = 'public-server-settings:'

/** Defaults used when public server settings cannot be reached. */
export const DEFAULT_PUBLIC_SERVER_SETTINGS: PublicServerSettings = {
  login_photo_set: false,
  signup_enabled: false,
  signup_require_email_verification: false,
  sso_enabled: false,
  local_login_enabled: true,
  sso_auto_redirect: false,
  units: 'metric',
  currency: 'euro',
  password_length_regular_users: 15,
  password_length_admin_users: 15,
  num_records_per_page: 25,
  tileserver_url: DEFAULT_MAP_CONFIG.tileUrl,
  tileserver_attribution: DEFAULT_MAP_CONFIG.attribution,
  vector_style_url: DEFAULT_MAP_CONFIG.styleUrl,
  vector_style_attribution: DEFAULT_MAP_CONFIG.styleAttribution,
  allowed_redirect_uris: [],
}

/**
 * Applies the public server settings side effects shared by the live and cached boot paths.
 *
 * @param settings - Public server settings, or a cached subset from an older build.
 */
export function applyPublicServerSettings(
  settings: { allowed_redirect_uris?: readonly string[] } | null,
): void {
  setAllowedRedirectUris(settings?.allowed_redirect_uris ?? [])
}

/**
 * Fetches public server settings needed by unauthenticated pages and applies the
 * server's allowed redirect addresses.
 *
 * @returns Public server settings.
 * @throws {HttpError} When the endpoint cannot be reached.
 */
export async function fetchPublicServerSettings(): Promise<PublicServerSettings> {
  const settings = await apiFetch<PublicServerSettings>('/public/server-settings', {
    auth: false,
    retryOnUnauthorized: false,
  })
  applyPublicServerSettings(settings)
  return settings
}

/**
 * Reads the public server settings cached for the current API base URL, if any.
 * Used only when the browser is offline so the app shell can boot with the map
 * and instance settings it last saw.
 *
 * @returns The cached public settings, or `null`.
 */
export function readCachedPublicServerSettings(): PublicServerSettings | null {
  const cached = getStorageItem<PublicServerSettings>(`${SETTINGS_CACHE_PREFIX}${getApiBaseUrl()}`)
  return cached && typeof cached === 'object' ? cached : null
}

/**
 * Saves the public server settings for the current API base URL. The settings
 * are public instance configuration, never credentials.
 *
 * @param settings - The public settings to cache.
 */
export function writeCachedPublicServerSettings(settings: PublicServerSettings): void {
  setStorageItem(`${SETTINGS_CACHE_PREFIX}${getApiBaseUrl()}`, settings)
}
