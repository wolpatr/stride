import 'fake-indexeddb/auto'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { QueryObserver } from '@tanstack/vue-query'

import type { AuthTokenResponse } from '@/types'
import type { User } from '@/features/auth/types'
import type { ActivityType } from '@/features/activities/types'

import i18n from '@/i18n'
import OfflineBanner from '@/components/layout/OfflineBanner.vue'
import { HttpError } from '@/services/http'
import { getAccessToken } from '@/services/authTokens'
import { onSessionExpired } from '@/services/sessionExpiry'
import { queryKeys } from '@/services/queryKeys'
import { queryClient } from '@/plugins/vueQuery'
import { fetchCurrentUser } from '@/features/auth/services/profile'
import {
  changePasswordAtLogin,
  loginWithPassword,
  logoutSession,
  refreshSession,
  verifyMfaLogin,
} from '@/features/auth/services/session'
import { useAuthStore } from '@/features/auth/stores/auth'
import {
  activateOfflineScope,
  cacheActivitiesPage,
  clearOfflineUserData,
  currentServerKey,
  readCachedActivitiesPage,
  readOfflineUser,
  scopeForUser,
  syncOfflineServer,
} from '@/features/activities/offline/activityOfflineCache'
import { makeActivitySummary, activityUuid, userUuid } from './fixtures/activity'

vi.mock('@/services/runtime', () => ({
  getApiBaseUrl: () => 'https://stride.example/api/v1',
  getBackendAssetUrl: (path: string) => path,
  getRuntimeBackendHost: () => 'https://stride.example',
}))

vi.mock('@/features/auth/services/profile', () => ({
  fetchCurrentUser: vi.fn<typeof fetchCurrentUser>(),
}))

vi.mock('@/features/auth/services/session', () => ({
  loginWithPassword: vi.fn<typeof loginWithPassword>(),
  logoutSession: vi.fn<typeof logoutSession>(),
  refreshSession: vi.fn<typeof refreshSession>(),
  verifyMfaLogin: vi.fn<typeof verifyMfaLogin>(),
  changePasswordAtLogin: vi.fn<typeof changePasswordAtLogin>(),
}))

const { broadcastSessionEnded } = vi.hoisted(() => ({ broadcastSessionEnded: vi.fn<() => void>() }))
vi.mock('@/lib/sessionChannel', () => ({ broadcastSessionEnded }))

const realtimeConnect = vi.fn<() => void>()
const realtimeDisconnect = vi.fn<() => void>()
vi.mock('@/composables/useRealtime', () => ({
  useRealtime: () => ({ connect: realtimeConnect, disconnect: realtimeDisconnect }),
}))

const SERVER = 'https://stride.example/api/v1'
const OWNER_ID = userUuid(1)
const OTHER_ID = userUuid(2)

const tokenResponse: AuthTokenResponse = {
  next_step: 'tokens',
  session_id: '00000000-0000-4000-8000-0000000000f1',
  access_token: 'access-token',
  token_type: 'bearer',
  expires_in: 900,
  refresh_token_expires_in: 604_800,
}

const authUser: User = {
  id: OWNER_ID,
  name: 'Demo User',
  username: 'demo',
  email: 'demo@example.com',
  preferredLanguage: 'en',
  accessType: 'user',
  active: true,
  mfaEnabled: false,
  avatarUrl: null,
  isStravaLinked: false,
  isGarminConnectLinked: false,
  hasLocalPassword: true,
  units: 'metric',
  weightUnits: 'metric',
  currency: 'euro',
  firstDayOfWeek: 'monday',
}

const otherUser: User = {
  ...authUser,
  id: OTHER_ID,
  name: 'Other User',
  username: 'other',
  email: 'other@example.com',
}

function offlineParams() {
  return {
    page: 1,
    numRecords: 25,
    filters: {
      types: [] as ActivityType[],
      startDate: null,
      endDate: null,
      nameSearch: null,
    },
    sortBy: 'start_time' as const,
    sortOrder: 'desc' as const,
  }
}

async function cachePage(userId = OWNER_ID): Promise<void> {
  await cacheActivitiesPage(scopeForUser(userId), offlineParams(), {
    records: [makeActivitySummary({ id: activityUuid(1), userId, name: 'Cached run' })],
    total: 1,
  })
}

function setNavigatorOnline(value: boolean): void {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value })
}

