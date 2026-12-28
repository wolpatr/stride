<script setup lang="ts">
import { computed } from 'vue'

import type { GeoPoint } from '@/composables/useMapProvider'

import {
  projectRouteToSketch,
  ROUTE_SKETCH_HEIGHT,
  ROUTE_SKETCH_WIDTH,
  sketchPolylinePoints,
} from '@/features/activities/utils/miniMap'

const props = withDefaults(
  defineProps<{
    /** Ordered route points to draw. */
    points: GeoPoint[]
    /** Whether to mark the start and finish points. */
    showEndpoints?: boolean
  }>(),
  { showEndpoints: false },
)

const projected = computed(() => projectRouteToSketch(props.points))
const polyline = computed(() => sketchPolylinePoints(projected.value))
const start = computed(() => projected.value[0] ?? null)
const finish = computed(() => projected.value[projected.value.length - 1] ?? null)
const singlePoint = computed(() => projected.value.length === 1)
</script>

<template>
  <svg
    :viewBox="`0 0 ${ROUTE_SKETCH_WIDTH} ${ROUTE_SKETCH_HEIGHT}`"
    preserveAspectRatio="xMidYMid meet"
    class="block size-full text-brand"
    aria-hidden="true"
    focusable="false"
  >
    <circle v-if="singlePoint && start" :cx="start.x" :cy="start.y" r="3" fill="currentColor" />
    <polyline
      v-else-if="projected.length > 1"
      :points="polyline"
      fill="none"
      stroke="currentColor"
      stroke-width="3"
      stroke-linecap="round"
      stroke-linejoin="round"
      vector-effect="non-scaling-stroke"
    />
    <template v-if="showEndpoints && !singlePoint && start && finish">
      <circle :cx="start.x" :cy="start.y" r="2.4" class="text-goal" fill="currentColor" />
      <circle :cx="finish.x" :cy="finish.y" r="2.4" class="text-hr" fill="currentColor" />
    </template>
  </svg>
</template>
