import type { User } from '@/features/auth/types'
import type {
  ActivitiesPage,
  ActivityDetail,
  ActivityLap,
  ActivityStreams,
  ActivitySummary,
  ActivityType,
} from '@/features/activities/types'
import type { ActivityListParams } from '@/features/activities/services/activities'

import { canViewField } from '@/features/activities/utils/privacy'
import { getApiBaseUrl } from '@/services/runtime'

import {
  estimateCacheBytes,
  planCacheEviction,
  sanitizeActivityDetailForCache,
  sanitizeActivityLapsForCache,
  sanitizeActivityStreamsForCache,
  sanitizeActivitySummaryForCache,
  scopeCacheKey,
  type CacheEntryMeta,
  type OfflineScope,
} from './offlineCachePolicy'

/** Database name of the offline activity cache (one per browser origin). */
const DB_NAME = 'stride-offline'

/** IndexedDB schema version. */
const DB_VERSION = 2

/** Store holding cached activity payloads, keyed by their scoped key. */
const ENTRIES_STORE = 'entries'

/** Store holding lightweight metadata for cached entries, keyed by the entry key. */
const ENTRY_META_STORE = 'entry-meta'

/** Store holding the active server/user metadata. */
const META_STORE = 'meta'

type CacheKind = 'page' | 'summary' | 'detail' | 'streams' | 'laps' | 'types'

interface CacheEntry {
  key: string
  data: unknown
}

interface StoredEntryMeta extends CacheEntryMeta {
  key: string
  scopeKey: string
  server: string
  userId: string
  kind: CacheKind
  activityId: string | null
}

interface CacheEntryWrite {
  entry: CacheEntry
  meta: StoredEntryMeta
}

interface ServerMeta {
  key: 'server'
  server: string
}

interface ActiveUserMeta {
  key: 'active-user'
  server: string
  userId: string
  user: User
  updatedAt: number
}

type MetaEntry = ServerMeta | ActiveUserMeta

interface NewCacheEntry {
  kind: CacheKind
  suffix: string
  activityId: string | null
  data: unknown
}

let databasePromise: Promise<IDBDatabase | null> | null = null
let databaseBlocked = false

/**
 * Resolves the canonical API base URL used to scope the cache to one server.
 *
 * @returns The resolved server URL without a trailing slash.
 */
export function currentServerKey(): string {
  const base = getApiBaseUrl()
  try {
    const origin =
      typeof window !== 'undefined' && window.location ? window.location.origin : 'http://localhost'
    return new URL(base || '/', origin).toString().replace(/\/+$/, '')
  } catch {
    return base.replace(/\/+$/, '')
  }
}

/**
 * Builds the cache scope for a signed-in user on the current server.
 *
 * @param userId - The signed-in user's id.
 * @returns The user's cache scope.
 */
export function scopeForUser(userId: string): OfflineScope {
  return { server: currentServerKey(), userId }
}

/**
 * Builds a stable cache key for an activity list page request.
 *
 * @param params - The list request parameters (owner scope is in the cache scope).
 * @returns A deterministic key for the page.
 */
export function activitiesPageCacheKey(
  params: Pick<ActivityListParams, 'page' | 'numRecords' | 'filters' | 'sortBy' | 'sortOrder'>,
): string {
  return JSON.stringify({
    page: params.page,
    numRecords: params.numRecords,
    types: [...params.filters.types].sort(),
    startDate: params.filters.startDate,
    endDate: params.filters.endDate,
    nameSearch: params.filters.nameSearch?.trim() || null,
    sortBy: params.sortBy,
    sortOrder: params.sortOrder,
  })
}

/** Moves the metadata of version-1 entries into the dedicated metadata store. */
function migrateLegacyEntries(entries: IDBObjectStore, metaStore: IDBObjectStore): void {
  const cursorRequest = entries.openCursor()
  cursorRequest.onsuccess = () => {
    const cursor = cursorRequest.result
    if (!cursor) {
      return
    }
    const value = cursor.value as Partial<StoredEntryMeta>
    if (
      typeof value.key === 'string' &&
      typeof value.scopeKey === 'string' &&
      typeof value.server === 'string' &&
      typeof value.userId === 'string' &&
      typeof value.kind === 'string' &&
      typeof value.updatedAt === 'number' &&
      typeof value.size === 'number'
    ) {
      metaStore.put({
        key: value.key,
        scopeKey: value.scopeKey,
        server: value.server,
        userId: value.userId,
        kind: value.kind,
        activityId: typeof value.activityId === 'string' ? value.activityId : null,
        updatedAt: value.updatedAt,
        size: value.size,
      })
    }
    cursor.continue()
  }
}

