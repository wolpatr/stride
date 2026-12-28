<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'

import type { GeoPoint, MapActivityMarker, MapTrack } from '@/composables/useMapProvider'
import type { ActivitySummary } from '@/features/activities/types'

import { Button } from '@/components/ui/button'
import ActivitiesMap from '@/features/activities/components/ActivitiesMap.vue'
import { requestActivityRoutePoints } from '@/features/activities/composables/useActivityMiniMap'
import { canViewField } from '@/features/activities/utils/privacy'
import { formatZonedDateTime } from '@/utils/datetime'

const props = defineProps<{
  /** The filtered activity page shown in map view. */
  activities: ActivitySummary[]
  /** The viewer's user id, or `null` when unauthenticated. */
  currentUserId: string | null
  /** Whether the browser is offline: no map tiles or route streams are requested. */
  offline: boolean
}>()

const { t, locale } = useI18n()
const routes = shallowRef<Record<string, GeoPoint[]>>({})
const loadingCount = ref(0)
const attempted = ref(0)
const selectedId = ref<string | null>(null)

let controllers: AbortController[] = []
let loadToken = 0

const loadableActivities = computed(() =>
  props.activities.filter((activity) => canViewField(activity, 'hideMap', props.currentUserId)),
)

/** Stops any in-flight route loads and forgets their results. */
function resetRoutes(): void {
  loadToken += 1
  for (const controller of controllers) {
    controller.abort()
  }
  controllers = []
  routes.value = {}
  loadingCount.value = 0
  attempted.value = 0
}

/** Loads bounded route points for every visible activity, one queued request each. */
function loadRoutes(): void {
  resetRoutes()
  if (props.offline) {
    return
  }
  if (selectedId.value && !props.activities.some((activity) => activity.id === selectedId.value)) {
    selectedId.value = null
  }
  const token = loadToken
  const pending: Record<string, GeoPoint[]> = {}
  const total = loadableActivities.value.length
  for (const activity of loadableActivities.value) {
    const controller = new AbortController()
    controllers.push(controller)
    loadingCount.value += 1
    void requestActivityRoutePoints(activity, props.currentUserId, controller.signal)
      .then((points) => {
        if (token !== loadToken || points.length === 0) {
          return
        }
        pending[activity.id] = points
      })
      .catch(() => {
        // A failed route simply leaves that activity off the map.
      })
      .finally(() => {
        if (token !== loadToken) {
          return
        }
        loadingCount.value = Math.max(0, loadingCount.value - 1)
        attempted.value += 1
        if (attempted.value >= total) {
          routes.value = { ...pending }
        }
      })
  }
}

watch(
  () => [props.activities, props.currentUserId, props.offline] as const,
  () => {
    loadRoutes()
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  resetRoutes()
})

const markers = computed<MapActivityMarker[]>(() =>
  props.activities.flatMap((activity) => {
    const points = routes.value[activity.id]
    const first = points?.[0]
    if (!points || !first) {
      return []
    }
    return [
      {
        id: activity.id,
        point: first,
        label: activity.name,
        selected: activity.id === selectedId.value,
      },
    ]
  }),
)

const selectedActivity = computed(
  () => props.activities.find((activity) => activity.id === selectedId.value) ?? null,
)

const selectedTrack = computed<MapTrack>(() => {
  const points = selectedId.value ? (routes.value[selectedId.value] ?? []) : []
  const first = points[0]
  const last = points[points.length - 1]
  return first && last ? { points, start: first, finish: last } : { points: [] }
})

const selectedDate = computed(() => {
  const activity = selectedActivity.value
  if (!activity || !canViewField(activity, 'hideStartTime', props.currentUserId)) {
    return null
  }
  return formatZonedDateTime(activity.startTime, activity.timezone, locale.value, {
    dateStyle: 'medium',
  })
})

const showEmptyRoutes = computed(
  () =>
    !props.offline &&
    loadingCount.value === 0 &&
    attempted.value >= loadableActivities.value.length &&
    markers.value.length === 0,
)

/** Selects an activity marker, highlighting its route and opening its summary. */
function selectActivity(id: string): void {
  selectedId.value = id
}
</script>

<template>
  <div data-testid="activities-map-view" class="flex min-w-0 flex-col">
    <div class="relative h-[60dvh] min-h-80 w-full min-w-0 overflow-hidden sm:h-96">
      <ActivitiesMap
        :markers="markers"
        :track="selectedTrack"
        :offline="offline"
        @select-marker="selectActivity"
      />
      <p
        v-if="loadingCount > 0 && !offline"
        class="pointer-events-none absolute top-3 left-3 z-20 rounded-input bg-card/90 px-2.5 py-1.5 text-hint shadow-sm backdrop-blur"
        role="status"
      >
        {{ t('activities.mapView.loading') }}
      </p>
    </div>

    <div
      v-if="selectedActivity && selectedTrack.points.length > 0"
      class="flex min-w-0 flex-wrap items-center justify-between gap-2 border-t border-border p-3"
    >
      <div class="min-w-0 flex-1">
        <p class="truncate text-item-title">{{ selectedActivity.name }}</p>
        <p v-if="selectedDate" class="truncate text-hint">{{ selectedDate }}</p>
      </div>
      <Button as-child variant="outline" size="sm" class="min-h-11 sm:min-h-8">
        <RouterLink :to="{ name: 'activity', params: { id: selectedActivity.id } }">
          {{ t('activities.mapView.open') }}
        </RouterLink>
      </Button>
    </div>
    <p v-else-if="showEmptyRoutes" class="border-t border-border p-3 text-hint" role="status">
      {{ t('activities.mapView.empty') }}
    </p>
  </div>
</template>
