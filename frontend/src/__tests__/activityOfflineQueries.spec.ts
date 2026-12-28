import 'fake-indexeddb/auto'

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

import type {
  ActivityDetail,
  ActivityMedia,
  ActivityStreams,
  ActivityWorkoutSet,
  ActivityWorkoutStep,
} from '@/features/activities/types'

import { HttpError } from '@/services/http'
import { OfflineSessionError } from '@/services/offlineSession'
import { useAuthStore } from '@/features/auth/stores/auth'
import {
  fetchActivityDetail,
  fetchActivityLaps,
  fetchActivityLegs,
  fetchActivitySets,
  fetchActivityStreams,
  fetchActivityWorkoutSteps,
  fetchUserActivitiesPage,
  fetchUserActivityTypes,
} from '@/features/activities/services/activities'
import { fetchActivityMedia } from '@/features/activities/services/activityMedia'
import {
  isOfflineReadError,
  loadActivitiesPageWithOfflineCache,
  loadActivityDetailWithOfflineCache,
  loadActivityLapsWithOfflineCache,
  loadActivityLegsWithOfflineCache,
  loadActivityMediaWithOfflineCache,
  loadActivitySetsWithOfflineCache,
  loadActivityStreamsWithOfflineCache,
  loadActivityTypesWithOfflineCache,
  loadActivityWorkoutStepsWithOfflineCache,
} from '@/features/activities/offline/activityOfflineQueries'
import {
  cacheActivitiesPage,
  cacheActivityDetail,
  cacheActivityStreams,
  cacheActivityTypes,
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
    fetchActivityLegs: vi.fn<typeof fetchActivityLegs>(),
    fetchActivitySets: vi.fn<typeof fetchActivitySets>(),
    fetchActivityWorkoutSteps: vi.fn<typeof fetchActivityWorkoutSteps>(),
  }
})

vi.mock('@/features/activities/services/activityMedia', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/features/activities/services/activityMedia')>()
  return {
    ...actual,
    fetchActivityMedia: vi.fn<typeof fetchActivityMedia>(),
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

function workouts(): { sets: ActivityWorkoutSet[]; steps: ActivityWorkoutStep[] } {
  return {
    sets: [
      {
        id: activityUuid(40),
        category: 1,
        categoryKey: 'bench_press',
        categorySubtype: 1,
        categorySubtypeKey: 'barbell_bench_press',
        duration: 60,
        repetitions: 10,
        setType: 'active',
        weight: 80,
      },
    ],
    steps: [
      {
        durationType: 'reps',
        durationValue: 10,
        exerciseCategory: 1,
        exerciseCategoryKey: 'bench_press',
        exerciseName: 1,
        exerciseNameKey: 'barbell_bench_press',
        exerciseWeight: 80,
        intensity: 'active',
        messageIndex: 0,
        name: null,
        secondaryTargetValue: null,
        targetType: null,
        targetValue: null,
      },
    ],
  }
}

function setNavigatorOnline(value: boolean): void {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value })
}

