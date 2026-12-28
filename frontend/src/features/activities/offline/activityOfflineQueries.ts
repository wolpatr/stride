import type {
  ActivitiesPage,
  ActivityDetail,
  ActivityLap,
  ActivityStreams,
  ActivitySummary,
  ActivityType,
} from '@/features/activities/types'
import type { ActivityListParams } from '@/features/activities/services/activities'

import { HttpError } from '@/services/http'
import {
  fetchActivityDetail,
  fetchActivityLaps,
  fetchActivityStreams,
  fetchUserActivitiesPage,
  fetchUserActivityTypes,
} from '@/features/activities/services/activities'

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
  try {
    const page = await fetchUserActivitiesPage(params, signal)
    await cacheActivitiesPage(scope, params, page)
    return page
  } catch (error) {
    if (isOfflineReadError(error)) {
      const cached = await readCachedActivitiesPage(scope, params)
      if (cached) {
        return cached
      }
    }
    throw error
  }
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
  try {
    const types = await fetchUserActivityTypes(signal)
    if (scope) {
      await cacheActivityTypes(scope, types)
    }
    return types
  } catch (error) {
    if (scope && isOfflineReadError(error)) {
      const cached = await readCachedActivityTypes(scope)
      if (cached) {
        return cached
      }
    }
    throw error
  }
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
  try {
    const detail = await fetchActivityDetail(id, {
      authenticated: options.authenticated,
      signal: options.signal,
    })
    if (scope && detail) {
      await cacheActivityDetail(scope, detail)
    }
    return detail
  } catch (error) {
    if (scope && isOfflineReadError(error)) {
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
    }
    throw error
  }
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
  try {
    const streams = await fetchActivityStreams(
      id,
      { authenticated: options.authenticated, signal: options.signal },
      options.maxPoints,
    )
    if (scope && streams) {
      await cacheActivityStreams(scope, id, streams, options.activity ?? null)
    }
    return streams
  } catch (error) {
    if (scope && isOfflineReadError(error)) {
      const cached = await readCachedActivityStreams(scope, id)
      if (cached) {
        return cached
      }
    }
    throw error
  }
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
  try {
    const laps = await fetchActivityLaps(id, {
      authenticated: options.authenticated,
      signal: options.signal,
    })
    if (scope) {
      await cacheActivityLaps(scope, id, laps, options.activity ?? null)
    }
    return laps
  } catch (error) {
    if (scope && isOfflineReadError(error)) {
      const cached = await readCachedActivityLaps(scope, id)
      if (cached) {
        return cached
      }
    }
    throw error
  }
}
