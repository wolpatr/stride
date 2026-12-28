import type {
  ActivitiesPage,
  ActivityDetail,
  ActivityLap,
  ActivityMedia,
  ActivityStreams,
  ActivitySummary,
  ActivityType,
  ActivityWorkoutSet,
  ActivityWorkoutStep,
} from '@/features/activities/types'
import type { OfflineScope } from './offlineCachePolicy'
import type { ActivityListParams } from '@/features/activities/services/activities'

import { HttpError } from '@/services/http'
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
  cacheActivitiesPage,
  cacheActivityDetail,
  cacheActivityLaps,
  cacheActivityStreams,
  cacheActivityTypes,
  readCachedActivitiesPage,
  readCachedActivityDetail,
  readCachedActivityLaps,
  readCachedActivityStreams,
  readCachedActivitySummary,
  readCachedActivityTypes,
  scopeForUser,
} from './activityOfflineCache'

/** Network/read failure that should fall back to the offline cache. */
export function isOfflineReadError(error: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return !(error instanceof DOMException && error.name === 'AbortError')
  }
  if (error instanceof HttpError) {
    return false
  }
  if (error instanceof DOMException && error.name === 'AbortError') {
    return false
  }
  return (
    error instanceof TypeError || (error instanceof DOMException && error.name === 'TimeoutError')
  )
}

function isOfflineSessionActive(): boolean {
  return useAuthStore().isOfflineSession === true
}

function offlineCacheMiss(): Error {
  return new TypeError('Offline session has no cached data')
}

async function loadWithOfflineCache<T>(
  scope: OfflineScope | null,
  fetch: () => Promise<T>,
  readCached: () => Promise<T | null>,
  writeCached?: (value: NonNullable<T>) => Promise<void>,
): Promise<T> {
  if (isOfflineSessionActive()) {
    const cached = scope ? await readCached() : null
    if (cached !== null) {
      return cached
    }
    throw offlineCacheMiss()
  }
  try {
    const value = await fetch()
    if (scope && writeCached && value !== null && value !== undefined) {
      await writeCached(value as NonNullable<T>)
    }
    return value
  } catch (error) {
    if (scope && (isOfflineSessionActive() || isOfflineReadError(error))) {
      const cached = await readCached()
      if (cached !== null) {
        return cached
      }
    }
    throw error
  }
}

interface StreamsLoadOptions {
  /** Whether the request uses the authenticated endpoints. */
  authenticated: boolean
  /** The signed-in viewer's id, or `null` for an anonymous viewer. */
  viewerId: string | null
  /** The activity carrying privacy flags, when known. */
  activity?: ActivitySummary | null
  /** Optional abort signal. */
  signal?: AbortSignal
  /** Optional bounded point count for route-only reads (defaults to the full detail stream). */
  maxPoints?: number
}

interface DetailLoadOptions {
  authenticated: boolean
  viewerId: string | null
  signal?: AbortSignal
}

interface LapsLoadOptions {
  authenticated: boolean
  viewerId: string | null
  activity?: ActivitySummary | null
  signal?: AbortSignal
}

interface ChildLoadOptions {
  authenticated: boolean
  viewerId: string | null
  signal?: AbortSignal
}

/**
 * Loads one page of activities, caching it on success and falling back to the cached page when
 * the network request fails. `keepPreviousData` still keeps the previous rows visible in the view.
 *
 * @param params - List owner, page, size, filters and sort.
 * @param signal - Optional abort signal.
 * @returns The page, from the network or the offline cache.
 */
export async function loadActivitiesPageWithOfflineCache(
  params: ActivityListParams,
  signal?: AbortSignal,
): Promise<ActivitiesPage> {
  const scope = scopeForUser(params.userId)
  return loadWithOfflineCache(
    scope,
    () => fetchUserActivitiesPage(params, signal),
    () => readCachedActivitiesPage(scope, params),
    (page) => cacheActivitiesPage(scope, params, page),
  )
}

/**
 * Loads the user's activity types, caching them and falling back to the cached list offline.
 *
 * @param userId - The signed-in user's id.
 * @param signal - Optional abort signal.
 * @returns The activity types.
 */
export async function loadActivityTypesWithOfflineCache(
  userId: string | null,
  signal?: AbortSignal,
): Promise<ActivityType[]> {
  const scope = userId ? scopeForUser(userId) : null
  return loadWithOfflineCache(
    scope,
    () => fetchUserActivityTypes(signal),
    () => (scope ? readCachedActivityTypes(scope) : Promise.resolve(null)),
    (types) => (scope ? cacheActivityTypes(scope, types) : Promise.resolve()),
  )
}

/**
 * Loads an activity detail, caching it on success. Offline it falls back to the cached detail, or
 * to the cached summary when only the list page was saved (so the detail page still renders
 * read-only metadata).
 *
 * @param id - Activity id.
 * @param options - Auth, viewer and cancellation context.
 * @returns The detail, or `null` when not found/visible.
 */