/** Opens (and caches) the IndexedDB connection, or resolves `null` when unavailable. */
function openDatabase(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null)
  }
  if (databasePromise) {
    return databaseBlocked ? Promise.resolve(null) : databasePromise
  }
  let request: IDBOpenDBRequest
  try {
    request = indexedDB.open(DB_NAME, DB_VERSION)
  } catch {
    return Promise.resolve(null)
  }
  databasePromise = new Promise<IDBDatabase | null>((resolve) => {
    request.onupgradeneeded = (event) => {
      const database = request.result
      const transaction = request.transaction
      if (!database.objectStoreNames.contains(ENTRIES_STORE)) {
        database.createObjectStore(ENTRIES_STORE, { keyPath: 'key' })
      }
      if (!database.objectStoreNames.contains(ENTRY_META_STORE)) {
        const store = database.createObjectStore(ENTRY_META_STORE, { keyPath: 'key' })
        store.createIndex('scopeKey', 'scopeKey', { unique: false })
        if (transaction && event.oldVersion > 0) {
          migrateLegacyEntries(transaction.objectStore(ENTRIES_STORE), store)
        }
      }
      if (!database.objectStoreNames.contains(META_STORE)) {
        database.createObjectStore(META_STORE, { keyPath: 'key' })
      }
    }
    request.onsuccess = () => {
      const database = request.result
      databaseBlocked = false
      database.onversionchange = () => {
        database.close()
        databasePromise = null
      }
      databasePromise = Promise.resolve(database)
      resolve(database)
    }
    request.onerror = () => {
      databaseBlocked = false
      databasePromise = null
      resolve(null)
    }
    request.onblocked = () => {
      databaseBlocked = true
      resolve(null)
    }
  })
  return databasePromise
}

/** Wraps one IDB request result in a promise. */
function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

/** Waits for a transaction to commit. */
function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () => reject(transaction.error)
  })
}

async function readEntryRaw(key: string): Promise<CacheEntry | null> {
  try {
    const database = await openDatabase()
    if (!database) {
      return null
    }
    const transaction = database.transaction(ENTRIES_STORE, 'readonly')
    const request = transaction.objectStore(ENTRIES_STORE).get(key) as IDBRequest<
      CacheEntry | undefined
    >
    const entry = await requestResult(request)
    return entry ?? null
  } catch {
    return null
  }
}

async function readScopeMetadataRaw(scopeKey: string): Promise<StoredEntryMeta[]> {
  try {
    const database = await openDatabase()
    if (!database) {
      return []
    }
    const transaction = database.transaction(ENTRY_META_STORE, 'readonly')
    const index = transaction.objectStore(ENTRY_META_STORE).index('scopeKey')
    const request = index.getAll(IDBKeyRange.only(scopeKey)) as IDBRequest<StoredEntryMeta[]>
    return await requestResult(request)
  } catch {
    return []
  }
}

async function writeEntriesRaw(writes: CacheEntryWrite[]): Promise<void> {
  if (writes.length === 0) {
    return
  }
  try {
    const database = await openDatabase()
    if (!database) {
      return
    }
    const transaction = database.transaction([ENTRIES_STORE, ENTRY_META_STORE], 'readwrite')
    const entriesStore = transaction.objectStore(ENTRIES_STORE)
    const metaStore = transaction.objectStore(ENTRY_META_STORE)
    for (const { entry, meta } of writes) {
      entriesStore.put(entry)
      metaStore.put(meta)
    }
    await transactionDone(transaction)
  } catch {
    // Offline caching is best-effort; a storage failure never breaks the page.
  }
}

async function deleteEntriesRaw(keys: readonly string[]): Promise<void> {
  if (keys.length === 0) {
    return
  }
  try {
    const database = await openDatabase()
    if (!database) {
      return
    }
    const transaction = database.transaction([ENTRIES_STORE, ENTRY_META_STORE], 'readwrite')
    const entriesStore = transaction.objectStore(ENTRIES_STORE)
    const metaStore = transaction.objectStore(ENTRY_META_STORE)
    for (const key of keys) {
      entriesStore.delete(key)
      metaStore.delete(key)
    }
    await transactionDone(transaction)
  } catch {
    // Best-effort cleanup.
  }
}

async function clearEntriesRaw(): Promise<void> {
  try {
    const database = await openDatabase()
    if (!database) {
      return
    }
    const transaction = database.transaction([ENTRIES_STORE, ENTRY_META_STORE], 'readwrite')
    transaction.objectStore(ENTRIES_STORE).clear()
    transaction.objectStore(ENTRY_META_STORE).clear()
    await transactionDone(transaction)
  } catch {
    // Best-effort cleanup.
  }
}

