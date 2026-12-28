<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { LocateFixed, Pause, Play } from '@lucide/vue'

import type { GeoPoint, MapActivityRoute } from '@/composables/useMapProvider'
import type { Activity } from '@/features/activities/types'
import type { Units } from '@/features/activities/utils/format'
import type {
  ReplayMapDriver,
  ReplayPlayhead,
  ReplaySeekSource,
  ReplaySpeed,
} from '@/features/activities/utils/replay'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Switch } from '@/components/ui/switch'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { formatHmsDuration } from '@/features/activities/utils/format'
import {
  advanceReplay,
  buildReplayHudRows,
  createReplayState,
  currentSplitIndex,
  jumpReplayToSplit,
  locateReplaySample,
  pauseReplay,
  playReplay,
  prepareReplayGeometry,
  REPLAY_SPEEDS,
  replayDurationMs,
  sameReplayRouteContent,
  seekReplay,
  setReplaySpeed,
  type ReplayState,
} from '@/features/activities/utils/replay'

const props = defineProps<{
  /** The activity being replayed (type and privacy-filtered route data). */
  activity: Activity
  /** Privacy-filtered route model with samples and splits. */
  route: MapActivityRoute
  /** The viewer's unit system. */
  units: Units
  /** Imperative map driver, so the marker moves without reactive re-renders. */
  driver?: ReplayMapDriver
}>()

const emit = defineEmits<{
  /** Throttled playhead update for reactive HUD/chart/selection sync. */
  playhead: [update: ReplayPlayhead]
}>()

/** How often the reactive playhead/HUD sync runs while playing, in milliseconds. */
const PLAYHEAD_SYNC_MS = 100
/** Minimum interval between route geometry rebuilds while playing, in milliseconds. */
const GEOMETRY_BUCKET_MS = 80
/** How far one keyboard left/right arrow scrubs, in milliseconds. */
const KEYBOARD_SCRUB_MS = 5000

const { t } = useI18n()
const { unitLabel } = useUnitFormat()

const prefersReduced =
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches
const reduceMotion = ref(prefersReduced)
const follow = ref(true)
const playing = ref(false)
const speed = ref<ReplaySpeed>(1)
const displayElapsedMs = ref(0)
const durationMs = ref(replayDurationMs(props.route.samples))

let state: ReplayState = createReplayState(durationMs.value)
let geometryFor = prepareReplayGeometry(props.route)
let rafId: number | null = null
let lastTimestamp: number | null = null
let lastSyncTimestamp = 0
let lastPositionSample = -1
let lastGeometrySample = -1
let lastGeometryTimestamp = Number.NEGATIVE_INFINITY
let lastPoint: GeoPoint | null = null
let engaged = false

const located = computed(() =>
  locateReplaySample(props.route.samples, displayElapsedMs.value, props.route.breaks),
)
const hudRows = computed(() =>
  located.value ? buildReplayHudRows(located.value, props.activity, props.units, unitLabel) : [],
)
const ariaValueText = computed(() => formatHmsDuration(displayElapsedMs.value / 1000))
const activeSplitIndex = computed(() => currentSplitIndex(props.route, displayElapsedMs.value))
const activeSplitNumber = computed(() => {
  const index = activeSplitIndex.value
  return index === null ? null : (props.route.splits[index]?.index ?? null)
})

/** Current wall-clock timestamp, for throttling reactive updates. */
function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

/** Pushes the current replay position and travelled/remaining route to the map driver. */
function renderMap(elapsedMs: number, force = false): void {
  if (!engaged) {
    return
  }
  const sample = locateReplaySample(props.route.samples, elapsedMs, props.route.breaks)
  if (!sample) {
    return
  }
  const reduced = reduceMotion.value
  const baseSample = props.route.samples[sample.index]
  const position =
    reduced && baseSample ? { lat: baseSample.lat, lng: baseSample.lng } : sample.point
  lastPoint = position
  const sampleChanged = sample.index !== lastPositionSample
  if (force || !reduced || sampleChanged) {
    props.driver?.setPosition(position, { follow: follow.value, animate: false })
  }
  const now = nowMs()
  const geometryDue =
    force ||
    (reduced
      ? sample.index !== lastGeometrySample
      : now - lastGeometryTimestamp >= GEOMETRY_BUCKET_MS)
  if (geometryDue) {
    props.driver?.setRoute(geometryFor(elapsedMs, position))
    lastGeometrySample = sample.index
    lastGeometryTimestamp = now
  }
  lastPositionSample = sample.index
}

/** Resets playback state to the start while keeping the requested speed. */
function resetPlayback(): void {
  stopLoop()
  durationMs.value = replayDurationMs(props.route.samples)
  state = setReplaySpeed(createReplayState(durationMs.value), speed.value)
  playing.value = false
  displayElapsedMs.value = 0
  lastPositionSample = -1
  lastGeometrySample = -1
  lastGeometryTimestamp = Number.NEGATIVE_INFINITY
  lastPoint = null
  geometryFor = prepareReplayGeometry(props.route)
}

