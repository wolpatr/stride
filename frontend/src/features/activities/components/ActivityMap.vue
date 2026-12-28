<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { LocateFixed, Maximize2, Minimize2 } from '@lucide/vue'

import type {
  GeoPoint,
  MapActivityRoute,
  MapInstance,
  MapRenderOptions,
  MapReplayPositionOptions,
  MapReplayRoute,
  MapSplit,
} from '@/composables/useMapProvider'
import type { Activity } from '@/features/activities/types'
import type { RouteTooltipRow } from '@/features/activities/utils/routeMap'
import type { Units } from '@/features/activities/utils/format'

import { Button } from '@/components/ui/button'
import { useUnitFormat } from '@/composables/useUnitFormat'
import RouteSketch from '@/features/activities/components/RouteSketch.vue'
import { buildSampleTooltipRows, buildSplitTooltipRows } from '@/features/activities/utils/routeMap'
import { loadActivityMapProvider, useRenderProvidersReady } from '@/providers'

const props = withDefaults(
  defineProps<{
    /** Ordered GPS coordinates forming the route polyline. */
    points: GeoPoint[]
    /** Whether the map responds to pan/zoom. */
    interactive?: boolean
    /** Rich route model (samples, splits and gradients) for the activity detail map. */
    route?: MapActivityRoute | null
    /** The activity, used to format sample/split tooltips in the viewer's units. */
    activity?: Activity | null
    /** The viewer's unit system. */
    units?: Units
    /** Controlled selected route sample index, or `null`. */
    selectedIndex?: number | null
    /** One-based number of the selected split, or `null`. */
    selectedSplitNumber?: number | null
    /** Whether the browser is offline: skip the tile/style requests and sketch the saved route instead. */
    offline?: boolean
  }>(),
  {
    interactive: true,
    route: null,
    activity: null,
    units: 'metric',
    selectedIndex: null,
    selectedSplitNumber: null,
    offline: false,
  },
)

const emit = defineEmits<{
  /** The user selected a route sample, or `null` when cleared. */
  'select-index': [index: number | null]
  /** The user clicked a route sample. */
  'activate-index': [index: number]
  /** The user selected a split marker, or `null` when cleared. */
  'select-split': [splitNumber: number | null]
}>()

const { t } = useI18n()
const { unitLabel } = useUnitFormat()
const ready = useRenderProvidersReady()
const wrapper = ref<HTMLElement | null>(null)
const container = ref<HTMLElement | null>(null)
const isFallback = ref(false)
const contextLost = ref(false)
const styleLoadFailed = ref(false)
const selectedMetric = ref<keyof MapActivityRoute['gradients'] | null>(null)
const isFullscreen = ref(false)

let instance: MapInstance | null = null
let internalSelected: number | null = props.selectedIndex ?? null
let loadToken = 0
let currentReplayRoute: MapReplayRoute | null = null
let currentReplayPosition: {
  point: GeoPoint
  options?: MapReplayPositionOptions
} | null = null

const METRIC_LABEL_KEY = {
  pace: 'activities.streams.pace',
  speed: 'activities.streams.speed',
  hr: 'activities.streams.heartRate',
} as const

const fullscreenSupported =
  typeof document !== 'undefined' &&
  typeof document.documentElement.requestFullscreen === 'function'

/** Available metric gradients for the activity's visible channels. */
const availableMetrics = computed(() => {
  const gradients = props.route?.gradients ?? {}
  return (['pace', 'speed', 'hr'] as const).filter((metric) => Boolean(gradients[metric]))
})

/** The active metric gradient, or `null` for the plain brand route. */
const activeGradient = computed(() =>
  selectedMetric.value ? (props.route?.gradients[selectedMetric.value] ?? null) : null,
)

const showMetricControls = computed(
  () => !isFallback.value && availableMetrics.value.length > 0 && Boolean(props.route),
)

/** Resolves the start/finish emphasis points from the track ends. */
function endpoints(points: GeoPoint[]): { start?: GeoPoint; finish?: GeoPoint } {
  const first = points[0]
  const last = points[points.length - 1]
  return first && last ? { start: first, finish: last } : {}
}