async function readMetaRaw<T extends MetaEntry>(key: T['key']): Promise<T | null> {
  try {
    const database = await openDatabase()
    if (!database) {
      return null
    }
    const transaction = database.transaction(META_STORE, 'readonly')
    const request = transaction.objectStore(META_STORE).get(key) as IDBRequest<T | undefined>
    const entry = await requestResult(request)
    return entry ?? null
  } catch {
    return null
  }
}

async function writeMetaRaw(entry: MetaEntry): Promise<void> {
  try {
    const database = await openDatabase()
    if (!database) {
      return
    }
    const transaction = database.transaction(META_STORE, 'readwrite')
    transaction.objectStore(META_STORE).put(entry)
    await transactionDone(transaction)
  } catch {
    // Best-effort persistence.
  }
}

async function deleteMetaRaw(key: MetaEntry['key']): Promise<void> {
  try {
    const database = await openDatabase()
    if (!database) {
      return
    }
    const transaction = database.transaction(META_STORE, 'readwrite')
    transaction.objectStore(META_STORE).delete(key)
    await transactionDone(transaction)
  } catch {
    // Best-effort cleanup.
  }
}

/** Builds the scoped key of one cache entry. */
function entryKey(scope: OfflineScope, kind: CacheKind, suffix: string): string {
  return `${scopeCacheKey(scope)}|${kind}|${suffix}`
}

/** Writes a batch of entries for one scope and evicts expired or over-budget entries. */
async function putCacheEntries(scope: OfflineScope, items: NewCacheEntry[]): Promise<void> {
  if (items.length === 0) {
    return
  }
  const now = Date.now()
  const scopeKey = scopeCacheKey(scope)
  const writes: CacheEntryWrite[] = items.map((item) => {
    const key = entryKey(scope, item.kind, item.suffix)
    return {
      entry: { key, data: item.data },
      meta: {
        key,
        scopeKey,
        server: scope.server,
        userId: scope.userId,
        kind: item.kind,
        activityId: item.activityId,
        updatedAt: now,
        size: estimateCacheBytes(item.data),
      },
    }
  })
  await writeEntriesRaw(writes)
  const scopeEntries = await readScopeMetadataRaw(scopeKey)
  const keysToDelete = planCacheEviction(
    scopeEntries.map<CacheEntryMeta>((entry) => ({
      key: entry.key,
      updatedAt: entry.updatedAt,
      size: entry.size,
    })),
    now,
    writes[writes.length - 1]?.meta.key,
  )
  await deleteEntriesRaw(keysToDelete)
}

/**
 * Caches one page of activity summaries, along with each summary for offline detail fallback.
 * Activities the viewer may not see are dropped and hidden fields are masked.
 *
 * @param scope - The server/user scope.
 * @param params - The list request that produced the page.
 * @param page - The page to cache.
 */
export async function cacheActivitiesPage(
  scope: OfflineScope,
  params: Pick<ActivityListParams, 'page' | 'numRecords' | 'filters' | 'sortBy' | 'sortOrder'>,
  page: ActivitiesPage,
): Promise<void> {
  const records: ActivitySummary[] = []
  const items: NewCacheEntry[] = []
  for (const activity of page.records) {
    const sanitized = sanitizeActivitySummaryForCache(activity, scope.userId)
    if (!sanitized) {
      continue
    }
    records.push(sanitized)
    items.push({
      kind: 'summary',
      suffix: sanitized.id,
      activityId: sanitized.id,
      data: sanitized,
    })
  }
  const safePage: ActivitiesPage = { records, total: page.total }
  items.push({
    kind: 'page',
    suffix: activitiesPageCacheKey(params),
    activityId: null,
    data: safePage,
  })
  await putCacheEntries(scope, items)
}

/**
 * Reads a cached activity list page.
 *
 * @param scope - The server/user scope.
 * @param params - The list request.
 * @returns The cached page, or `null` when absent.
 */
export async function readCachedActivitiesPage(
  scope: OfflineScope,
  params: Pick<ActivityListParams, 'page' | 'numRecords' | 'filters' | 'sortBy' | 'sortOrder'>,
): Promise<ActivitiesPage | null> {
  const entry = await readEntryRaw(entryKey(scope, 'page', activitiesPageCacheKey(params)))
  if (!entry) {
    return null
  }
  const data = entry.data as Partial<ActivitiesPage> | null
  if (!data || !Array.isArray(data.records) || typeof data.total !== 'number') {
    return null
  }
  return data as ActivitiesPage
}