/** Clears the replay overlay and returns the map to its idle fitted view. */
function disengage(): void {
  if (!engaged) {
    return
  }
  engaged = false
  lastPositionSample = -1
  lastGeometrySample = -1
  lastGeometryTimestamp = Number.NEGATIVE_INFINITY
  lastPoint = null
  props.driver?.setRoute(null)
  props.driver?.setPosition(null)
  props.driver?.recenter()
}

/** Updates the reactive display/HUD and emits a playhead update. */
function syncPlayhead(elapsedMs: number, source: ReplaySeekSource, force = false): void {
  const now = nowMs()
  if (!force && source === 'user' && now - lastSyncTimestamp < PLAYHEAD_SYNC_MS) {
    return
  }
  lastSyncTimestamp = now
  displayElapsedMs.value = elapsedMs
  const sample = locateReplaySample(props.route.samples, elapsedMs, props.route.breaks)
  if (!sample) {
    return
  }
  emit('playhead', {
    elapsedMs,
    sampleIndex: sample.index,
    splitIndex: currentSplitIndex(props.route, elapsedMs),
    source,
  })
}

/** One animation frame of playback: advance the state and drive the map directly. */
function tick(timestamp: number): void {
  rafId = null
  if (!state.playing) {
    return
  }
  const delta = lastTimestamp === null ? 0 : timestamp - lastTimestamp
  lastTimestamp = timestamp
  state = advanceReplay(state, delta)
  renderMap(state.elapsedMs, !state.playing)
  if (state.playing) {
    syncPlayhead(state.elapsedMs, 'user')
    rafId = requestAnimationFrame(tick)
  } else {
    playing.value = false
    lastTimestamp = null
    syncPlayhead(state.elapsedMs, 'user', true)
  }
}

/** Starts the requestAnimationFrame loop if it is not already running. */
function startLoop(): void {
  if (rafId !== null) {
    return
  }
  lastTimestamp = null
  rafId = requestAnimationFrame(tick)
}

/** Stops the requestAnimationFrame loop. */
function stopLoop(): void {
  if (rafId !== null) {
    cancelAnimationFrame(rafId)
    rafId = null
  }
  lastTimestamp = null
}

/** Toggles playback, restarting from the start when the playhead is at the end. */
function togglePlay(): void {
  state = state.playing ? pauseReplay(state) : playReplay(state)
  playing.value = state.playing
  if (state.playing) {
    const wasEngaged = engaged
    engaged = true
    if (!wasEngaged || (state.elapsedMs === 0 && displayElapsedMs.value > 0)) {
      renderMap(state.elapsedMs, true)
      syncPlayhead(state.elapsedMs, 'user', true)
    }
    startLoop()
  } else {
    stopLoop()
    if (engaged) {
      renderMap(state.elapsedMs, true)
      syncPlayhead(state.elapsedMs, 'user', true)
    }
  }
}

/** Pauses playback (used when the tab becomes hidden). */
function pause(): void {
  if (!state.playing) {
    return
  }
  state = pauseReplay(state)
  playing.value = false
  stopLoop()
  renderMap(state.elapsedMs, true)
  syncPlayhead(state.elapsedMs, 'user', true)
}

/** Seeks the playhead to a time, from controls/playback or an external chart/map seek. */
function seekToElapsed(elapsedMs: number, source: ReplaySeekSource = 'user'): void {
  engaged = true
  state = seekReplay(state, elapsedMs)
  if (state.playing) {
    lastTimestamp = null
    startLoop()
  }
  renderMap(state.elapsedMs, true)
  syncPlayhead(state.elapsedMs, source, true)
}

/** Changes the playback speed multiplier. */
function changeSpeed(next: ReplaySpeed): void {
  state = setReplaySpeed(state, next)
  speed.value = next
}

/** Jumps the playhead to a split's elapsed time. */
function jumpToSplit(splitIndex: number): void {
  const split = props.route.splits[splitIndex]
  if (!split) {
    return
  }
  const next = jumpReplayToSplit(state, split)
  seekToElapsed(next.elapsedMs, 'user')
}

/** Handles the jump-to-split select change. */
function onSplitSelect(event: Event): void {
  const value = Number((event.target as HTMLSelectElement).value)
  const index = props.route.splits.findIndex((split) => split.index === value)
  if (index >= 0) {
    jumpToSplit(index)
  }
}

/** Handles scrubber input events. */
function onScrubberInput(event: Event): void {
  seekToElapsed(Number((event.target as HTMLInputElement).value), 'user')
}

/** Recentres the camera on the current playhead position. */
function recenter(): void {
  if (!engaged || !lastPoint) {
    return
  }
  props.driver?.setPosition(lastPoint, { follow: true, animate: !reduceMotion.value })
}

/** Handles keyboard shortcuts on the replay controls: space toggles, arrows scrub. */
function onKeydown(event: KeyboardEvent): void {
  const target = event.target as HTMLElement | null
  const tag = target?.tagName
  if (event.key === ' ' || event.code === 'Space') {
    if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
      return
    }
    event.preventDefault()
    togglePlay()
    return
  }
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
      return
    }
    event.preventDefault()
    const delta = event.key === 'ArrowRight' ? KEYBOARD_SCRUB_MS : -KEYBOARD_SCRUB_MS
    seekToElapsed(state.elapsedMs + delta, 'user')
  }
}

