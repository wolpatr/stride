import 'fake-indexeddb/auto'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

import type { ActivityStreams } from '@/features/activities/types'

import i18n from '@/i18n'
import ActivitiesMapView from '@/features/activities/components/ActivitiesMapView.vue'
import { fetchActivityStreams } from '@/features/activities/services/activities'
import {
  clearOfflineUserData,
  currentServerKey,
  syncOfflineServer,
} from '@/features/activities/offline/activityOfflineCache'
import { makeActivitySummary, activityUuid, userUuid } from './fixtures/activity'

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

vi.mock('@/features/activities/components/ActivitiesMap.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      name: 'ActivitiesMapStub',
      props: {
        markers: { type: Array, default: () => [] },
        track: { type: Object, default: () => ({ points: [] }) },
        offline: { type: Boolean, default: false },
      },
      emits: ['select-marker'],
      setup(props) {
        return () =>
          h('div', {
            'data-testid': 'activities-map-stub',
            'data-markers': String((props.markers as unknown[]).length),
            'data-track-points': String(
              ((props.track as { points?: unknown[] }).points ?? []).length,
            ),
            'data-offline': String(props.offline),
          })
      },
    }),
  }
})

const OWNER_ID = userUuid(7)
const FIRST_ID = activityUuid(1)
const SECOND_ID = activityUuid(2)

function streamsFor(latOffset: number): ActivityStreams {
  return {
    offsetsMs: [0, 1000, 2000],
    latitude: [38.7 + latOffset, 38.71 + latOffset, 38.72 + latOffset],
    longitude: [-9.1, -9.1, -9.1],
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

function setNavigatorOnline(value: boolean): void {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value })
}

async function mountView(
  offline = false,
  activities = [
    makeActivitySummary({ id: FIRST_ID, userId: OWNER_ID, name: 'First run' }),
    makeActivitySummary({ id: SECOND_ID, userId: OWNER_ID, name: 'Second run' }),
  ],
) {
  const wrapper = mount(ActivitiesMapView, {
    props: { activities, currentUserId: OWNER_ID, offline },
    global: {
      plugins: [i18n],
      stubs: { RouterLink: { props: ['to'], template: '<a><slot /></a>' } },
    },
  })
  await flushPromises()
  return wrapper
}

beforeEach(async () => {
  vi.clearAllMocks()
  setNavigatorOnline(true)
  window.dispatchEvent(new Event('online'))
  await clearOfflineUserData()
  await syncOfflineServer(currentServerKey())
  vi.mocked(fetchActivityStreams).mockImplementation(async (id) =>
    id === FIRST_ID ? streamsFor(0) : streamsFor(1),
  )
})

afterEach(() => {
  setNavigatorOnline(true)
  window.dispatchEvent(new Event('online'))
})

describe('ActivitiesMapView', () => {
  it('loads bounded routes for the filtered activities and marks them on the map', async () => {
    const wrapper = await mountView()

    await vi.waitFor(() =>
      expect(wrapper.find('[data-testid="activities-map-stub"]').attributes('data-markers')).toBe(
        '2',
      ),
    )
    expect(fetchActivityStreams).toHaveBeenCalledTimes(2)
    expect(fetchActivityStreams).toHaveBeenCalledWith(
      FIRST_ID,
      expect.objectContaining({ authenticated: true }),
      120,
    )
    expect(
      wrapper.find('[data-testid="activities-map-stub"]').attributes('data-track-points'),
    ).toBe('0')
  })

  it('highlights the selected route and offers to open the activity', async () => {
    const wrapper = await mountView()
    await vi.waitFor(() =>
      expect(wrapper.find('[data-testid="activities-map-stub"]').attributes('data-markers')).toBe(
        '2',
      ),
    )

    const mapStub = wrapper.findComponent({ name: 'ActivitiesMapStub' })
    mapStub.vm.$emit('select-marker', FIRST_ID)
    await flushPromises()

    const map = wrapper.find('[data-testid="activities-map-stub"]')
    expect(map.attributes('data-track-points')).toBe('3')
    expect(wrapper.text()).toContain('First run')
    expect(wrapper.text()).toContain(i18n.global.t('activities.mapView.open'))
  })

  it('does not fetch routes or markers while offline', async () => {
    setNavigatorOnline(false)
    window.dispatchEvent(new Event('offline'))

    const wrapper = await mountView(true)

    expect(fetchActivityStreams).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="activities-map-stub"]').attributes('data-offline')).toBe(
      'true',
    )
    expect(wrapper.find('[data-testid="activities-map-stub"]').attributes('data-markers')).toBe('0')
  })

  it('shows a message when no activity on the page has a map route', async () => {
    vi.mocked(fetchActivityStreams).mockResolvedValue({
      ...streamsFor(0),
      latitude: null,
      longitude: null,
    })

    const wrapper = await mountView(false, [
      makeActivitySummary({ id: FIRST_ID, userId: OWNER_ID, name: 'Indoor run' }),
    ])

    await vi.waitFor(() =>
      expect(wrapper.text()).toContain(i18n.global.t('activities.mapView.empty')),
    )
  })
})
