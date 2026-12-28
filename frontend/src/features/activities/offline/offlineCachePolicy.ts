import type {
  Activity,
  ActivityDetail,
  ActivityLap,
  ActivityStreams,
  ActivitySummary,
} from '@/features/activities/types'

import { canViewField, isActivityOwner } from '@/features/activities/utils/privacy'

/** A cache namespace: one server URL and one signed-in user. */
export interface OfflineScope {
  /** The resolved API base URL of the Stride server. */
  server: string
  /** The signed-in user's id. */
  userId: string
}

/** Metadata kept alongside every cached activity record. */
export interface CacheEntryMeta {
  /** Unique entry key within the database. */
  key: string
  /** Epoch milliseconds when the entry was last written. */
  updatedAt: number
  /** Approximate serialized size of the entry, in bytes. */
  size: number
}

/** Oldest cache entries are evicted after two weeks. */
export const OFFLINE_CACHE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000

/** The most entries one scope (or the browser, once an account switches) keeps. */
export const OFFLINE_CACHE_MAX_ENTRIES = 60

/** The approximate size cap for the cached activity data. */
export const OFFLINE_CACHE_MAX_BYTES = 4 * 1024 * 1024

/**
 * Builds the stable key of a cache scope.
 *
 * @param scope - The server/user scope.
 * @returns The scope key.
 */
export function scopeCacheKey(scope: OfflineScope): string {
  return `${scope.server}\u0000${scope.userId}`
}

/**
 * Estimates the storage an entry will take once JSON-serialized.
 *
 * @param value - The cached value.
 * @returns Approximate UTF-16 byte count.
 */
export function estimateCacheBytes(value: unknown): number {
  try {
    return JSON.stringify(value).length * 2
  } catch {
    return 0
  }
}

/**
 * Copies an activity summary and masks every field a non-owner viewer may not see.
 * Returns `null` when the viewer cannot see the activity at all, so it is never cached.
 *
 * @param activity - The activity summary to sanitize.
 * @param viewerId - The signed-in viewer's user id.
 * @returns A privacy-filtered copy, or `null` when it must not be cached.
 */
export function sanitizeActivitySummaryForCache(
  activity: ActivitySummary,
  viewerId: string,
): ActivitySummary | null {
  const owner = isActivityOwner(activity, viewerId)
  if (!owner && (activity.visibility === 'private' || activity.isHidden)) {
    return null
  }
  const copy: ActivitySummary = {
    ...activity,
    media: activity.media.map((item) => ({ ...item })),
    social: activity.social
      ? {
          ...activity.social,
          recentLikers: activity.social.recentLikers.map((user) => ({ ...user })),
        }
      : null,
    privacy: { ...activity.privacy },
  }
  if (owner) {
    return copy
  }
  if (activity.privacy.hideStartTime) {
    copy.startTime = null
  }
  if (activity.privacy.hideLocation) {
    copy.city = null
    copy.town = null
    copy.country = null
    copy.timezone = null
  }
  if (activity.privacy.hideMap) {
    copy.mapThumbnailUrl = null
  }
  if (activity.privacy.hideHr) {
    copy.averageHr = null
    copy.maxHr = null
  }
  if (
    activity.privacy.hideCalories ||
    (activity.caloriesMethod === 'heart_rate' && activity.privacy.hideHr) ||
    (activity.caloriesMethod === 'power' && activity.privacy.hidePower)
  ) {
    copy.calories = null
    copy.caloriesMethod = null
  }
  if (activity.privacy.hidePower) {
    copy.averagePower = null
    copy.maxPower = null
    copy.normalizedPower = null
  }
  if (activity.privacy.hideCadence) {
    copy.averageCadence = null
    copy.maxCadence = null
    copy.totalCycles = null
  }
  if (activity.privacy.hideSpeed || activity.privacy.hidePace) {
    copy.averageSpeed = null
    copy.maxSpeed = null
    copy.pace = null
  }
  if (activity.privacy.hideElevation) {
    copy.elevationGain = null
    copy.elevationLoss = null
  }
  if (activity.privacy.hideGear) {
    copy.gearId = null
  }
  copy.stravaActivityId = null
  copy.garminActivityId = null
  return copy
}

/**
 * Copies a full activity and removes private notes for non-owners.
 *
 * @param activity - The full activity.
 * @param viewerId - The signed-in viewer's user id.
 * @returns The sanitized activity, or `null` when it must not be cached.
 */
export function sanitizeActivityForCache(activity: Activity, viewerId: string): Activity | null {
  const summary = sanitizeActivitySummaryForCache(activity, viewerId)
  if (!summary) {
    return null
  }
  return {
    ...summary,
    privateNotes: isActivityOwner(activity, viewerId) ? activity.privateNotes : null,
  }
}

/**
 * Sanitizes an activity detail response before it is written to the cache: masks
 * hidden fields on the activity and its legs, drops hidden laps and workout data.
 *
 * @param detail - The activity detail response.
 * @param viewerId - The signed-in viewer's user id.
 * @returns The sanitized detail, or `null` when the activity cannot be cached.
 */
