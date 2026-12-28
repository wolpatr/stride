import { computed, onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue'

import type { GeoPoint } from '@/composables/useMapProvider'
import type { ActivityStreams, ActivitySummary } from '@/features/activities/types'

import { isOnlineNow } from '@/composables/useOnline'
import { canViewField } from '@/features/activities/utils/privacy'
import { extractTrackPoints } from '@/features/activities/utils/streams'
import { MINI_MAP_MAX_POINTS, simplifyRoutePoints } from '@/features/activities/utils/miniMap'
import { loadActivityStreamsWithOfflineCache } from '@/features/activities/offline/activityOfflineQueries'
import {
  readCachedActivityStreams,
  scopeForUser,
} from '@/features/activities/offline/activityOfflineCache'
import { sanitizeActivityStreamsForCache } from '@/features/activities/offline/offlineCachePolicy'

/** Maximum simultaneous mini-map stream requests, keeping long lists light on phones. */
export const MINI_MAP_CONCURRENCY = 2

/** Preload margin around the viewport for card mini-maps. */
export const MINI_MAP_ROOT_MARGIN = '200px 0px'

interface QueuedTask<T> {
  run: () => Promise<T>
  resolve: (value: T) => void
  reject: (reason: unknown) => void
  signal?: AbortSignal
}

const queue: QueuedTask<unknown>[] = []
let running = 0
let waitingForVisible = false

/** Resumes the queue once the tab becomes visible again. */
function waitForVisible(): void {
  if (waitingForVisible || typeof document === 'undefined') {
    return
  }
  waitingForVisible = true
  const onVisible = (): void => {
    if (document.hidden) {
      return
    }
    document.removeEventListener('visibilitychange', onVisible)
    waitingForVisible = false
    pumpQueue()
  }
  document.addEventListener('visibilitychange', onVisible)
}

/** Starts queued mini-map work while below the concurrency limit and the tab is visible. */
function pumpQueue(): void {
  if (typeof document !== 'undefined' && document.hidden) {
    waitForVisible()
    return
  }
  while (running < MINI_MAP_CONCURRENCY && queue.length > 0) {
    const task = queue.shift()!
    if (task.signal?.aborted) {
      task.reject(new DOMException('Aborted', 'AbortError'))
      continue
    }
    running += 1
    Promise.resolve()
      .then(task.run)
      .then(task.resolve, task.reject)
      .finally(() => {
        running -= 1
        pumpQueue()
      })
  }
}

/**
 * Queues a bounded route load behind the shared concurrency cap.
 *
 * @param run - The task to run.
 * @param signal - Abort signal; queued tasks abort immediately when already aborted.
 * @returns The task's result.
 */
export function enqueueMiniMapTask<T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'))
  }
  return new Promise<T>((resolve, reject) => {
    queue.push({
      run,
      resolve: resolve as (value: unknown) => void,
      reject,
      signal,
    })
    pumpQueue()
  })
}

function pointsFromStreams(
  streams: ActivityStreams,
  activity: ActivitySummary,
  viewerId: string | null,
): GeoPoint[] {
  const safe = sanitizeActivityStreamsForCache(streams, activity, viewerId ?? '')
  return simplifyRoutePoints(extractTrackPoints(safe))
}

/**
 * Loads a compact route for one activity: the cached stream when present, otherwise
 * a bounded stream fetch (`maxPoints` 120) that is cached for offline use. Hidden
 * maps yield no points; an offline load without a cached stream yields `null`.
 *
 * @param activity - The activity summary (for privacy flags and type).
 * @param viewerId - The viewer's user id, or `null`.
 * @param signal - Optional abort signal.
 * @param offline - Whether network requests must not be attempted.
 * @returns The route points, simplified to the mini-map point cap, or `null` when skipped offline.
 */
