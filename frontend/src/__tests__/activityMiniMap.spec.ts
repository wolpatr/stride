import 'fake-indexeddb/auto'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'

import type { ActivityStreams } from '@/features/activities/types'

import i18n from '@/i18n'
import ActivityMiniMap from '@/features/activities/components/ActivityMiniMap.vue'
import {
  enqueueMiniMapTask,
  MINI_MAP_CONCURRENCY,
  MINI_MAP_ROOT_MARGIN,
} from '@/features/activities/composables/useActivityMiniMap'
import { fetchActivityStreams } from '@/features/activities/services/activities'
import {
  cacheActivityStreams,
  clearOfflineUserData,
  currentServerKey,
  scopeForUser,
  syncOfflineServer,
} from '@/features/activities/offline/activityOfflineCache'
import { makeActivitySummary, activityUuid, userUuid } from './fixtures/activity'
import { authedPinia } from './fixtures/authedPinia'

vi.mock('@/services/runtime', () => ({
  getApiBaseUrl: () => 'https://stride.example/api/v1',
  getBackendAssetUrl: (path: string) => path,
  getRuntimeBackendHost: () => 'https://stride.example',
}))

vi.mock('@/features/activities/services/activities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/activities/services/activities')>()
  return {
    ...actual,
    fetchActivityStreams: vi.fn<typeof fetchActivityStreams>(),
  }
})

const OWNER_ID = userUuid(7)
const OTHER_ID = userUuid(8)

function streams(count = 3): ActivityStreams {
  return {
    offsetsMs: Array.from({ length: count }, (_, index) => index * 1000),
    latitude: Array.from({ length: count }, (_, index) => 38.7 + index * 0.001),
    longitude: Array.from({ length: count }, (_, index) => -9.1 - index * 0.001),
    elevation: null,
    heartRate: null,
    power: null,
    cadence: null,
    speed: null,
    pace: null,
    temperature: null,
    distance: null,
    hrZones: null,
  }
}

class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = []
  readonly callback: IntersectionObserverCallback
  readonly options: IntersectionObserverInit | undefined
  observed: Element | null = null

  constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
    this.callback = callback
    this.options = options
    FakeIntersectionObserver.instances.push(this)
  }

  observe(element: Element): void {
    this.observed = element
  }

  disconnect(): void {
    this.observed = null
  }

  unobserve(): void {}

  trigger(isIntersecting: boolean): void {
    if (!this.observed) {
      return
    }
    this.callback(
      [{ isIntersecting, target: this.observed } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    )
  }
}

function setNavigatorOnline(value: boolean): void {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value })
}

function mountMiniMap(activity = makeActivitySummary({ id: activityUuid(1), userId: OWNER_ID })) {
  return mount(ActivityMiniMap, {
    props: { activity, currentUserId: OWNER_ID },
    global: {
      plugins: [authedPinia(), i18n],
      stubs: { RouterLink: { props: ['to'], template: '<a><slot /></a>' } },
    },
  })
}

beforeEach(async () => {
  vi.clearAllMocks()
  FakeIntersectionObserver.instances = []
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
  setNavigatorOnline(true)
  window.dispatchEvent(new Event('online'))
  await clearOfflineUserData()
  await syncOfflineServer(currentServerKey())
  vi.mocked(fetchActivityStreams).mockResolvedValue(streams())
})

afterEach(() => {
  vi.unstubAllGlobals()
  setNavigatorOnline(true)
  window.dispatchEvent(new Event('online'))
})