export async function loadActivityDetailWithOfflineCache(
  id: string,
  options: DetailLoadOptions,
): Promise<ActivityDetail | null> {
  const scope = options.authenticated && options.viewerId ? scopeForUser(options.viewerId) : null
  const readCached = async (): Promise<ActivityDetail | null> => {
    if (!scope) {
      return null
    }
    const cached = await readCachedActivityDetail(scope, id)
    if (cached) {
      return cached
    }
    const summary = await readCachedActivitySummary(scope, id)
    if (summary) {
      return {
        activity: { ...summary, privateNotes: null },
        laps: null,
        sets: null,
        workoutSteps: null,
        legs: null,
        owner: null,
        originalFileFormat: null,
      }
    }
    return null
  }
  return loadWithOfflineCache(
    scope,
    () =>
      fetchActivityDetail(id, {
        authenticated: options.authenticated,
        signal: options.signal,
      }),
    readCached,
    async (detail) => {
      if (scope) {
        await cacheActivityDetail(scope, detail)
      }
    },
  )
}

/**
 * Loads an activity's streams, caching them and falling back to the cached copy offline.
 *
 * @param id - Activity id.
 * @param options - Auth, viewer, optional activity and bounded point count.
 * @returns The streams, or `null` when missing.
 */
export async function loadActivityStreamsWithOfflineCache(
  id: string,
  options: StreamsLoadOptions,
): Promise<ActivityStreams | null> {
  const scope = options.viewerId ? scopeForUser(options.viewerId) : null
  return loadWithOfflineCache(
    scope,
    () =>
      fetchActivityStreams(
        id,
        { authenticated: options.authenticated, signal: options.signal },
        options.maxPoints,
      ),
    () => (scope ? readCachedActivityStreams(scope, id) : Promise.resolve(null)),
    async (streams) => {
      if (scope) {
        await cacheActivityStreams(scope, id, streams, options.activity ?? null)
      }
    },
  )
}

/**
 * Loads an activity's laps, caching them and falling back to the cached copy offline.
 *
 * @param id - Activity id.
 * @param options - Auth, viewer and optional activity.
 * @returns The laps.
 */
export async function loadActivityLapsWithOfflineCache(
  id: string,
  options: LapsLoadOptions,
): Promise<ActivityLap[]> {
  const scope = options.viewerId ? scopeForUser(options.viewerId) : null
  return loadWithOfflineCache(
    scope,
    () =>
      fetchActivityLaps(id, {
        authenticated: options.authenticated,
        signal: options.signal,
      }),
    () => (scope ? readCachedActivityLaps(scope, id) : Promise.resolve(null)),
    async (laps) => {
      if (scope) {
        await cacheActivityLaps(scope, id, laps, options.activity ?? null)
      }
    },
  )
}

/**
 * Loads the legs of a multisport activity, falling back to the cached detail offline.
 *
 * @param id - Activity id.
 * @param options - Auth, viewer and cancellation context.
 * @returns The activity's legs.
 */
export async function loadActivityLegsWithOfflineCache(
  id: string,
  options: ChildLoadOptions,
): Promise<ActivitySummary[]> {
  const scope = options.authenticated && options.viewerId ? scopeForUser(options.viewerId) : null
  return loadWithOfflineCache(
    scope,
    () =>
      fetchActivityLegs(id, {
        authenticated: options.authenticated,
        signal: options.signal,
      }),
    async () => {
      if (!scope) {
        return null
      }
      return (await readCachedActivityDetail(scope, id))?.legs ?? null
    },
  )
}

/**
 * Loads an activity's planned workout steps, falling back to the cached detail offline.
 *
 * @param id - Activity id.
 * @param options - Auth, viewer and cancellation context.
 * @returns The workout steps.
 */
export async function loadActivityWorkoutStepsWithOfflineCache(
  id: string,
  options: ChildLoadOptions,
): Promise<ActivityWorkoutStep[]> {
  const scope = options.authenticated && options.viewerId ? scopeForUser(options.viewerId) : null
  return loadWithOfflineCache(
    scope,
    () =>
      fetchActivityWorkoutSteps(id, {
        authenticated: options.authenticated,
        signal: options.signal,
      }),
    async () => {
      if (!scope) {
        return null
      }
      return (await readCachedActivityDetail(scope, id))?.workoutSteps ?? null
    },
  )
}

/**
 * Loads an activity's performed workout sets, falling back to the cached detail offline.
 *
 * @param id - Activity id.
 * @param options - Auth, viewer and cancellation context.
 * @returns The workout sets.
 */
export async function loadActivitySetsWithOfflineCache(
  id: string,
  options: ChildLoadOptions,
): Promise<ActivityWorkoutSet[]> {
  const scope = options.authenticated && options.viewerId ? scopeForUser(options.viewerId) : null
  return loadWithOfflineCache(
    scope,
    () =>
      fetchActivitySets(id, {
        authenticated: options.authenticated,
        signal: options.signal,
      }),
    async () => {
      if (!scope) {
        return null
      }
      return (await readCachedActivityDetail(scope, id))?.sets ?? null
    },
  )
}

/**
 * Loads an activity's photos, falling back to the cached detail offline.
 *
 * @param id - Activity id.
 * @param options - Auth, viewer and cancellation context.
 * @returns The activity's photos.
 */
export async function loadActivityMediaWithOfflineCache(
  id: string,
  options: ChildLoadOptions,
): Promise<ActivityMedia[]> {
  const scope = options.authenticated && options.viewerId ? scopeForUser(options.viewerId) : null
  return loadWithOfflineCache(
    scope,
    () => fetchActivityMedia(id, options.signal),
    async () => {
      if (!scope) {
        return null
      }
      return (await readCachedActivityDetail(scope, id))?.activity.media ?? null
    },
  )
}