/** Builds a DOM node with one row per formatted tooltip value. */
function tooltipElement(rows: RouteTooltipRow[]): HTMLElement | null {
  if (rows.length === 0) {
    return null
  }
  const root = document.createElement('div')
  for (const row of rows) {
    const line = document.createElement('div')
    line.className = 'stride-map-tooltip__row'
    const label = document.createElement('span')
    label.className = 'stride-map-tooltip__label'
    label.textContent = t(row.labelKey)
    const value = document.createElement('span')
    value.className = 'stride-map-tooltip__value'
    value.textContent = row.value
    line.append(label, value)
    root.appendChild(line)
  }
  return root
}

/** Builds the tooltip of a selected route sample. */
function renderSampleTooltip(index: number): HTMLElement | null {
  const sample = props.route?.samples[index]
  if (!sample || !props.activity) {
    return null
  }
  return tooltipElement(buildSampleTooltipRows(sample, props.activity, props.units, unitLabel))
}

/** Finds a split by its one-based index. */
function splitByIndex(index: number): MapSplit | undefined {
  return props.route?.splits.find((split) => split.index === index)
}

/** Builds the tooltip of a split marker. */
function renderSplitTooltip(index: number): HTMLElement | null {
  const split = splitByIndex(index)
  if (!split || !props.activity) {
    return null
  }
  return tooltipElement(buildSplitTooltipRows(split, props.activity, props.units, unitLabel))
}

/** Builds the mount/update options for the active provider. */
function mapOptions(): MapRenderOptions {
  return {
    track: { points: props.points, ...endpoints(props.points) },
    interactive: props.interactive,
    route: props.route,
    metric: selectedMetric.value,
    selectedIndex: internalSelected,
    selectedSplitIndex: props.selectedSplitNumber,
    onSelectIndex: (index) => {
      internalSelected = index
      emit('select-index', index)
    },
    onActivateIndex: (index) => emit('activate-index', index),
    onSelectSplit: (splitNumber) => emit('select-split', splitNumber),
    renderTooltip: props.route && props.activity ? renderSampleTooltip : undefined,
    renderSplitTooltip:
      props.route && props.activity && props.route.splits.length > 0
        ? renderSplitTooltip
        : undefined,
    onContextLost: () => {
      contextLost.value = true
    },
    onStyleLoadError: () => {
      styleLoadFailed.value = true
    },
    onStyleLoad: () => {
      styleLoadFailed.value = false
    },
    labels: {
      start: t('activities.map.start'),
      finish: t('activities.map.finish'),
      split: (index) => t('activities.map.split', { index }),
      replay: t('activities.replay.marker'),
    },
  }
}

/** Tears down the mounted map instance, if any. */
function teardownMap(): void {
  loadToken += 1
  instance?.destroy()
  instance = null
}

/** Mounts the map once the providers are ready and the container exists. */
async function mountMap(): Promise<void> {
  if (instance || !container.value || !ready.value || props.points.length === 0 || props.offline) {
    return
  }
  const token = ++loadToken
  const { provider, fallback } = await loadActivityMapProvider()
  if (token !== loadToken || !container.value || !props.points.length || props.offline) {
    return
  }
  isFallback.value = fallback
  if (provider.name === 'noop') {
    return
  }
  instance = provider.mount(container.value, mapOptions())
  if (props.selectedIndex !== null) {
    internalSelected = props.selectedIndex
    instance.setSelection?.(props.selectedIndex)
  }
  if (currentReplayRoute) {
    instance.setReplayRoute?.(currentReplayRoute)
  }
  if (currentReplayPosition) {
    instance.setReplayPosition?.(currentReplayPosition.point, currentReplayPosition.options)
  }
}

/** Replaces (or clears) the replay travelled/remaining route on the map. */
function setReplayRoute(route: MapReplayRoute | null): void {
  currentReplayRoute = route
  instance?.setReplayRoute?.(route)
}

/** Moves (or clears) the replay playhead marker on the map. */
function setReplayPosition(point: GeoPoint | null, options?: MapReplayPositionOptions): void {
  currentReplayPosition = point ? { point, options } : null
  instance?.setReplayPosition?.(point, options)
}

/** Re-fits the map to the whole track after the user has panned or zoomed. */
function recenter(): void {
  instance?.recenter()
}

defineExpose({ setReplayRoute, setReplayPosition, recenter })

