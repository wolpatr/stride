import 'fake-indexeddb/auto'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { User } from '@/features/auth/types'
import type {
  ActivityDetail,
  ActivityLap,
  ActivityStreams,
  ActivitySummary,
} from '@/features/activities/types'
import type { ActivityListParams } from '@/features/activities/services/activities'

import {
  activateOfflineScope,
  activitiesPageCacheKey,
  cacheActivitiesPage,
  cacheActivityDetail,
  cacheActivityLaps,
  cacheActivityStreams,
  cacheActivityTypes,
  clearOfflineUserData,
  currentServerKey,
  readCachedActivitiesPage,
  readCachedActivityDetail,
  readCachedActivityLaps,
  readCachedActivityStreams,
  readCachedActivitySummary,
  readCachedActivityTypes,
  readOfflineUser,
  scopeForUser,
  syncOfflineServer,
} from '@/features/activities/offline/activityOfflineCache'
import {
  OFFLINE_CACHE_MAX_AGE_MS,
  OFFLINE_CACHE_MAX_BYTES,
  OFFLINE_CACHE_MAX_ENTRIES,
  planCacheEviction,
  sanitizeActivityDetailForCache,
  sanitizeActivityLapsForCache,
  sanitizeActivityStreamsForCache,
  sanitizeActivitySummaryForCache,
  type CacheEntryMeta,
  type OfflineScope,
} from '@/features/activities/offline/offlineCachePolicy'
import { makeActivity, makeActivitySummary, activityUuid, userUuid } from './fixtures/activity'

vi.mock('@/services/runtime', () => ({
  getApiBaseUrl: () => 'https://stride.example/api/v1',
  getBackendAssetUrl: (path: string) => path,
  getRuntimeBackendHost: () => 'https://stride.example',
}))

const OWNER_ID = userUuid(7)
const OTHER_ID = userUuid(8)
const SERVER = 'https://stride.example/api/v1'

