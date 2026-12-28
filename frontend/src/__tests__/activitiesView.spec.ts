import 'fake-indexeddb/auto'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'

import type { User } from '@/features/auth/types'

import i18n from '@/i18n'
import { queryKeys } from '@/services/queryKeys'
import { HttpError } from '@/services/http'
import { useAuthStore } from '@/features/auth/stores/auth'
import { DEFAULT_PUBLIC_SERVER_SETTINGS } from '@/features/config/services/serverSettings'
import {
  fetchActivityStreams,
  fetchUserActivityTypes,
  fetchUserActivitiesPage,
} from '@/features/activities/services/activities'
import ActivitiesView from '@/features/activities/views/ActivitiesView.vue'
import {
  cacheActivitiesPage,
  clearOfflineUserData,
  currentServerKey,
  readOfflineUser,
  scopeForUser,
  syncOfflineServer,
} from '@/features/activities/offline/activityOfflineCache'
import { makeActivitySummary, activityUuid, userUuid } from './fixtures/activity'
import { authedPinia } from './fixtures/authedPinia'

const { route, replace } = vi.hoisted(() => ({
  route: { query: {} as Record<string, unknown> },
  replace: vi.fn<(to: unknown) => Promise<void>>(() => Promise.resolve()),
}))

vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({ replace, push: vi.fn<() => Promise<void>>() }),
  RouterLink: { props: ['to'], template: '<a><slot /></a>' },
}))

vi.mock('@/services/runtime', () => ({
  getApiBaseUrl: () => 'https://stride.example/api/v1',
  getBackendAssetUrl: (path: string) => path,
  getRuntimeBackendHost: () => 'https://stride.example',
}))

vi.mock('@/features/activities/services/activities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/activities/services/activities')>()
  return {
    ...actual,
    fetchUserActivitiesPage: vi.fn<typeof fetchUserActivitiesPage>(),
    fetchUserActivityTypes: vi.fn<typeof fetchUserActivityTypes>(),
    fetchActivityStreams: vi.fn<typeof fetchActivityStreams>(async () => null),
  }
})

vi.mock('@/providers', async () => {
  const { ref } = await import('vue')
  return {
    useRenderProvidersReady: () => ref(true),
    loadActivityMapProvider: async () => ({
      provider: {
        name: 'noop',
        mount: () => ({ update() {}, recenter() {}, destroy() {} }),
        mountHeatmap: () => ({ setPoints() {}, fitBounds() {}, destroy() {} }),
      },
      fallback: true,
    }),
  }
})

const SERVER = 'https://stride.example/api/v1'
const OWNER_ID = userUuid(7)
const currentUser: User = {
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

const social = {
  likeCount: 3,
  commentCount: 2,
  viewerLikeId: null,
  isLikeListVisible: false,
  recentLikers: [],
}

function setNavigatorOnline(value: boolean): void {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value })
}

function listParams() {
  return {
    userId: OWNER_ID,
    page: 1,
    numRecords: 25,
    filters: { types: [] as never[], startDate: null, endDate: null, nameSearch: null },
    sortBy: 'start_time' as const,
    sortOrder: 'desc' as const,
  }
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 250))
  await flushPromises()
}

const mounted: Array<ReturnType<typeof mount>> = []

async function mountView(options: { offlineSession?: boolean } = {}) {
  const pinia = authedPinia()
  if (options.offlineSession) {
    useAuthStore(pinia).isOfflineSession = true
  }
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  queryClient.setQueryData(queryKeys.currentUser(), currentUser)
  queryClient.setQueryData(queryKeys.public.serverSettings(), DEFAULT_PUBLIC_SERVER_SETTINGS)
  const wrapper = mount(ActivitiesView, {
    global: {
      plugins: [pinia, i18n, [VueQueryPlugin, { queryClient }]],
      stubs: { RouterLink: { props: ['to'], template: '<a><slot /></a>' } },
    },
  })
  mounted.push(wrapper)
  await flushPromises()
  return { wrapper, queryClient }
}

beforeEach(async () => {
  vi.clearAllMocks()
  setNavigatorOnline(true)
  window.dispatchEvent(new Event('online'))
  route.query = {}
  replace.mockResolvedValue()
  await clearOfflineUserData()
  await syncOfflineServer(currentServerKey())
  vi.mocked(fetchUserActivityTypes).mockResolvedValue(['run', 'ride'])
  vi.mocked(fetchUserActivitiesPage).mockResolvedValue({
    records: [
      makeActivitySummary({
        id: activityUuid(1),
        userId: OWNER_ID,
        name: 'Morning run',
        social,
      }),
    ],
    total: 1,
  })
})

afterEach(() => {
  mounted.splice(0).forEach((wrapper) => wrapper.unmount())
  setNavigatorOnline(true)
  window.dispatchEvent(new Event('online'))
})