beforeEach(async () => {
  setActivePinia(createPinia())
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

describe('retryable offline session reads', () => {
  const media: ActivityMedia[] = [
    { id: activityUuid(9), activityId: ACTIVITY_ID, url: `/media/${ACTIVITY_ID}/photo` },
  ]
  const leg = makeActivitySummary({
    id: activityUuid(8),
    userId: OWNER_ID,
    parentActivityId: ACTIVITY_ID,
    name: 'Leg one',
  })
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
  const { sets, steps } = workouts()
  const activity = makeActivity({
    id: ACTIVITY_ID,
    userId: OWNER_ID,
    name: 'Cached detail',
    media,
  })
  const detail: ActivityDetail = {
    activity,
    laps,
    sets,
    workoutSteps: steps,
    legs: [leg],
    owner: null,
    originalFileFormat: 'gpx',
  }
  const page = {
    records: [makeActivitySummary({ id: ACTIVITY_ID, userId: OWNER_ID, name: 'Cached detail' })],
    total: 1,
  }

  beforeEach(async () => {
    const scope = scopeForUser(OWNER_ID)
    await cacheActivitiesPage(scope, params(), page)
    await cacheActivityTypes(scope, ['run', 'ride'])
    await cacheActivityDetail(scope, detail)
    await cacheActivityStreams(scope, ACTIVITY_ID, streams(), activity)
  })

  it('serves cached data without network while the browser is online but the session is offline', async () => {
    setNavigatorOnline(true)
    const auth = useAuthStore()
    auth.isAuthenticated = true
    auth.isOfflineSession = true

    expect(await loadActivitiesPageWithOfflineCache(params())).toEqual(page)
    expect(await loadActivityTypesWithOfflineCache(OWNER_ID)).toEqual(['run', 'ride'])
    expect(
      await loadActivityDetailWithOfflineCache(ACTIVITY_ID, {
        authenticated: true,
        viewerId: OWNER_ID,
      }),
    ).toEqual(detail)
    expect(
      await loadActivityStreamsWithOfflineCache(ACTIVITY_ID, {
        authenticated: true,
        viewerId: OWNER_ID,
      }),
    ).toEqual(streams())
    expect(
      await loadActivityLapsWithOfflineCache(ACTIVITY_ID, {
        authenticated: true,
        viewerId: OWNER_ID,
      }),
    ).toEqual(laps)
    expect(
      await loadActivityLegsWithOfflineCache(ACTIVITY_ID, {
        authenticated: true,
        viewerId: OWNER_ID,
      }),
    ).toEqual([leg])
    expect(
      await loadActivityWorkoutStepsWithOfflineCache(ACTIVITY_ID, {
        authenticated: true,
        viewerId: OWNER_ID,
      }),
    ).toEqual(steps)
    expect(
      await loadActivitySetsWithOfflineCache(ACTIVITY_ID, {
        authenticated: true,
        viewerId: OWNER_ID,
      }),
    ).toEqual(sets)
    expect(
      await loadActivityMediaWithOfflineCache(ACTIVITY_ID, {
        authenticated: true,
        viewerId: OWNER_ID,
      }),
    ).toEqual(media)

    expect(fetchUserActivitiesPage).not.toHaveBeenCalled()
    expect(fetchUserActivityTypes).not.toHaveBeenCalled()
    expect(fetchActivityDetail).not.toHaveBeenCalled()
    expect(fetchActivityStreams).not.toHaveBeenCalled()
    expect(fetchActivityLaps).not.toHaveBeenCalled()
    expect(fetchActivityLegs).not.toHaveBeenCalled()
    expect(fetchActivityWorkoutSteps).not.toHaveBeenCalled()
    expect(fetchActivitySets).not.toHaveBeenCalled()
    expect(fetchActivityMedia).not.toHaveBeenCalled()
  })

  it('falls back to cached data for any failure once the session becomes offline mid-request', async () => {
    const auth = useAuthStore()
    auth.isAuthenticated = true
    auth.isOfflineSession = false
    vi.mocked(fetchUserActivitiesPage).mockImplementationOnce(async () => {
      auth.isOfflineSession = true
      throw new HttpError(401, 'Unauthorized')
    })

    expect(await loadActivitiesPageWithOfflineCache(params())).toEqual(page)
  })

  it('throws an offline session error when the offline session has no cached copy', async () => {
    const auth = useAuthStore()
    auth.isAuthenticated = true
    auth.isOfflineSession = true

    await expect(
      loadActivityStreamsWithOfflineCache(activityUuid(99), {
        authenticated: true,
        viewerId: OWNER_ID,
      }),
    ).rejects.toBeInstanceOf(OfflineSessionError)
    expect(fetchActivityStreams).not.toHaveBeenCalled()
  })
})