/**
 * Caches a viewed activity detail response (activity, laps, sets, workout steps and legs),
 * respecting privacy flags for the viewer.
 *
 * @param scope - The server/user scope.
 * @param detail - The detail response.
 */
export async function cacheActivityDetail(
  scope: OfflineScope,
  detail: ActivityDetail,
): Promise<void> {
  const sanitized = sanitizeActivityDetailForCache(detail, scope.userId)
  if (!sanitized) {
    return
  }
  const items: NewCacheEntry[] = [
    {
      kind: 'detail',
      suffix: sanitized.activity.id,
      activityId: sanitized.activity.id,
      data: sanitized,
    },
    {
      kind: 'summary',
      suffix: sanitized.activity.id,
      activityId: sanitized.activity.id,
      data: sanitized.activity,
    },
  ]
  if (sanitized.laps !== null) {
    items.push({
      kind: 'laps',
      suffix: sanitized.activity.id,
      activityId: sanitized.activity.id,
      data: sanitized.laps,
    })
  }
  for (const leg of sanitized.legs ?? []) {
    items.push({
      kind: 'summary',
      suffix: leg.id,
      activityId: leg.id,
      data: leg,
    })
  }
  await putCacheEntries(scope, items)
}

/**
 * Reads a cached activity detail.
 *
 * @param scope - The server/user scope.
 * @param activityId - The activity id.
 * @returns The cached detail, or `null` when absent.
 */
export async function readCachedActivityDetail(
  scope: OfflineScope,
  activityId: string,
): Promise<ActivityDetail | null> {
  const entry = await readEntryRaw(entryKey(scope, 'detail', activityId))
  if (!entry) {
    return null
  }
  const data = entry.data as Partial<ActivityDetail> | null
  if (!data || typeof data !== 'object' || !data.activity) {
    return null
  }
  return data as ActivityDetail
}

/**
 * Reads a cached summary for one activity, falling back to summaries embedded in cached pages.
 *
 * @param scope - The server/user scope.
 * @param activityId - The activity id.
 * @returns The cached summary, or `null` when absent.
 */
export async function readCachedActivitySummary(
  scope: OfflineScope,
  activityId: string,
): Promise<ActivitySummary | null> {
  const entry = await readEntryRaw(entryKey(scope, 'summary', activityId))
  if (entry) {
    return entry.data as ActivitySummary
  }
  const pages = (await readScopeMetadataRaw(scopeCacheKey(scope))).filter(
    (meta) => meta.kind === 'page',
  )
  for (const meta of pages) {
    const pageEntry = await readEntryRaw(meta.key)
    const page = pageEntry?.data as Partial<ActivitiesPage> | null | undefined
    const match = page?.records?.find((record) => record.id === activityId)
    if (match) {
      return match
    }
  }
  return null
}

function isActivityStreams(value: unknown): value is ActivityStreams {
  return (
    typeof value === 'object' &&
    value !== null &&
    Array.isArray((value as ActivityStreams).offsetsMs)
  )
}

/**
 * Caches an activity's streams, masking hidden channels. A smaller bounded stream
 * fetch never replaces a larger cached stream, though the existing copy is re-sanitized.
 *
 * @param scope - The server/user scope.
 * @param activityId - The activity id.
 * @param streams - The streams to cache.
 * @param activity - The activity carrying privacy flags, when known.
 */
export async function cacheActivityStreams(
  scope: OfflineScope,
  activityId: string,
  streams: ActivityStreams,
  activity: ActivitySummary | null = null,
): Promise<void> {
  const key = entryKey(scope, 'streams', activityId)
  const existingEntry = await readEntryRaw(key)
  const existing = isActivityStreams(existingEntry?.data)
    ? sanitizeActivityStreamsForCache(existingEntry.data, activity, scope.userId)
    : null
  const sanitized = sanitizeActivityStreamsForCache(streams, activity, scope.userId)
  const data =
    existing && existing.offsetsMs.length > sanitized.offsetsMs.length ? existing : sanitized
  await putCacheEntries(scope, [{ kind: 'streams', suffix: activityId, activityId, data }])
}

/**
 * Reads cached streams for one activity.
 *
 * @param scope - The server/user scope.
 * @param activityId - The activity id.
 * @returns The cached streams, or `null` when absent.
 */
export async function readCachedActivityStreams(
  scope: OfflineScope,
  activityId: string,
): Promise<ActivityStreams | null> {
  const entry = await readEntryRaw(entryKey(scope, 'streams', activityId))
  return entry && isActivityStreams(entry.data) ? entry.data : null
}