const user: User = {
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

function listParams(overrides: Partial<ActivityListParams> = {}): ActivityListParams {
  return {
    userId: OWNER_ID,
    page: 1,
    numRecords: 25,
    filters: { types: [], startDate: null, endDate: null, nameSearch: null },
    sortBy: 'start_time',
    sortOrder: 'desc',
    ...overrides,
  }
}

function streams(): ActivityStreams {
  return {
    offsetsMs: [0, 1000, 2000],
    latitude: [38.7, 38.71, 38.72],
    longitude: [-9.1, -9.1, -9.1],
    elevation: [100, 110, 120],
    heartRate: [120, 130, 140],
    power: [200, 210, 220],
    cadence: [80, 82, 84],
    speed: [3, 3.1, 3.2],
    pace: [0.33, 0.32, 0.31],
    temperature: [20, 20, 21],
    distance: [0, 100, 200],
    hrZones: [{ zone: 1, percent: 100, hrRange: '< 100', timeSeconds: 60 }],
  }
}

function laps(): ActivityLap[] {
  return [
    {
      id: activityUuid(30),
      totalDistance: 1000,
      totalElapsedTime: 300,
      totalTimerTime: 300,
      enhancedAvgPace: 0.3,
      enhancedAvgSpeed: 3.33,
      totalAscent: 10,
      avgHeartRate: 150,
      avgCadence: 80,
      totalCycles: 100,
      intensity: null,
    },
  ]
}

function detailFor(activity: ActivitySummary): ActivityDetail {
  return {
    activity: makeActivity({ ...activity, privateNotes: 'owner notes' }),
    laps: laps(),
    sets: [
      {
        id: activityUuid(40),
        category: null,
        categoryKey: null,
        categorySubtype: null,
        categorySubtypeKey: null,
        duration: 30,
        repetitions: 5,
        setType: 'active',
        weight: 10,
      },
    ],
    workoutSteps: [
      {
        durationType: 'reps',
        durationValue: 5,
        exerciseCategory: null,
        exerciseCategoryKey: null,
        exerciseName: null,
        exerciseNameKey: null,
        exerciseWeight: null,
        intensity: 'active',
        messageIndex: 0,
        name: null,
        secondaryTargetValue: null,
        targetType: null,
        targetValue: null,
      },
    ],
    legs: null,
    owner: { name: 'Demo User', avatarUrl: null },
    originalFileFormat: 'gpx',
  }
}

beforeEach(async () => {
  await clearOfflineUserData()
  await syncOfflineServer(SERVER)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('offline cache scoping', () => {
  it('keeps pages, details, streams, laps and types separate by server and user', async () => {
    const scopeA: OfflineScope = { server: 'https://a.example/api/v1', userId: OWNER_ID }
    const scopeOtherUser: OfflineScope = { server: 'https://a.example/api/v1', userId: OTHER_ID }
    const scopeOtherServer: OfflineScope = { server: 'https://b.example/api/v1', userId: OWNER_ID }
    const activity = makeActivitySummary({
      id: activityUuid(1),
      userId: OWNER_ID,
      name: 'Saved run',
    })
    const page = { records: [activity], total: 1 }
    const detail = detailFor(activity)
    const params = listParams({ userId: OWNER_ID })

    await cacheActivitiesPage(scopeA, params, page)
    await cacheActivityDetail(scopeA, detail)
    await cacheActivityStreams(scopeA, activity.id, streams(), activity)
    await cacheActivityLaps(scopeA, activity.id, laps(), activity)
    await cacheActivityTypes(scopeA, ['run', 'ride'])

    expect(await readCachedActivitiesPage(scopeA, params)).toEqual(page)
    expect((await readCachedActivityDetail(scopeA, activity.id))?.activity.name).toBe('Saved run')
    expect(await readCachedActivityStreams(scopeA, activity.id)).toEqual(streams())
    expect(await readCachedActivityLaps(scopeA, activity.id)).toEqual(laps())
    expect(await readCachedActivityTypes(scopeA)).toEqual(['run', 'ride'])

    expect(await readCachedActivitiesPage(scopeOtherUser, params)).toBeNull()
    expect(await readCachedActivityDetail(scopeOtherUser, activity.id)).toBeNull()
    expect(await readCachedActivityStreams(scopeOtherUser, activity.id)).toBeNull()
    expect(await readCachedActivityLaps(scopeOtherUser, activity.id)).toBeNull()
    expect(await readCachedActivityTypes(scopeOtherUser)).toBeNull()
    expect(await readCachedActivitiesPage(scopeOtherServer, params)).toBeNull()
  })

  it('keys list pages by page, filters, sort and size', () => {
    const base = listParams()
    const key = activitiesPageCacheKey(base)

    expect(key).not.toBe(activitiesPageCacheKey(listParams({ page: 2 })))
    expect(key).not.toBe(activitiesPageCacheKey(listParams({ numRecords: 10 })))
    expect(
      key !== activitiesPageCacheKey(listParams({ filters: { ...base.filters, types: ['run'] } })),
    ).toBe(true)
    expect(key).not.toBe(activitiesPageCacheKey(listParams({ sortBy: 'distance' })))
    expect(key).not.toBe(activitiesPageCacheKey(listParams({ sortOrder: 'asc' })))
    expect(key).not.toBe(
      activitiesPageCacheKey(listParams({ filters: { ...base.filters, nameSearch: 'tempo' } })),
    )
  })

  it('falls back to summaries embedded in a cached page for offline detail', async () => {
    const scope: OfflineScope = { server: SERVER, userId: OWNER_ID }
    const activity = makeActivitySummary({ id: activityUuid(4), userId: OWNER_ID })
    await cacheActivitiesPage(scope, listParams(), { records: [activity], total: 1 })

    expect(await readCachedActivitySummary(scope, activity.id)).toEqual(activity)
  })

  it('caches the summaries of multisport legs with the parent detail', async () => {
    const scope: OfflineScope = { server: SERVER, userId: OWNER_ID }
    const parent = makeActivitySummary({ id: activityUuid(6), userId: OWNER_ID, name: 'Triathlon' })
    const leg = makeActivitySummary({
      id: activityUuid(7),
      userId: OWNER_ID,
      parentActivityId: parent.id,
      name: 'Saved leg',
    })
    await cacheActivityDetail(scope, { ...detailFor(parent), legs: [leg] })

    expect(await readCachedActivitySummary(scope, leg.id)).toEqual(leg)
  })

  it('does not let a mini-map stream replace a larger cached detail stream', async () => {
    const scope: OfflineScope = { server: SERVER, userId: OWNER_ID }
    const activity = makeActivitySummary({ id: activityUuid(5), userId: OWNER_ID })
    const full = {
      ...streams(),
      offsetsMs: [0, 1000, 2000, 3000],
      latitude: [1, 2, 3, 4],
      longitude: [1, 2, 3, 4],
    }
    const mini = streams()

    await cacheActivityStreams(scope, activity.id, full, activity)
    await cacheActivityStreams(scope, activity.id, mini, activity)

    expect(await readCachedActivityStreams(scope, activity.id)).toEqual(full)
  })
})

describe('offline cache privacy filtering', () => {
  it('masks hidden fields for non-owners and keeps them for the owner', () => {
    const hidden = makeActivitySummary({
      id: activityUuid(10),
      userId: OWNER_ID,
      mapThumbnailUrl: '/api/v1/activities/1/thumbnail',
      startTime: '2024-05-01T07:00:00Z',
      city: 'Lisbon',
      country: 'Portugal',
      averageHr: 150,
      calories: 600,
      averagePower: 250,
      averageCadence: 80,
      pace: 0.3,
      averageSpeed: 3,
      elevationGain: 100,
      gearId: activityUuid(11),
      stravaActivityId: 123,
      privacy: {
        ...makeActivitySummary().privacy,
        hideStartTime: true,
        hideLocation: true,
        hideMap: true,
        hideHr: true,
        hideCalories: true,
        hidePower: true,
        hideCadence: true,
        hidePace: true,
        hideSpeed: true,
        hideElevation: true,
        hideGear: true,
      },
    })

    const ownerCopy = sanitizeActivitySummaryForCache(hidden, OWNER_ID)!
    expect(ownerCopy.mapThumbnailUrl).toBe('/api/v1/activities/1/thumbnail')
    expect(ownerCopy.averageHr).toBe(150)
    expect(ownerCopy.city).toBe('Lisbon')

    const otherCopy = sanitizeActivitySummaryForCache(hidden, OTHER_ID)!
    expect(otherCopy.mapThumbnailUrl).toBeNull()
    expect(otherCopy.startTime).toBeNull()
    expect(otherCopy.city).toBeNull()
    expect(otherCopy.country).toBeNull()
    expect(otherCopy.timezone).toBeNull()
    expect(otherCopy.averageHr).toBeNull()
    expect(otherCopy.maxHr).toBeNull()
    expect(otherCopy.calories).toBeNull()
    expect(otherCopy.caloriesMethod).toBeNull()
    expect(otherCopy.averagePower).toBeNull()
    expect(otherCopy.averageCadence).toBeNull()
    expect(otherCopy.totalCycles).toBeNull()
    expect(otherCopy.pace).toBeNull()
    expect(otherCopy.averageSpeed).toBeNull()
    expect(otherCopy.elevationGain).toBeNull()
    expect(otherCopy.gearId).toBeNull()
    expect(otherCopy.stravaActivityId).toBeNull()
    expect(otherCopy.garminActivityId).toBeNull()
    expect(ownerCopy.startTime).toBe('2024-05-01T07:00:00Z')
    expect(ownerCopy.stravaActivityId).toBe(123)
  })

  it('refuses to cache private or hidden activities the viewer does not own', () => {
    expect(
      sanitizeActivitySummaryForCache(
        makeActivitySummary({ userId: OWNER_ID, visibility: 'private' }),
        OTHER_ID,
      ),
    ).toBeNull()
    expect(
      sanitizeActivitySummaryForCache(
        makeActivitySummary({ userId: OWNER_ID, isHidden: true }),
        OTHER_ID,
      ),
    ).toBeNull()
    expect(
      sanitizeActivitySummaryForCache(
        makeActivitySummary({ userId: OWNER_ID, visibility: 'private' }),
        OWNER_ID,
      ),
    ).not.toBeNull()
  })

  it('drops private notes, hidden laps, workout data and hidden channels for non-owners', () => {
    const activity = makeActivitySummary({
      userId: OWNER_ID,
      privacy: {
        ...makeActivitySummary().privacy,
        hideMap: true,
        hideElevation: true,
        hideHr: true,
        hidePower: true,
        hideCadence: true,
        hidePace: true,
        hideSpeed: true,
        hideLaps: true,
        hideWorkoutSetsSteps: true,
      },
    })
    const detail = sanitizeActivityDetailForCache(detailFor(activity), OTHER_ID)!
    expect(detail.activity.privateNotes).toBeNull()
    expect(detail.laps).toEqual([])
    expect(detail.sets).toEqual([])
    expect(detail.workoutSteps).toEqual([])
    expect(detail.originalFileFormat).toBeNull()

    const safeStreams = sanitizeActivityStreamsForCache(streams(), activity, OTHER_ID)
    expect(safeStreams.latitude).toBeNull()
    expect(safeStreams.longitude).toBeNull()
    expect(safeStreams.elevation).toBeNull()
    expect(safeStreams.heartRate).toBeNull()
    expect(safeStreams.hrZones).toBeNull()
    expect(safeStreams.power).toBeNull()
    expect(safeStreams.cadence).toBeNull()
    expect(safeStreams.speed).toBeNull()
    expect(safeStreams.pace).toBeNull()
    expect(safeStreams.distance).toBeNull()
    expect(safeStreams.temperature).not.toBeNull()

    expect(sanitizeActivityLapsForCache(laps(), activity, OTHER_ID)).toEqual([])
    expect(sanitizeActivityStreamsForCache(streams(), activity, OWNER_ID).latitude).not.toBeNull()
  })

  it('filters non-public activities out of a cached page', async () => {
    const scope: OfflineScope = { server: SERVER, userId: OTHER_ID }
    const visible = makeActivitySummary({ id: activityUuid(20), userId: OWNER_ID })
    const privateActivity = makeActivitySummary({
      id: activityUuid(21),
      userId: OWNER_ID,
      visibility: 'private',
    })
    await cacheActivitiesPage(scope, listParams({ userId: OTHER_ID }), {
      records: [visible, privateActivity],
      total: 2,
    })

    const page = await readCachedActivitiesPage(scope, listParams({ userId: OTHER_ID }))
    expect(page?.records.map((record) => record.id)).toEqual([visible.id])
  })
})

describe('offline cache eviction', () => {
  const now = 1_000_000_000

  it('evicts entries older than the max age unless protected', () => {
    const entries: CacheEntryMeta[] = [
      { key: 'old', updatedAt: now - OFFLINE_CACHE_MAX_AGE_MS - 1, size: 10 },
      { key: 'fresh', updatedAt: now, size: 10 },
      { key: 'protected', updatedAt: now - OFFLINE_CACHE_MAX_AGE_MS - 1, size: 10 },
    ]

    expect(planCacheEviction(entries, now, 'protected').sort()).toEqual(['old'])
  })

  it('evicts the least recently written entries over the entry count limit', () => {
    const entries: CacheEntryMeta[] = Array.from(
      { length: OFFLINE_CACHE_MAX_ENTRIES + 2 },
      (_, index) => ({
        key: `entry-${index}`,
        updatedAt: now - (OFFLINE_CACHE_MAX_ENTRIES + 2 - index) * 1000,
        size: 10,
      }),
    )

    expect(planCacheEviction(entries, now).sort()).toEqual(['entry-0', 'entry-1'])
  })

  it('evicts the oldest entries until under the byte budget, keeping the protected entry', () => {
    const entries: CacheEntryMeta[] = [
      { key: 'oldest', updatedAt: now - 3000, size: OFFLINE_CACHE_MAX_BYTES / 2 },
      { key: 'older', updatedAt: now - 2000, size: OFFLINE_CACHE_MAX_BYTES / 2 },
      { key: 'newest', updatedAt: now, size: 1000 },
    ]

    expect(planCacheEviction(entries, now, 'newest').sort()).toEqual(['oldest'])
  })

  it('prunes expired entries when new data is written', async () => {
    const start = new Date('2026-01-01T00:00:00Z').getTime()
    const now = vi.spyOn(Date, 'now').mockReturnValue(start)
    const scope: OfflineScope = { server: SERVER, userId: OWNER_ID }
    const first = makeActivitySummary({ id: activityUuid(50), name: 'Old run' })
    const second = makeActivitySummary({ id: activityUuid(51), name: 'New run' })

    await cacheActivitiesPage(scope, listParams({ page: 1 }), { records: [first], total: 1 })
    now.mockReturnValue(start + OFFLINE_CACHE_MAX_AGE_MS + 1)
    await cacheActivitiesPage(scope, listParams({ page: 2 }), { records: [second], total: 1 })
    now.mockRestore()

    expect(await readCachedActivitiesPage(scope, listParams({ page: 1 }))).toBeNull()
    expect(await readCachedActivitiesPage(scope, listParams({ page: 2 }))).not.toBeNull()
  })
})

describe('offline cache user and server lifecycle', () => {
  it('stores the last user without credentials and clears it on logout', async () => {
    await activateOfflineScope(SERVER, user)
    await cacheActivitiesPage(scopeForUser(OWNER_ID), listParams(), {
      records: [makeActivitySummary({ id: activityUuid(60), userId: OWNER_ID })],
      total: 1,
    })

    const cachedUser = await readOfflineUser(SERVER)
    expect(cachedUser).toEqual(user)
    expect(cachedUser).not.toHaveProperty('access_token')
    expect(cachedUser).not.toHaveProperty('refresh_token')

    await clearOfflineUserData()

    expect(await readOfflineUser(SERVER)).toBeNull()
    expect(await readCachedActivitiesPage(scopeForUser(OWNER_ID), listParams())).toBeNull()
  })

  it('drops cached data when the account switches', async () => {
    const scope = scopeForUser(OWNER_ID)
    await activateOfflineScope(SERVER, user)
    await cacheActivitiesPage(scope, listParams(), {
      records: [makeActivitySummary({ id: activityUuid(61), userId: OWNER_ID })],
      total: 1,
    })

    const other: User = { ...user, id: OTHER_ID, username: 'other', name: 'Other User' }
    await activateOfflineScope(SERVER, other)

    expect(await readOfflineUser(SERVER)).toEqual(other)
    expect(await readCachedActivitiesPage(scope, listParams())).toBeNull()
  })

  it('drops cached data when the server URL changes', async () => {
    const scope = scopeForUser(OWNER_ID)
    await activateOfflineScope(SERVER, user)
    await cacheActivitiesPage(scope, listParams(), {
      records: [makeActivitySummary({ id: activityUuid(62), userId: OWNER_ID })],
      total: 1,
    })

    await syncOfflineServer('https://other.example/api/v1')

    expect(await readCachedActivitiesPage(scope, listParams())).toBeNull()
    expect(await readOfflineUser(SERVER)).toBeNull()
    expect(currentServerKey()).toBe(SERVER)
  })
})