export function sanitizeActivityDetailForCache(
  detail: ActivityDetail,
  viewerId: string,
): ActivityDetail | null {
  const activity = sanitizeActivityForCache(detail.activity, viewerId)
  if (!activity) {
    return null
  }
  const showLaps = canViewField(activity, 'hideLaps', viewerId)
  const showWorkout = canViewField(activity, 'hideWorkoutSetsSteps', viewerId)
  const laps = detail.laps === null ? null : showLaps ? detail.laps.map((lap) => ({ ...lap })) : []
  const sets =
    detail.sets === null ? null : showWorkout ? detail.sets.map((set) => ({ ...set })) : []
  const workoutSteps =
    detail.workoutSteps === null
      ? null
      : showWorkout
        ? detail.workoutSteps.map((step) => ({ ...step }))
        : []
  const legs =
    detail.legs === null
      ? null
      : detail.legs
          .map((leg) => sanitizeActivitySummaryForCache(leg, viewerId))
          .filter((leg): leg is ActivitySummary => leg !== null)
  return {
    activity,
    laps,
    sets,
    workoutSteps,
    legs,
    owner: detail.owner ? { ...detail.owner } : null,
    originalFileFormat: isActivityOwner(activity, viewerId) ? detail.originalFileFormat : null,
  }
}

/**
 * Masks stream channels hidden from the viewer before caching. The server already
 * withholds them; this defensive pass keeps the client cache privacy-safe even if
 * the data arrived from somewhere else.
 *
 * @param streams - The streams to sanitize.
 * @param activity - The activity carrying the privacy flags, when known.
 * @param viewerId - The signed-in viewer's user id.
 * @returns A sanitized copy of the streams.
 */
export function sanitizeActivityStreamsForCache(
  streams: ActivityStreams,
  activity: ActivitySummary | null,
  viewerId: string,
): ActivityStreams {
  const copy: ActivityStreams = {
    ...streams,
    offsetsMs: streams.offsetsMs,
    latitude: streams.latitude,
    longitude: streams.longitude,
    elevation: streams.elevation,
    heartRate: streams.heartRate,
    power: streams.power,
    cadence: streams.cadence,
    speed: streams.speed,
    pace: streams.pace,
    temperature: streams.temperature,
    distance: streams.distance,
    hrZones: streams.hrZones ? streams.hrZones.map((zone) => ({ ...zone })) : null,
  }
  if (!activity || isActivityOwner(activity, viewerId)) {
    return copy
  }
  if (activity.privacy.hideMap) {
    copy.latitude = null
    copy.longitude = null
  }
  if (activity.privacy.hideElevation) {
    copy.elevation = null
  }
  if (activity.privacy.hideHr) {
    copy.heartRate = null
    copy.hrZones = null
  }
  if (activity.privacy.hidePower) {
    copy.power = null
  }
  if (activity.privacy.hideCadence) {
    copy.cadence = null
  }
  if (activity.privacy.hideSpeed || activity.privacy.hidePace) {
    copy.speed = null
    copy.pace = null
    copy.distance = null
  }
  return copy
}

/**
 * Sanitizes laps before caching: hidden laps are never stored.
 *
 * @param laps - The laps to sanitize.
 * @param activity - The activity carrying the privacy flags, when known.
 * @param viewerId - The signed-in viewer's user id.
 * @returns The sanitized laps.
 */
export function sanitizeActivityLapsForCache(
  laps: readonly ActivityLap[],
  activity: ActivitySummary | null,
  viewerId: string,
): ActivityLap[] {
  if (activity && !canViewField(activity, 'hideLaps', viewerId)) {
    return []
  }
  return laps.map((lap) => ({ ...lap }))
}

/**
 * Chooses which cache entries to evict: expired entries first, then the least
 * recently written until both the entry count and byte budgets fit. The newest
 * entry is always kept so a single oversized write does not evict itself.
 *
 * @param entries - Entries in the scope to prune.
 * @param now - Current epoch milliseconds.
 * @param protectedKey - Optional key (the entry just written) that is never evicted.
 * @returns Keys of the entries to delete.
 */
export function planCacheEviction(
  entries: readonly CacheEntryMeta[],
  now: number,
  protectedKey?: string,
): string[] {
  const expired = entries
    .filter(
      (entry) => entry.key !== protectedKey && entry.updatedAt < now - OFFLINE_CACHE_MAX_AGE_MS,
    )
    .map((entry) => entry.key)
  const expiredSet = new Set(expired)
  const remaining = entries
    .filter((entry) => !expiredSet.has(entry.key))
    .sort((left, right) => left.updatedAt - right.updatedAt)
  let totalBytes = remaining.reduce((sum, entry) => sum + entry.size, 0)
  let count = remaining.length
  const candidates = remaining.filter((entry) => entry.key !== protectedKey)
  const evicted = new Set(expired)
  while (
    (count > OFFLINE_CACHE_MAX_ENTRIES || totalBytes > OFFLINE_CACHE_MAX_BYTES) &&
    candidates.length > 0
  ) {
    const candidate = candidates.shift()!
    totalBytes -= candidate.size
    count -= 1
    evicted.add(candidate.key)
  }
  return [...evicted]
}