/**
 * Caches an activity's laps, dropping them entirely when the viewer may not see laps.
 *
 * @param scope - The server/user scope.
 * @param activityId - The activity id.
 * @param laps - The laps to cache.
 * @param activity - The activity carrying privacy flags, when known.
 */
export async function cacheActivityLaps(
  scope: OfflineScope,
  activityId: string,
  laps: readonly ActivityLap[],
  activity: ActivitySummary | null = null,
): Promise<void> {
  if (activity && !canViewField(activity, 'hideLaps', scope.userId)) {
    await deleteEntriesRaw([entryKey(scope, 'laps', activityId)])
    return
  }
  await putCacheEntries(scope, [
    {
      kind: 'laps',
      suffix: activityId,
      activityId,
      data: sanitizeActivityLapsForCache(laps, activity, scope.userId),
    },
  ])
}

/**
 * Reads cached laps for one activity.
 *
 * @param scope - The server/user scope.
 * @param activityId - The activity id.
 * @returns The cached laps, or `null` when absent.
 */
export async function readCachedActivityLaps(
  scope: OfflineScope,
  activityId: string,
): Promise<ActivityLap[] | null> {
  const entry = await readEntryRaw(entryKey(scope, 'laps', activityId))
  if (!entry || !Array.isArray(entry.data)) {
    return null
  }
  return entry.data as ActivityLap[]
}

/**
 * Caches the user's distinct activity types for the offline filter options.
 *
 * @param scope - The server/user scope.
 * @param types - The activity types.
 */
export async function cacheActivityTypes(
  scope: OfflineScope,
  types: readonly ActivityType[],
): Promise<void> {
  await putCacheEntries(scope, [
    { kind: 'types', suffix: 'all', activityId: null, data: [...types] },
  ])
}

/**
 * Reads the cached activity types.
 *
 * @param scope - The server/user scope.
 * @returns The cached activity types, or `null` when absent.
 */
export async function readCachedActivityTypes(scope: OfflineScope): Promise<ActivityType[] | null> {
  const entry = await readEntryRaw(entryKey(scope, 'types', 'all'))
  return entry && Array.isArray(entry.data) ? (entry.data as ActivityType[]) : null
}

/** Copies only the known profile fields of the signed-in user; no credentials or tokens are kept. */
function cloneUserForCache(user: User): User {
  return {
    id: user.id,
    name: user.name,
    username: user.username,
    email: user.email,
    preferredLanguage: user.preferredLanguage,
    accessType: user.accessType,
    active: user.active,
    mfaEnabled: user.mfaEnabled,
    avatarUrl: user.avatarUrl,
    isStravaLinked: user.isStravaLinked,
    isGarminConnectLinked: user.isGarminConnectLinked,
    hasLocalPassword: user.hasLocalPassword,
    units: user.units,
    weightUnits: user.weightUnits,
    currency: user.currency,
    firstDayOfWeek: user.firstDayOfWeek,
  }
}

/**
 * Aligns the cache with the API server URL, wiping all cached user data when the
 * server URL changed so data from one Stride server is never shown on another.
 *
 * @param server - The current server key.
 */
export async function syncOfflineServer(server: string): Promise<void> {
  const stored = await readMetaRaw<ServerMeta>('server')
  if (stored && stored.server !== server) {
    await clearEntriesRaw()
    await deleteMetaRaw('active-user')
  }
  await writeMetaRaw({ key: 'server', server })
}

/**
 * Marks the signed-in user as the active offline reader for the current server.
 * Switching account or server wipes previously cached data.
 *
 * @param server - The current server key.
 * @param user - The signed-in user's profile.
 */
export async function activateOfflineScope(server: string, user: User): Promise<void> {
  await syncOfflineServer(server)
  const active = await readMetaRaw<ActiveUserMeta>('active-user')
  if (active && (active.server !== server || active.userId !== user.id)) {
    await clearEntriesRaw()
  }
  await writeMetaRaw({
    key: 'active-user',
    server,
    userId: user.id,
    user: cloneUserForCache(user),
    updatedAt: Date.now(),
  })
}

/**
 * Reads the cached signed-in user for a server, if one was activated there.
 *
 * @param server - The current server key.
 * @returns The cached user, or `null`.
 */
export async function readOfflineUser(server: string): Promise<User | null> {
  const active = await readMetaRaw<ActiveUserMeta>('active-user')
  if (!active || active.server !== server) {
    return null
  }
  return { ...active.user }
}

/**
 * Clears all cached activity data and the cached user (logout, session expiry or account switch).
 * The server key is kept so a later server URL change is still detected.
 */
export async function clearOfflineUserData(): Promise<void> {
  await clearEntriesRaw()
  await deleteMetaRaw('active-user')
}