/** Reloads the page after a lost rendering context. */
function reloadPage(): void {
  window.location.reload()
}

/** Applies a metric toggle to the map. */
function selectMetric(metric: typeof selectedMetric.value): void {
  selectedMetric.value = metric
  instance?.update(mapOptions())
}

/** Toggles the wrapper element in and out of browser fullscreen. */
async function toggleFullscreen(): Promise<void> {
  const element = wrapper.value
  if (!element) {
    return
  }
  try {
    if (document.fullscreenElement === element) {
      await document.exitFullscreen()
    } else {
      await element.requestFullscreen()
    }
  } catch {
    // Fullscreen can be refused by browser policy; the map stays inline.
  }
}

/** Synchronizes fullscreen state and refreshes the map size after a transition. */
function onFullscreenChange(): void {
  isFullscreen.value = document.fullscreenElement === wrapper.value
  instance?.resize?.()
}

onMounted(() => {
  document.addEventListener('fullscreenchange', onFullscreenChange)
  void mountMap()
})
watch(ready, () => void mountMap(), { flush: 'post' })
watch(
  () => props.offline,
  (offline) => {
    if (offline) {
      teardownMap()
    } else {
      void mountMap()
    }
  },
  { flush: 'post' },
)
watch(
  () => props.points,
  async (points) => {
    if (!instance) {
      await mountMap()
      return
    }
    if (points.length > 0) {
      instance.update(mapOptions())
    }
  },
  { flush: 'post' },
)
watch(
  () => props.route,
  (route) => {
    if (selectedMetric.value && !route?.gradients[selectedMetric.value]) {
      selectedMetric.value = null
    }
    if (internalSelected !== null && (!route || internalSelected >= route.samples.length)) {
      internalSelected = null
    }
    instance?.update(mapOptions())
  },
)
watch(
  () => props.selectedIndex,
  (index) => {
    internalSelected = index ?? null
    instance?.setSelection?.(internalSelected)
  },
)
watch(
  () => props.selectedSplitNumber,
  (splitNumber) => {
    instance?.setSplitSelection?.(splitNumber ?? null)
  },
)
watch(
  () => props.activity,
  () => {
    instance?.update(mapOptions())
  },
)
watch(
  () => props.units,
  () => {
    instance?.update(mapOptions())
  },
)

onBeforeUnmount(() => {
  document.removeEventListener('fullscreenchange', onFullscreenChange)
  teardownMap()
})
</script>

