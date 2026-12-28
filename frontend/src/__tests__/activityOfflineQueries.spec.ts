import 'fake-indexeddb/auto'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { ActivityStreams } from '@/features/activities/types'

import { HttpError } from '@/services/http'
import {
  fetchActivityDetail,
  fetchActivityLaps,
  fetchActivityStreams,
  fetchUserActivitiesPage,
  fetchUserActivityTypes,
} from '@/features/activities/services/activities'
import {
  isOfflineReadError,
  loadActivitiesPageWithOfflineCache,
  loadActivityDetailWithOfflineCache,
  loadActivityLapsWithOfflineCache,
  loadActivityStreamsWithOfflineCache,
  loadActivityTypesWithOfflineCache,
} from '@/features/activities/offline/activityOfflineQueries'
import {
  cacheActivitiesPage,
  clearOfflineUserData,
  currentServerKey,
  scopeForUser,
  syncOfflineServer,
} from '@/features/activities/offline/activityOfflineCache'
import { makeActivity, makeActivitySummary, activityUuid, userUuid } from './fixtures/activity'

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
    fetchActivityDetail: vi.fn<typeof fetchActivityDetail>(),
    fetchActivityStreams: vi.fn<typeof fetchActivityStreams>(),
    fetchActivityLaps: vi.fn<typeof fetchActivityLaps>(),
  }
})

const OWNER_ID = userUuid(7)
const ACTIVITY_ID = activityUuid(1)

function params() {
  return {
    userId: OWNER_ID,
    page: 1,
    numRecords: 25,
    filters: { types: [], startDate: null, endDate: null, nameSearch: null },
    sortBy: 'start_time' as const,
    sortOrder: 'desc' as const,
  }
}

function streams(): ActivityStreams {
  return {
    offsetsMs: [0, 1000],
    latitude: [38.7, 38.71],
    longitude: [-9.1, -9.1],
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

beforeEach(async () => {
  vi.clearAllMocks()
  setNavigatorOnline(true)
  await clearOfflineUserData()
  await syncOfflineServer(currentServerKey())
})

describe('isOfflineReadError', () => {
  it('treats transport failures as offline but not HTTP errors or aborts', () => {
    expect(isOfflineReadError(new TypeError('Failed to fetch'))).toBe(true)
    expect(isOfflineReadError(new DOMException('timed out', 'TimeoutError'))).toBe(true)
    expect(isOfflineReadError(new HttpError(500, 'Server Error'))).toBe(false)
    expect(isOfflineReadError(new DOMException('aborted', 'AbortError'))).toBe(false)
    setNavigatorOnline(false)
    expect(isOfflineReadError(new HttpError(500, 'Server Error'))).toBe(true)
    setNavigatorOnline(true)
  })
})

describe('offline query wrappers', () => {
  it('caches list pages and types on success and serves them on a network error', async () => {
    const page = {
      records: [makeActivitySummary({ id: ACTIVITY_ID, userId: OWNER_ID, name: 'Saved run' })],
      total: 1,
    }
    vi.mocked(fetchUserActivitiesPage).mockResolvedValueOnce(page)
    expect(await loadActivitiesPageWithOfflineCache(params())).toEqual(page)

    vi.mocked(fetchUserActivityTypes).mockResolvedValueOnce(['run', 'ride'])
    expect(await loadActivityTypesWithOfflineCache(OWNER_ID)).toEqual(['run', 'ride'])

    vi.mocked(fetchUserActivitiesPage).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    expect(await loadActivitiesPageWithOfflineCache(params())).toEqual(page)
    vi.mocked(fetchUserActivityTypes).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    expect(await loadActivityTypesWithOfflineCache(OWNER_ID)).toEqual(['run', 'ride'])
  })

  it('falls back to a cached summary and a cached route/laps offline', async () => {
    const summary = makeActivitySummary({ id: ACTIVITY_ID, userId: OWNER_ID, name: 'Summary run' })
    await cacheActivitiesPage(scopeForUser(OWNER_ID), params(), { records: [summary], total: 1 })

    setNavigatorOnline(false)
    vi.mocked(fetchUserActivitiesPage).mockRejectedValue(new TypeError('Failed to fetch'))
    vi.mocked(fetchActivityDetail).mockRejectedValue(new TypeError('Failed to fetch'))
    const detail = await loadActivityDetailWithOfflineCache(ACTIVITY_ID, {
      authenticated: true,
      viewerId: OWNER_ID,
    })
    expect(detail?.activity.name).toBe('Summary run')
    expect(detail?.activity.privateNotes).toBeNull()
    expect(detail?.laps).toBeNull()

    vi.mocked(fetchActivityStreams).mockResolvedValueOnce(streams())
    await loadActivityStreamsWithOfflineCache(ACTIVITY_ID, {
      authenticated: true,
      viewerId: OWNER_ID,
      maxPoints: 120,
    })
    expect(fetchActivityStreams).toHaveBeenCalledWith(
      ACTIVITY_ID,
      expect.objectContaining({ authenticated: true }),
      120,
    )
    vi.mocked(fetchActivityStreams).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    expect(
      await loadActivityStreamsWithOfflineCache(ACTIVITY_ID, {
        authenticated: true,
        viewerId: OWNER_ID,
      }),
    ).toEqual(streams())

    const laps = [
      {
        id: activityUuid(30),
        totalDistance: 1000,
        totalElapsedTime: 300,
        totalTimerTime: 300,
        enhancedAvgPace: 0.3,
        enhancedAvgSpeed: 3.33,
        totalAscent: null,
        avgHeartRate: null,
        avgCadence: null,
        totalCycles: null,
        intensity: null,
      },
    ]
    vi.mocked(fetchActivityLaps).mockResolvedValueOnce(laps)
    await loadActivityLapsWithOfflineCache(ACTIVITY_ID, { authenticated: true, viewerId: OWNER_ID })
    vi.mocked(fetchActivityLaps).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    expect(
      await loadActivityLapsWithOfflineCache(ACTIVITY_ID, {
        authenticated: true,
        viewerId: OWNER_ID,
      }),
    ).toEqual(laps)

    // Activity made from a summary remains a valid Activity shape.
    expect(makeActivity(summary).id).toBe(ACTIVITY_ID)
  })
})
