import 'fake-indexeddb/auto'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'

import type { User } from '@/features/auth/types'
import type { ActivityDetail, ActivityStreams } from '@/features/activities/types'

import i18n from '@/i18n'
import { queryKeys } from '@/services/queryKeys'
import { useAuthStore } from '@/features/auth/stores/auth'
import {
  fetchActivityDetail,
  fetchActivityLaps,
  fetchActivityStreams,
} from '@/features/activities/services/activities'
import ActivityDetailView from '@/features/activities/views/ActivityDetailView.vue'
import {
  activateOfflineScope,
  cacheActivityDetail,
  cacheActivityStreams,
  clearOfflineUserData,
  currentServerKey,
  scopeForUser,
  syncOfflineServer,
} from '@/features/activities/offline/activityOfflineCache'
import { makeActivity, activityUuid, userUuid } from './fixtures/activity'

const { route } = vi.hoisted(() => ({
  route: { params: {} as Record<string, unknown>, hash: '' },
}))

vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({ push: vi.fn<() => Promise<void>>(), back: vi.fn<() => void>() }),
  RouterLink: { props: ['to'], template: '<a><slot /></a>' },
}))

vi.mock('@/services/runtime', () => ({
  getApiBaseUrl: () => 'https://stride.example/api/v1',
  getBackendAssetUrl: (path: string) => path,
  getRuntimeBackendHost: () => 'https://stride.example',
}))

const { loadProvider } = vi.hoisted(() => ({
  loadProvider: vi.fn<() => Promise<never>>(async () => {
    throw new Error('map provider must not load offline')
  }),
}))

vi.mock('@/providers', async () => {
  const { ref } = await import('vue')
  return {
    useRenderProvidersReady: () => ref(true),
    loadActivityMapProvider: loadProvider,
  }
})

vi.mock('@/features/activities/services/activities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/activities/services/activities')>()
  return {
    ...actual,
    fetchActivityDetail: vi.fn<typeof fetchActivityDetail>(),
    fetchActivityLaps: vi.fn<typeof fetchActivityLaps>(),
    fetchActivityStreams: vi.fn<typeof fetchActivityStreams>(),
  }
})

const SERVER = 'https://stride.example/api/v1'
const OWNER_ID = userUuid(7)
const ACTIVITY_ID = activityUuid(1)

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

function streams(): ActivityStreams {
  return {
    offsetsMs: [0, 900_000, 1_800_000],
    latitude: [38.7, 38.71, 38.72],
    longitude: [-9.1, -9.1, -9.1],
    elevation: [100, 120, 140],
    heartRate: [120, 140, 160],
    power: null,
    cadence: null,
    speed: [3, 3.2, 3.4],
    pace: [0.333, 0.3125, 0.294],
    temperature: null,
    distance: [0, 1500, 3000],
    hrZones: null,
  }
}

function detail(): ActivityDetail {
  return {
    activity: makeActivity({
      id: ACTIVITY_ID,
      userId: OWNER_ID,
      name: 'Saved trail run',
      privateNotes: 'Owner notes',
      gearId: null,
      social: {
        likeCount: 4,
        commentCount: 2,
        viewerLikeId: null,
        isLikeListVisible: false,
        recentLikers: [],
      },
    }),
    laps: [
      {
        id: activityUuid(30),
        totalDistance: 1500,
        totalElapsedTime: 300,
        totalTimerTime: 300,
        enhancedAvgPace: 0.3,
        enhancedAvgSpeed: 3.33,
        totalAscent: 20,
        avgHeartRate: 130,
        avgCadence: null,
        totalCycles: null,
        intensity: null,
      },
    ],
    sets: [],
    workoutSteps: [],
    legs: null,
    owner: { name: 'Demo User', avatarUrl: null },
    originalFileFormat: 'gpx',
  }
}

function setNavigatorOnline(value: boolean): void {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value })
}

const mounted: Array<ReturnType<typeof mount>> = []

async function mountView() {
  const pinia = (await import('pinia')).createPinia()
  const auth = useAuthStore(pinia)
  auth.isAuthenticated = true
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  queryClient.setQueryData(queryKeys.currentUser(), currentUser)
  const wrapper = mount(ActivityDetailView, {
    global: {
      plugins: [pinia, i18n, [VueQueryPlugin, { queryClient }]],
      stubs: { RouterLink: { props: ['to'], template: '<a><slot /></a>' } },
    },
  })
  mounted.push(wrapper)
  await flushPromises()
  return wrapper
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 250))
  await flushPromises()
}

beforeEach(async () => {
  vi.clearAllMocks()
  route.params = { id: ACTIVITY_ID }
  setNavigatorOnline(false)
  window.dispatchEvent(new Event('offline'))
  await clearOfflineUserData()
  await syncOfflineServer(currentServerKey())
  await activateOfflineScope(SERVER, currentUser)
  vi.mocked(fetchActivityDetail).mockRejectedValue(new TypeError('Failed to fetch'))
  vi.mocked(fetchActivityLaps).mockRejectedValue(new TypeError('Failed to fetch'))
  vi.mocked(fetchActivityStreams).mockRejectedValue(new TypeError('Failed to fetch'))
})

afterEach(() => {
  mounted.splice(0).forEach((wrapper) => wrapper.unmount())
  setNavigatorOnline(true)
  window.dispatchEvent(new Event('online'))
})

describe('ActivityDetailView offline', () => {
  it('renders cached detail, streams and laps read-only with offline notices', async () => {
    const cached = detail()
    await cacheActivityDetail(scopeForUser(OWNER_ID), cached)
    await cacheActivityStreams(scopeForUser(OWNER_ID), ACTIVITY_ID, streams(), cached.activity)

    const wrapper = await mountView()
    await settle()

    expect(wrapper.text()).toContain('Saved trail run')
    expect(wrapper.text()).toContain(i18n.global.t('activities.offline.detailNotice'))
    // Writes are hidden: no action menu, no like/comment buttons, no gear editor.
    expect(
      wrapper
        .findAll('button')
        .some(
          (button) => button.attributes('aria-label') === i18n.global.t('activities.actions.menu'),
        ),
    ).toBe(false)
    expect(wrapper.find('[data-testid="activity-social-bar"]').findAll('button')).toHaveLength(0)
    expect(wrapper.text()).not.toContain(i18n.global.t('activities.gear.title'))
    // Map tiles are skipped and the saved route is sketched instead.
    expect(loadProvider).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain(i18n.global.t('activities.offline.mapUnavailable'))
    expect(wrapper.find('[data-testid="activity-laps-table"], table').exists()).toBe(true)
  })

  it('shows the offline missing-activity message when nothing is cached', async () => {
    const wrapper = await mountView()
    await settle()

    expect(wrapper.text()).toContain(i18n.global.t('activities.offline.detailErrorTitle'))
    expect(wrapper.text()).toContain(i18n.global.t('activities.offline.detailErrorDescription'))
  })
})