export async function loadActivityRoutePoints(
  activity: ActivitySummary,
  viewerId: string | null,
  signal?: AbortSignal,
  offline: boolean = !isOnlineNow(),
): Promise<GeoPoint[] | null> {
  if (!canViewField(activity, 'hideMap', viewerId)) {
    return []
  }
  const scope = viewerId ? scopeForUser(viewerId) : null
  if (scope) {
    const cached = await readCachedActivityStreams(scope, activity.id)
    if (cached) {
      return pointsFromStreams(cached, activity, viewerId)
    }
  }
  if (offline || !isOnlineNow()) {
    return null
  }
  const streams = await loadActivityStreamsWithOfflineCache(activity.id, {
    authenticated: viewerId !== null,
    viewerId,
    activity,
    signal,
    maxPoints: MINI_MAP_MAX_POINTS,
  })
  if (!streams) {
    return []
  }
  return pointsFromStreams(streams, activity, viewerId)
}

/**
 * Requests a mini-map route through the shared concurrency queue.
 *
 * @param activity - The activity to load.
 * @param viewerId - The viewer's user id, or `null`.
 * @param signal - Optional abort signal.
 * @param offline - Whether network requests must not be attempted.
 * @returns The route points, or `null` when skipped offline.
 */
export function requestActivityRoutePoints(
  activity: ActivitySummary,
  viewerId: string | null,
  signal?: AbortSignal,
  offline: boolean = !isOnlineNow(),
): Promise<GeoPoint[] | null> {
  return enqueueMiniMapTask(
    () => loadActivityRoutePoints(activity, viewerId, signal, offline),
    signal,
  )
}

/**
 * Lazy mini-map route state for one activity card. Nothing is requested until the
 * card is visible (`enabled`), and leaving the viewport aborts the pending load.
 * Returning online retries a route that could not be loaded offline or failed.
 *
 * @param activity - Reactive activity summary.
 * @param viewerId - Reactive viewer id, or `null`.
 * @param enabled - Reactive gate combining visibility and "needs a client route".
 * @param offline - Reactive offline gate including offline sessions.
 * @returns Route points plus loading/attempted state.
 */
export function useActivityMiniMapRoute(
  activity: () => ActivitySummary,
  viewerId: () => string | null,
  enabled: Ref<boolean>,
  offline: Ref<boolean>,
) {
  const points = shallowRef<GeoPoint[]>([])
  const isLoading = ref(false)
  const hasAttempted = ref(false)
  let controller: AbortController | null = null
  let requestId = 0

  function abort(): void {
    requestId += 1
    controller?.abort()
    controller = null
    isLoading.value = false
  }

  async function load(): Promise<void> {
    if (points.value.length > 0) {
      return
    }
    const target = activity()
    if (!canViewField(target, 'hideMap', viewerId())) {
      points.value = []
      hasAttempted.value = true
      return
    }
    abort()
    const currentId = requestId
    controller = new AbortController()
    isLoading.value = true
    try {
      const next = await requestActivityRoutePoints(
        target,
        viewerId(),
        controller.signal,
        offline.value,
      )
      if (currentId !== requestId) {
        return
      }
      if (next === null) {
        points.value = []
        hasAttempted.value = false
      } else {
        points.value = next
        hasAttempted.value = true
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        return
      }
      if (currentId === requestId) {
        points.value = []
        hasAttempted.value = false
      }
    } finally {
      if (currentId === requestId) {
        isLoading.value = false
      }
    }
  }

  watch(
    enabled,
    (active) => {
      if (active) {
        void load()
      } else {
        abort()
      }
    },
    { immediate: true },
  )

  watch(
    () => [activity().id, viewerId()] as const,
    (next, previous) => {
      if (previous && next[0] === previous[0] && next[1] === previous[1]) {
        return
      }
      abort()
      points.value = []
      hasAttempted.value = false
      if (enabled.value) {
        void load()
      }
    },
  )

  watch(offline, (isOffline, wasOffline) => {
    if (isOffline || !wasOffline || points.value.length > 0) {
      return
    }
    abort()
    hasAttempted.value = false
    if (enabled.value) {
      void load()
    }
  })

  onScopeDispose(abort)

  return {
    points: computed(() => points.value),
    isLoading: computed(() => isLoading.value),
    hasAttempted: computed(() => hasAttempted.value),
  }
}
