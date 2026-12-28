<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import type {
  MapActivityMarker,
  MapInstance,
  MapRenderOptions,
  MapTrack,
} from '@/composables/useMapProvider'

import { EmptyState } from '@/components/ui/empty-state'
import RouteSketch from '@/features/activities/components/RouteSketch.vue'
import { loadActivityMapProvider, useRenderProvidersReady } from '@/providers'

const props = withDefaults(
  defineProps<{
    /** Activity markers for the filtered set. */
    markers: MapActivityMarker[]
    /** The selected activity's route, or an empty track. */
    track: MapTrack
    /** Whether the browser is offline: map tiles are not requested, a route sketch is shown instead. */
    offline?: boolean
  }>(),
  { offline: false },
)

const emit = defineEmits<{
  /** The user selected an activity marker. */
  'select-marker': [id: string]
}>()

const { t } = useI18n()
const ready = useRenderProvidersReady()
const container = ref<HTMLElement | null>(null)
const isFallback = ref(false)
const isUnavailable = ref(false)
const styleLoadFailed = ref(false)
let instance: MapInstance | null = null
let loadToken = 0

/** Builds the provider options for the current markers, track and selection. */
function mapOptions(): MapRenderOptions {
  return {
    track: props.track,
    markers: props.markers,
    onSelectMarker: (id) => emit('select-marker', id),
    interactive: true,
    onStyleLoadError: () => {
      styleLoadFailed.value = true
    },
    onStyleLoad: () => {
      styleLoadFailed.value = false
    },
  }
}

/** Destroys the mounted map instance, if any. */
function teardown(): void {
  loadToken += 1
  instance?.destroy()
  instance = null
}

/** Loads the lazy map provider and mounts it, unless offline or already mounted. */
async function mountMap(): Promise<void> {
  if (instance || !container.value || !ready.value || props.offline) {
    return
  }
  const token = ++loadToken
  const { provider, fallback } = await loadActivityMapProvider()
  if (token !== loadToken || !container.value || props.offline) {
    return
  }
  isFallback.value = fallback
  isUnavailable.value = provider.name === 'noop'
  if (provider.name === 'noop') {
    return
  }
  instance = provider.mount(container.value, mapOptions())
}

onMounted(() => {
  void mountMap()
})
watch(ready, () => void mountMap(), { flush: 'post' })
watch(
  () => props.offline,
  (offline) => {
    if (offline) {
      teardown()
    } else {
      void mountMap()
    }
  },
  { flush: 'post' },
)
watch(
  () => [props.markers, props.track] as const,
  () => {
    if (instance) {
      instance.update(mapOptions())
    }
  },
)

const showSketch = computed(() => props.offline && props.track.points.length > 0)

onBeforeUnmount(teardown)
</script>

<template>
  <div class="relative isolate size-full min-w-0 overflow-hidden bg-muted">
    <template v-if="offline">
      <RouteSketch v-if="showSketch" :points="track.points" show-endpoints class="size-full p-4" />
      <p
        class="absolute inset-x-3 bottom-3 z-20 rounded-input bg-card/90 px-2.5 py-2 text-center text-hint shadow-sm backdrop-blur"
        role="status"
      >
        {{ t('activities.mapView.offline') }}
      </p>
    </template>
    <template v-else>
      <div
        v-if="!isUnavailable"
        ref="container"
        class="size-full"
        role="img"
        :aria-label="t('activities.mapView.label')"
      />
      <EmptyState
        v-else
        class="size-full justify-center"
        :title="t('activities.heatmap.unavailable.title')"
        :description="t('activities.heatmap.unavailable.description')"
      />
      <p
        v-if="isFallback && !isUnavailable"
        class="absolute bottom-3 left-3 z-20 max-w-[calc(100%-1.5rem)] rounded-input bg-card/90 px-2.5 py-2 text-hint shadow-sm backdrop-blur"
        role="status"
      >
        {{ t('activities.map.fallbackNotice') }}
      </p>
      <p
        v-if="styleLoadFailed && !isUnavailable"
        class="absolute bottom-3 left-3 z-20 max-w-[calc(100%-1.5rem)] rounded-input bg-card/90 px-2.5 py-2 text-hint shadow-sm backdrop-blur"
        role="status"
      >
        {{ t('activities.map.styleError') }}
      </p>
    </template>
  </div>
</template>