/** Pauses playback when the document is hidden. */
function onVisibilityChange(): void {
  if (document.hidden) {
    pause()
  }
}

watch(
  () => props.activity.id,
  () => {
    disengage()
    resetPlayback()
  },
)
watch(
  () => props.route,
  (route, previousRoute) => {
    if (sameReplayRouteContent(previousRoute, route)) {
      return
    }
    resetPlayback()
    if (engaged) {
      renderMap(0, true)
    }
  },
)
watch(reduceMotion, () => {
  renderMap(state.elapsedMs, true)
})

onMounted(() => {
  document.addEventListener('visibilitychange', onVisibilityChange)
})

onBeforeUnmount(() => {
  stopLoop()
  document.removeEventListener('visibilitychange', onVisibilityChange)
  disengage()
})

defineExpose({
  /** Seeks the playhead from outside the replay controls (e.g. chart or split click). */
  seekToElapsed,
})
</script>

<template>
  <Card class="flex min-w-0 flex-col gap-3" data-testid="activity-replay">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h2 class="text-card-heading">{{ t('activities.replay.title') }}</h2>
      <div class="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          class="min-h-11 sm:min-h-8"
          :aria-label="playing ? t('activities.replay.pause') : t('activities.replay.play')"
          @click="togglePlay"
        >
          <Pause v-if="playing" class="size-4" aria-hidden="true" />
          <Play v-else class="size-4" aria-hidden="true" />
          {{ playing ? t('activities.replay.pause') : t('activities.replay.play') }}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          class="min-h-11 sm:min-h-8"
          :aria-label="t('activities.replay.recenter')"
          @click="recenter"
        >
          <LocateFixed class="size-4" aria-hidden="true" />
          {{ t('activities.replay.recenter') }}
        </Button>
      </div>
    </div>

    <div
      class="flex flex-col gap-3 rounded-input focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      role="group"
      tabindex="0"
      :aria-label="t('activities.replay.controls')"
      @keydown="onKeydown"
    >
      <label class="flex flex-col gap-1">
        <span class="sr-only">{{ t('activities.replay.scrubber') }}</span>
        <input
          type="range"
          class="w-full accent-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          min="0"
          :max="durationMs"
          step="1000"
          :value="displayElapsedMs"
          :aria-label="t('activities.replay.scrubber')"
          :aria-valuetext="ariaValueText"
          @input="onScrubberInput"
        />
      </label>

      <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div class="flex items-center gap-2">
          <span id="replay-speed-label" class="text-caption">
            {{ t('activities.replay.speed') }}
          </span>
          <div
            class="flex items-center gap-1 rounded-full bg-muted p-1"
            role="group"
            aria-labelledby="replay-speed-label"
          >
            <button
              v-for="option in REPLAY_SPEEDS"
              :key="option"
              type="button"
              class="min-h-11 min-w-11 rounded-full px-3 text-meta transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              :class="
                speed === option
                  ? 'bg-brand text-primary-foreground'
                  : 'text-muted-foreground hover:bg-card'
              "
              :aria-pressed="speed === option"
              :aria-label="t('activities.replay.speedOption', { speed: option })"
              @click="changeSpeed(option)"
            >
              {{ option }}x
            </button>
          </div>
        </div>

        <label v-if="route.splits.length > 0" class="flex items-center gap-2 text-hint">
          <span>{{ t('activities.replay.jumpToSplit') }}</span>
          <select
            class="min-h-11 rounded-input border border-border bg-card px-2 py-1 text-body focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            :value="activeSplitNumber ?? ''"
            :aria-label="t('activities.replay.jumpToSplit')"
            @change="onSplitSelect"
          >
            <option v-for="split in route.splits" :key="split.index" :value="split.index">
              {{ t('activities.replay.splitOption', { index: split.index }) }}
            </option>
          </select>
        </label>
      </div>

      <div class="flex flex-wrap items-center gap-x-5 gap-y-1">
        <Switch :aria-label="t('activities.replay.follow')" v-model="follow">
          {{ t('activities.replay.follow') }}
        </Switch>
        <Switch :aria-label="t('activities.replay.reducedMotion')" v-model="reduceMotion">
          {{ t('activities.replay.reducedMotion') }}
        </Switch>
      </div>
    </div>

    <dl
      class="grid grid-cols-2 gap-2 sm:grid-cols-5"
      role="group"
      :aria-label="t('activities.replay.hud')"
    >
      <div
        v-for="row in hudRows"
        :key="row.labelKey"
        class="rounded-input border border-border bg-muted/40 px-3 py-2"
      >
        <dt class="text-caption">{{ t(row.labelKey) }}</dt>
        <dd class="text-item-title tabular-nums">{{ row.value }}</dd>
      </div>
    </dl>
  </Card>
</template>