describe('ActivitiesView view toggle', () => {
  it('starts in list view, toggles to the lazy map view and persists the view in the query', async () => {
    const { wrapper } = await mountView()

    await vi.waitFor(() => expect(wrapper.text()).toContain('Morning run'))
    expect(wrapper.find('[data-testid="activities-map-view"]').exists()).toBe(false)

    const mapButton = wrapper
      .findAll('button')
      .find((button) => button.text() === i18n.global.t('activities.list.view.map'))
    expect(mapButton).toBeDefined()
    expect(mapButton!.attributes('aria-pressed')).toBe('false')

    await mapButton!.trigger('click')
    await vi.waitFor(() =>
      expect(wrapper.find('[data-testid="activities-map-view"]').exists()).toBe(true),
    )
    expect(wrapper.text()).not.toContain('Morning run')
    expect(replace).toHaveBeenLastCalledWith(
      expect.objectContaining({
        query: expect.objectContaining({ view: 'map', sortBy: 'start_time', sortOrder: 'desc' }),
      }),
    )

    const listButton = wrapper
      .findAll('button')
      .find((button) => button.text() === i18n.global.t('activities.list.view.list'))
    await listButton!.trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="activities-map-view"]').exists()).toBe(false)
    expect(replace).toHaveBeenLastCalledWith(
      expect.objectContaining({
        query: expect.objectContaining({ view: 'list' }),
      }),
    )
    wrapper.unmount()
  })

  it('starts in map view from the URL query and keeps filters, sort and page in the query', async () => {
    route.query = {
      view: 'map',
      type: 'run',
      startDate: '2026-01-01',
      endDate: '2026-01-31',
      q: 'tempo',
      page: '2',
      sortBy: 'distance',
      sortOrder: 'asc',
    }
    vi.mocked(fetchUserActivitiesPage).mockResolvedValueOnce({
      records: [makeActivitySummary({ id: activityUuid(2), userId: OWNER_ID, name: 'Tempo run' })],
      total: 30,
    })

    const { wrapper } = await mountView()

    await vi.waitFor(() =>
      expect(wrapper.find('[data-testid="activities-map-view"]').exists()).toBe(true),
    )
    expect(replace).toHaveBeenLastCalledWith(
      expect.objectContaining({
        query: expect.objectContaining({
          view: 'map',
          type: 'run',
          startDate: '2026-01-01',
          endDate: '2026-01-31',
          q: 'tempo',
          page: '2',
          sortBy: 'distance',
          sortOrder: 'asc',
        }),
      }),
    )
  })
})

describe('ActivitiesView offline rendering', () => {
  it('renders the cached list read-only with an offline notice when the network fails', async () => {
    setNavigatorOnline(false)
    window.dispatchEvent(new Event('offline'))
    await cacheActivitiesPage(scopeForUser(OWNER_ID), listParams(), {
      records: [
        makeActivitySummary({
          id: activityUuid(3),
          userId: OWNER_ID,
          name: 'Cached run',
          social,
        }),
      ],
      total: 1,
    })
    vi.mocked(fetchUserActivitiesPage).mockRejectedValue(new TypeError('Failed to fetch'))

    const { wrapper } = await mountView()
    await settle()
    expect(wrapper.text()).toContain('Cached run')

    expect(wrapper.text()).toContain(i18n.global.t('activities.offline.listNotice'))
    const socialBar = wrapper.find('[data-testid="activity-social-bar"]')
    expect(socialBar.exists()).toBe(true)
    expect(socialBar.findAll('button')).toHaveLength(0)
    expect(socialBar.text()).toContain(i18n.global.t('activities.social.likeCount', { count: 3 }))

    const mapButton = wrapper
      .findAll('button')
      .find((button) => button.text() === i18n.global.t('activities.list.view.map'))
    await mapButton!.trigger('click')
    await vi.waitFor(() => {
      const mapView = wrapper.findComponent({ name: 'ActivitiesMapView' })
      expect(mapView.exists()).toBe(true)
      expect(mapView.props('offline')).toBe(true)
    })
  })

  it('serves cached list data in a retryable offline session while the browser reports online', async () => {
    setNavigatorOnline(true)
    window.dispatchEvent(new Event('online'))
    await cacheActivitiesPage(scopeForUser(OWNER_ID), listParams(), {
      records: [
        makeActivitySummary({
          id: activityUuid(5),
          userId: OWNER_ID,
          name: 'Offline session run',
          social,
        }),
      ],
      total: 1,
    })
    vi.mocked(fetchUserActivitiesPage).mockRejectedValue(new HttpError(503, 'Unavailable'))
    vi.mocked(fetchUserActivityTypes).mockRejectedValue(new HttpError(503, 'Unavailable'))

    const { wrapper } = await mountView({ offlineSession: true })
    await settle()

    expect(wrapper.text()).toContain('Offline session run')
    expect(wrapper.text()).toContain(i18n.global.t('activities.offline.listNotice'))
    expect(fetchUserActivitiesPage).not.toHaveBeenCalled()
    expect(fetchUserActivityTypes).not.toHaveBeenCalled()
  })

  it('shows the offline missing-page error when the page was never cached', async () => {
    setNavigatorOnline(false)
    window.dispatchEvent(new Event('offline'))
    vi.mocked(fetchUserActivitiesPage).mockRejectedValue(new TypeError('Failed to fetch'))

    const { wrapper } = await mountView()
    await settle()
    expect(wrapper.text()).toContain(i18n.global.t('activities.offline.listErrorTitle'))
    expect(wrapper.text()).toContain(i18n.global.t('activities.offline.listErrorDescription'))
  })
})

describe('offline user cache', () => {
  it('does not read another server cache', async () => {
    await cacheActivitiesPage(scopeForUser(OWNER_ID), listParams(), {
      records: [makeActivitySummary({ id: activityUuid(4), userId: OWNER_ID })],
      total: 1,
    })
    expect(await readOfflineUser('https://other.example/api/v1')).toBeNull()
    expect(await readOfflineUser(SERVER)).toBeNull()
  })
})