describe('ActivityMiniMap lazy loading', () => {
  it('waits for intersection, then requests a bounded stream and sketches the route', async () => {
    const wrapper = mountMiniMap()
    await flushPromises()
    await nextTick()

    expect(FakeIntersectionObserver.instances).toHaveLength(1)
    const observer = FakeIntersectionObserver.instances[0]!
    expect(observer.options?.rootMargin).toBe(MINI_MAP_ROOT_MARGIN)
    expect(fetchActivityStreams).not.toHaveBeenCalled()

    observer.trigger(false)
    await flushPromises()
    expect(fetchActivityStreams).not.toHaveBeenCalled()

    observer.trigger(true)
    await vi.waitFor(() => expect(fetchActivityStreams).toHaveBeenCalledTimes(1))
    expect(fetchActivityStreams).toHaveBeenCalledWith(
      activityUuid(1),
      expect.objectContaining({ authenticated: true }),
      120,
    )
    await vi.waitFor(() =>
      expect(wrapper.find('[data-testid="activity-mini-map"] svg polyline').exists()).toBe(true),
    )
  })

  it('uses the server thumbnail lazily without fetching streams', async () => {
    const wrapper = mountMiniMap(
      makeActivitySummary({
        id: activityUuid(2),
        userId: OWNER_ID,
        mapThumbnailUrl: `/api/v1/activities/${activityUuid(2)}/thumbnail?t=x`,
      }),
    )

    const image = wrapper.find('[data-testid="activity-mini-map"] img')
    expect(image.exists()).toBe(true)
    expect(image.attributes('loading')).toBe('lazy')
    expect(image.attributes('src')).toContain('/thumbnail?t=x')
    expect(fetchActivityStreams).not.toHaveBeenCalled()
  })

  it('does not fetch or render a map the viewer may not see', async () => {
    const other = mount(ActivityMiniMap, {
      props: {
        activity: makeActivitySummary({
          id: activityUuid(3),
          userId: OWNER_ID,
          mapThumbnailUrl: `/api/v1/activities/${activityUuid(3)}/thumbnail?t=x`,
          privacy: { ...makeActivitySummary().privacy, hideMap: true },
        }),
        currentUserId: OTHER_ID,
      },
      global: {
        plugins: [authedPinia(), i18n],
        stubs: { RouterLink: { props: ['to'], template: '<a><slot /></a>' } },
      },
    })

    expect(other.find('[data-testid="activity-mini-map"]').exists()).toBe(false)
    expect(FakeIntersectionObserver.instances).toHaveLength(0)
    expect(fetchActivityStreams).not.toHaveBeenCalled()
  })

  it('renders a cached route offline without requesting the network', async () => {
    const activity = makeActivitySummary({ id: activityUuid(4), userId: OWNER_ID })
    await cacheActivityStreams(scopeForUser(OWNER_ID), activity.id, streams(), activity)
    setNavigatorOnline(false)
    window.dispatchEvent(new Event('offline'))
    vi.mocked(fetchActivityStreams).mockClear()

    const wrapper = mountMiniMap(activity)
    await flushPromises()
    await nextTick()
    FakeIntersectionObserver.instances[0]!.trigger(true)
    await flushPromises()

    expect(fetchActivityStreams).not.toHaveBeenCalled()
    await vi.waitFor(() =>
      expect(wrapper.find('[data-testid="activity-mini-map"] svg polyline').exists()).toBe(true),
    )
  })

  it('retries a route that could not be loaded offline when connectivity returns', async () => {
    setNavigatorOnline(false)
    window.dispatchEvent(new Event('offline'))
    vi.mocked(fetchActivityStreams).mockClear()

    const wrapper = mountMiniMap()
    await flushPromises()
    await nextTick()
    FakeIntersectionObserver.instances[0]!.trigger(true)
    await flushPromises()

    expect(fetchActivityStreams).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="activity-mini-map"]').exists()).toBe(true)

    setNavigatorOnline(true)
    window.dispatchEvent(new Event('online'))
    await vi.waitFor(() => expect(fetchActivityStreams).toHaveBeenCalledTimes(1))
    await vi.waitFor(() =>
      expect(wrapper.find('[data-testid="activity-mini-map"] svg polyline').exists()).toBe(true),
    )
  })

  it('does not reload a route when the card re-enters the viewport after it loaded', async () => {
    const wrapper = mountMiniMap()
    await flushPromises()
    await nextTick()
    const observer = FakeIntersectionObserver.instances[0]!

    observer.trigger(true)
    await vi.waitFor(() => expect(fetchActivityStreams).toHaveBeenCalledTimes(1))
    await vi.waitFor(() =>
      expect(wrapper.find('[data-testid="activity-mini-map"] svg polyline').exists()).toBe(true),
    )

    observer.trigger(false)
    await flushPromises()
    observer.trigger(true)
    await flushPromises()

    expect(fetchActivityStreams).toHaveBeenCalledTimes(1)
  })

  it('keeps the box and retries after a transient route failure while online', async () => {
    vi.mocked(fetchActivityStreams).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const wrapper = mountMiniMap()
    await flushPromises()
    await nextTick()
    const observer = FakeIntersectionObserver.instances[0]!
    observer.trigger(true)
    await vi.waitFor(() => expect(fetchActivityStreams).toHaveBeenCalledTimes(1))
    await flushPromises()

    expect(wrapper.find('[data-testid="activity-mini-map"]').exists()).toBe(true)

    observer.trigger(false)
    await flushPromises()
    observer.trigger(true)
    await vi.waitFor(() => expect(fetchActivityStreams).toHaveBeenCalledTimes(2))
    await vi.waitFor(() =>
      expect(wrapper.find('[data-testid="activity-mini-map"] svg polyline').exists()).toBe(true),
    )
  })
})

describe('mini-map request concurrency cap', () => {
  it('runs at most MINI_MAP_CONCURRENCY tasks at once and drains the queue in order', async () => {
    expect(MINI_MAP_CONCURRENCY).toBe(2)
    const started: number[] = []
    const resolvers: Array<() => void> = []
    const tasks = [0, 1, 2, 3].map((index) =>
      enqueueMiniMapTask(
        () =>
          new Promise<number>((resolve) => {
            started.push(index)
            resolvers.push(() => resolve(index))
          }),
      ),
    )
    await flushPromises()

    expect(started).toEqual([0, 1])

    resolvers[0]!()
    await flushPromises()
    expect(started).toEqual([0, 1, 2])

    resolvers[1]!()
    await flushPromises()
    expect(started).toEqual([0, 1, 2, 3])

    resolvers[2]!()
    resolvers[3]!()
    await expect(Promise.all(tasks)).resolves.toEqual([0, 1, 2, 3])
  })
})