<template>
  <!-- Fills its parent, which controls the height (e.g. a gallery slide).
       `isolate` creates a stacking context so map panes and controls stay contained
       and never paint over the sticky navbar (z-40) or bottom nav while scrolling. -->
  <div
    ref="wrapper"
    class="relative isolate size-full overflow-hidden bg-muted"
    :class="isFullscreen ? 'size-full bg-background' : ''"
  >
    <div
      v-if="offline"
      class="relative flex size-full items-center justify-center bg-muted"
      role="status"
      :aria-label="$t('activities.offline.mapUnavailable')"
    >
      <RouteSketch v-if="points.length > 0" :points="points" show-endpoints class="size-full p-4" />
      <p
        class="absolute inset-x-3 bottom-3 z-20 rounded-input bg-card/90 px-2.5 py-2 text-center text-hint shadow-sm backdrop-blur"
      >
        {{ $t('activities.offline.mapUnavailable') }}
      </p>
    </div>
    <div
      v-else
      ref="container"
      class="size-full"
      role="img"
      :aria-label="$t('activities.map.label')"
    />

    <!-- Metric gradient toggle: plain route or a visible metric channel. -->
    <div
      v-if="interactive && showMetricControls && !offline"
      class="absolute top-3 left-3 z-20 flex max-w-[calc(100%-1.5rem)] flex-wrap items-center gap-1 rounded-full bg-card/85 p-1 shadow-sm backdrop-blur"
      role="group"
      :aria-label="$t('activities.map.metricLabel')"
    >
      <button
        type="button"
        class="min-h-11 rounded-full px-3 text-meta transition-colors sm:min-h-8"
        :class="
          selectedMetric === null
            ? 'bg-brand text-primary-foreground'
            : 'text-muted-foreground hover:bg-muted'
        "
        :aria-pressed="selectedMetric === null"
        @click="selectMetric(null)"
      >
        {{ $t('activities.map.metricPlain') }}
      </button>
      <button
        v-for="metric in availableMetrics"
        :key="metric"
        type="button"
        class="min-h-11 rounded-full px-3 text-meta transition-colors sm:min-h-8"
        :class="
          selectedMetric === metric
            ? 'bg-brand text-primary-foreground'
            : 'text-muted-foreground hover:bg-muted'
        "
        :aria-pressed="selectedMetric === metric"
        @click="selectMetric(metric)"
      >
        {{ $t(METRIC_LABEL_KEY[metric]) }}
      </button>
    </div>

    <!-- Metric legend with units. -->
    <div
      v-if="activeGradient"
      class="absolute bottom-3 left-3 z-20 flex max-w-[calc(100%-1.5rem)] flex-wrap items-center gap-2 rounded-input bg-card/90 px-2.5 py-2 text-hint shadow-sm backdrop-blur"
      role="list"
      :aria-label="$t('activities.map.legendLabel')"
    >
      <span class="font-medium text-foreground">
        {{ $t(METRIC_LABEL_KEY[activeGradient.metric]) }} ({{ activeGradient.unit }})
      </span>
      <span
        v-for="bin in activeGradient.bins"
        :key="bin.label"
        class="inline-flex items-center gap-1"
        role="listitem"
      >
        <span
          class="size-2.5 rounded-full"
          :style="{ backgroundColor: bin.color }"
          aria-hidden="true"
        />
        <span class="tabular-nums">{{ bin.label }}</span>
      </span>
    </div>

    <!-- No-WebGL fallback notice. -->
    <p
      v-if="isFallback && !contextLost && !offline"
      class="absolute bottom-3 z-20 max-w-xs rounded-input bg-card/90 px-2.5 py-2 text-hint shadow-sm backdrop-blur"
      :class="activeGradient ? 'right-3' : 'left-3'"
      role="status"
    >
      {{ $t('activities.map.fallbackNotice') }}
    </p>

    <!-- Failed map style notice. -->
    <p
      v-if="styleLoadFailed && !contextLost && !offline"
      class="absolute bottom-3 z-20 max-w-xs rounded-input bg-card/90 px-2.5 py-2 text-hint shadow-sm backdrop-blur"
      :class="activeGradient ? 'right-3' : 'left-3'"
      role="status"
    >
      {{ $t('activities.map.styleError') }}
    </p>

    <!-- WebGL context loss notice. -->
    <div
      v-if="contextLost"
      class="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-background/90 p-4 text-center"
      role="alert"
    >
      <p class="text-body">{{ $t('activities.map.contextLost') }}</p>
      <Button type="button" variant="outline" size="sm" @click="reloadPage">
        {{ $t('activities.map.reload') }}
      </Button>
    </div>

    <!-- Recenter and fullscreen controls. -->
    <div
      v-if="interactive && points.length > 0 && !offline"
      class="absolute top-3 right-3 z-20 flex gap-1.5"
    >
      <button
        type="button"
        class="flex size-11 items-center justify-center rounded-full bg-card/80 text-foreground backdrop-blur transition-colors hover:bg-card focus-visible:ring-3 focus-visible:ring-ring/40 focus-visible:outline-none"
        :aria-label="$t('activities.map.recenter')"
        :title="$t('activities.map.recenter')"
        @click="recenter"
      >
        <LocateFixed class="size-4" />
      </button>
      <button
        v-if="fullscreenSupported"
        type="button"
        class="flex size-11 items-center justify-center rounded-full bg-card/80 text-foreground backdrop-blur transition-colors hover:bg-card focus-visible:ring-3 focus-visible:ring-ring/40 focus-visible:outline-none"
        :aria-label="
          $t(isFullscreen ? 'activities.map.exitFullscreen' : 'activities.map.fullscreen')
        "
        :title="$t(isFullscreen ? 'activities.map.exitFullscreen' : 'activities.map.fullscreen')"
        @click="toggleFullscreen"
      >
        <Minimize2 v-if="isFullscreen" class="size-4" />
        <Maximize2 v-else class="size-4" />
      </button>
    </div>
  </div>
</template>