beforeEach(async () => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  setNavigatorOnline(true)
  queryClient.clear()
  await clearOfflineUserData()
  await syncOfflineServer(currentServerKey())
})

afterEach(() => {
  setNavigatorOnline(true)
  onSessionExpired(null)
})

describe('offline session and cache lifecycle', () => {
  it('clears the user cache on a successful logout', async () => {
    vi.mocked(loginWithPassword).mockResolvedValue(tokenResponse)
    vi.mocked(fetchCurrentUser).mockResolvedValue(authUser)
    vi.mocked(logoutSession).mockResolvedValue({ idp_logout_url: null })
    const auth = useAuthStore()
    await auth.login('demo', 'password')

    await cachePage()
    expect(await readOfflineUser(SERVER)).toEqual(authUser)
    expect(await readCachedActivitiesPage(scopeForUser(OWNER_ID), offlineParams())).not.toBeNull()

    await auth.logout()

    expect(await readOfflineUser(SERVER)).toBeNull()
    expect(await readCachedActivitiesPage(scopeForUser(OWNER_ID), offlineParams())).toBeNull()
    expect(auth.isOfflineSession).toBe(false)
  })

  it('clears the user cache on session expiry', async () => {
    vi.mocked(loginWithPassword).mockResolvedValue(tokenResponse)
    vi.mocked(fetchCurrentUser).mockResolvedValue(authUser)
    const auth = useAuthStore()
    await auth.login('demo', 'password')
    await cachePage()

    auth.expireSession()

    expect(broadcastSessionEnded).toHaveBeenCalled()
    expect(auth.isAuthenticated).toBe(false)
    await vi.waitFor(async () => {
      expect(await readOfflineUser(SERVER)).toBeNull()
      expect(await readCachedActivitiesPage(scopeForUser(OWNER_ID), offlineParams())).toBeNull()
    })
  })

  it('clears the previous account cache when a different user signs in', async () => {
    vi.mocked(loginWithPassword).mockResolvedValue(tokenResponse)
    vi.mocked(fetchCurrentUser).mockResolvedValueOnce(authUser).mockResolvedValueOnce(otherUser)
    const auth = useAuthStore()
    await auth.login('demo', 'password')
    await cachePage(OWNER_ID)

    await auth.login('other', 'password')

    expect(await readCachedActivitiesPage(scopeForUser(OWNER_ID), offlineParams())).toBeNull()
    expect(await readOfflineUser(SERVER)).toEqual(otherUser)
  })

  it('restores an offline read-only session from the cached user without a token', async () => {
    await activateOfflineScope(SERVER, authUser)
    await cachePage()
    setNavigatorOnline(false)
    vi.mocked(refreshSession).mockRejectedValue(new TypeError('Failed to fetch'))

    const auth = useAuthStore()
    await auth.restoreSession()

    expect(refreshSession).not.toHaveBeenCalled()
    expect(auth.isAuthenticated).toBe(true)
    expect(auth.isOfflineSession).toBe(true)
    expect(auth.restoreFailed).toBe(false)
    expect(getAccessToken()).toBeNull()
    expect(queryClient.getQueryData(queryKeys.currentUser())).toEqual(authUser)
  })

  it('falls back to the cached user when the restore request fails with a network error', async () => {
    await activateOfflineScope(SERVER, authUser)
    setNavigatorOnline(true)
    vi.mocked(refreshSession).mockRejectedValue(new TypeError('Failed to fetch'))

    const auth = useAuthStore()
    await auth.restoreSession()

    expect(auth.isAuthenticated).toBe(true)
    expect(auth.isOfflineSession).toBe(true)
    expect(auth.restoreFailed).toBe(false)
  })

  it('preserves the offline cache and falls back when the profile fetch fails transiently during restore', async () => {
    await activateOfflineScope(SERVER, authUser)
    await cachePage()
    setNavigatorOnline(true)
    vi.mocked(refreshSession).mockResolvedValue(tokenResponse)
    vi.mocked(fetchCurrentUser).mockRejectedValueOnce(new TypeError('Failed to fetch'))

    const auth = useAuthStore()
    await auth.restoreSession()

    expect(auth.isAuthenticated).toBe(true)
    expect(auth.isOfflineSession).toBe(true)
    expect(getAccessToken()).toBeNull()
    expect(await readOfflineUser(SERVER)).toEqual(authUser)
    expect(await readCachedActivitiesPage(scopeForUser(OWNER_ID), offlineParams())).not.toBeNull()
  })

  it('keeps cached data when the profile fetch fails with a transient server error during restore', async () => {
    await activateOfflineScope(SERVER, authUser)
    await cachePage()
    setNavigatorOnline(true)
    vi.mocked(refreshSession).mockResolvedValue(tokenResponse)
    vi.mocked(fetchCurrentUser).mockRejectedValueOnce(new HttpError(503, 'Service Unavailable'))

    const auth = useAuthStore()
    await auth.restoreSession()

    expect(auth.restoreFailed).toBe(true)
    expect(await readOfflineUser(SERVER)).toEqual(authUser)
    expect(await readCachedActivitiesPage(scopeForUser(OWNER_ID), offlineParams())).not.toBeNull()
  })

  it('clears the offline cache when restore is refused by the server', async () => {
    await activateOfflineScope(SERVER, authUser)
    await cachePage()
    setNavigatorOnline(true)
    vi.mocked(refreshSession).mockRejectedValue(new HttpError(401, 'Unauthorized'))

    const auth = useAuthStore()
    await auth.restoreSession()

    await vi.waitFor(async () => {
      expect(await readOfflineUser(SERVER)).toBeNull()
      expect(await readCachedActivitiesPage(scopeForUser(OWNER_ID), offlineParams())).toBeNull()
    })
  })

  async function enterOfflineSession() {
    await activateOfflineScope(SERVER, authUser)
    setNavigatorOnline(false)
    const auth = useAuthStore()
    await auth.restoreSession()
    expect(auth.isOfflineSession).toBe(true)
    return auth
  }

  it('reconnects an offline session to the real session when the refresh succeeds', async () => {
    const auth = await enterOfflineSession()
    setNavigatorOnline(true)
    vi.mocked(refreshSession).mockResolvedValue(tokenResponse)
    vi.mocked(fetchCurrentUser).mockResolvedValue(authUser)

    await expect(auth.reconnectOfflineSession()).resolves.toBe(true)

    expect(auth.isAuthenticated).toBe(true)
    expect(auth.isOfflineSession).toBe(false)
    expect(getAccessToken()).toBe('access-token')
  })

  it('refetches active queries after reconnecting an offline session', async () => {
    const auth = await enterOfflineSession()
    setNavigatorOnline(true)
    const queryFn = vi.fn<() => Promise<string>>(async () => 'value')
    const observer = new QueryObserver(queryClient, {
      queryKey: ['reconnect-refetch'],
      queryFn,
    })
    const unsubscribe = observer.subscribe(() => undefined)
    await vi.waitFor(() => expect(queryFn).toHaveBeenCalledTimes(1))
    queryFn.mockClear()
    vi.mocked(refreshSession).mockResolvedValue(tokenResponse)
    vi.mocked(fetchCurrentUser).mockResolvedValue(authUser)

    await expect(auth.reconnectOfflineSession()).resolves.toBe(true)

    await vi.waitFor(() => expect(queryFn).toHaveBeenCalledTimes(1))
    unsubscribe()
  })

  it('clears the local session when reconnecting is refused by the server', async () => {
    await cachePage()
    const auth = await enterOfflineSession()
    setNavigatorOnline(true)
    const onExpired = vi.fn<(sessionWasActive?: boolean) => void>()
    onSessionExpired(onExpired)
    vi.mocked(refreshSession).mockRejectedValue(new HttpError(401, 'Unauthorized'))

    await expect(auth.reconnectOfflineSession()).resolves.toBe(false)

    expect(auth.isAuthenticated).toBe(false)
    expect(auth.isOfflineSession).toBe(false)
    expect(broadcastSessionEnded).toHaveBeenCalled()
    expect(onExpired).toHaveBeenCalledWith(true)
    await vi.waitFor(async () => {
      expect(await readOfflineUser(SERVER)).toBeNull()
      expect(await readCachedActivitiesPage(scopeForUser(OWNER_ID), offlineParams())).toBeNull()
    })
  })

  it('notifies the expiry flow when the profile fetch is refused during reconnect', async () => {
    const auth = await enterOfflineSession()
    setNavigatorOnline(true)
    const onExpired = vi.fn<(sessionWasActive?: boolean) => void>()
    onSessionExpired(onExpired)
    vi.mocked(refreshSession).mockResolvedValue(tokenResponse)
    vi.mocked(fetchCurrentUser).mockRejectedValue(new HttpError(403, 'Forbidden'))

    await expect(auth.reconnectOfflineSession()).resolves.toBe(false)

    expect(auth.isAuthenticated).toBe(false)
    expect(auth.isOfflineSession).toBe(false)
    expect(broadcastSessionEnded).toHaveBeenCalled()
    expect(onExpired).toHaveBeenCalledWith(true)
  })

  it('keeps an offline session retryable after a transport failure', async () => {
    const auth = await enterOfflineSession()
    setNavigatorOnline(true)
    vi.mocked(refreshSession).mockRejectedValueOnce(new TypeError('Failed to fetch'))

    await expect(auth.reconnectOfflineSession()).resolves.toBe(false)
    expect(auth.isAuthenticated).toBe(true)
    expect(auth.isOfflineSession).toBe(true)
    expect(getAccessToken()).toBeNull()

    vi.mocked(refreshSession).mockResolvedValueOnce(tokenResponse)
    vi.mocked(fetchCurrentUser).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await expect(auth.reconnectOfflineSession()).resolves.toBe(false)
    expect(auth.isAuthenticated).toBe(true)
    expect(auth.isOfflineSession).toBe(true)
    expect(getAccessToken()).toBeNull()

    vi.mocked(refreshSession).mockResolvedValueOnce(tokenResponse)
    vi.mocked(fetchCurrentUser).mockResolvedValueOnce(authUser)
    await expect(auth.reconnectOfflineSession()).resolves.toBe(true)
    expect(auth.isOfflineSession).toBe(false)
  })

  it('keeps an offline session retryable after a transient profile HTTP error', async () => {
    await cachePage()
    const auth = await enterOfflineSession()
    setNavigatorOnline(true)
    vi.mocked(refreshSession).mockResolvedValueOnce(tokenResponse)
    vi.mocked(fetchCurrentUser).mockRejectedValueOnce(new HttpError(503, 'Service Unavailable'))

    await expect(auth.reconnectOfflineSession()).resolves.toBe(false)

    expect(auth.isAuthenticated).toBe(true)
    expect(auth.isOfflineSession).toBe(true)
    expect(getAccessToken()).toBeNull()
    expect(await readOfflineUser(SERVER)).not.toBeNull()
    expect(await readCachedActivitiesPage(scopeForUser(OWNER_ID), offlineParams())).not.toBeNull()

    vi.mocked(refreshSession).mockResolvedValueOnce(tokenResponse)
    vi.mocked(fetchCurrentUser).mockResolvedValueOnce(authUser)
    await expect(auth.reconnectOfflineSession()).resolves.toBe(true)
    expect(auth.isOfflineSession).toBe(false)
  })

  it('reconnects automatically when the browser comes back online', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    setNavigatorOnline(false)
    window.dispatchEvent(new Event('offline'))
    await activateOfflineScope(SERVER, authUser)
    const auth = useAuthStore()
    await auth.restoreSession()
    vi.mocked(refreshSession).mockResolvedValue(tokenResponse)
    vi.mocked(fetchCurrentUser).mockResolvedValue(authUser)
    const wrapper = mount(OfflineBanner, { global: { plugins: [pinia, i18n] } })
    await nextTick()

    setNavigatorOnline(true)
    window.dispatchEvent(new Event('online'))
    await flushPromises()
    await vi.waitFor(() => expect(auth.isOfflineSession).toBe(false))

    expect(auth.isAuthenticated).toBe(true)
    wrapper.unmount()
  })

  it('clears local data and cache when logging out while offline', async () => {
    await activateOfflineScope(SERVER, authUser)
    await cachePage()
    setNavigatorOnline(false)
    vi.mocked(refreshSession).mockRejectedValue(new TypeError('Failed to fetch'))
    const auth = useAuthStore()
    await auth.restoreSession()
    vi.mocked(logoutSession).mockRejectedValue(new TypeError('Failed to fetch'))

    await expect(auth.logout()).resolves.toBeNull()

    expect(auth.isAuthenticated).toBe(false)
    expect(auth.isOfflineSession).toBe(false)
    expect(broadcastSessionEnded).toHaveBeenCalled()
    expect(await readOfflineUser(SERVER)).toBeNull()
    expect(await readCachedActivitiesPage(scopeForUser(OWNER_ID), offlineParams())).toBeNull()
  })
})
