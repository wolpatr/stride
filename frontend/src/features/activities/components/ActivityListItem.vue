<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'

import type { ActivitySummary } from '@/features/activities/types'
import type {
  ActivityMetricColumn,
  ActivityMetricKey,
} from '@/features/activities/utils/activityListColumns'
import type { FormattedMetric, Units } from '@/features/activities/utils/format'

import { NA_METRIC } from '@/features/activities/utils/activityListColumns'
import { useUnitFormat } from '@/composables/useUnitFormat'
import ActivityMiniMap from '@/features/activities/components/ActivityMiniMap.vue'
import ActivitySocialBar from '@/features/activitySocial/components/ActivitySocialBar.vue'
import { formatZonedDateTime } from '@/utils/datetime'
import {
  activityTypeIsDistanceBased,
  activityTypeUsesPace,
  presentActivityType,
} from '@/features/activities/utils/activityType'
import {
  formatDistance,
  formatElevation,
  formatHmsDuration,
  formatPace,
  formatSpeed,
} from '@/features/activities/utils/format'
import { formatCalories } from '@/features/activities/utils/metrics'
import { formatNumber } from '@/utils/formatNumber'

/**
 * One activity row in the activities list: a type icon, the linked name, the
 * start date and location, then the headline metrics in fixed columns
 * (distance, duration, pace/speed, elevation, plus an optional sort-only
 * calories/avg-HR column) that line up with the list's column header. Columns
 * that don't apply to a session (e.g. distance for a gym workout) render an em
 * dash so the remaining columns stay aligned. On mobile the columns collapse
 * into a single compact summary line. The like and comment counts follow when the activity carries
 * them.
 */
const props = withDefaults(
  defineProps<{
    /** The activity to render. */
    activity: ActivitySummary
    /** The viewer's user id, or `null` when unauthenticated. */
    currentUserId: string | null
    /** The viewer's unit system. */
    units: Units
    /** The columns to render, shared with the list header so they line up. */
    columns: readonly ActivityMetricColumn[]
    /** Whether the row is offline/read-only, hiding write controls such as likes and comments. */
    readonly?: boolean
  }>(),
  { readonly: false },
)

const { locale } = useI18n()
const { unitLabel, formatMetric } = useUnitFormat()

const presentation = computed(() => presentActivityType(props.activity.activityType))
const isDistanceBased = computed(() => activityTypeIsDistanceBased(props.activity.activityType))
const usesPace = computed(() => activityTypeUsesPace(props.activity.activityType))

/** The localized start date, or `null` when the activity has no/invalid time. */
const dateLabel = computed(
  () =>
    formatZonedDateTime(props.activity.startTime, props.activity.timezone, locale.value, {
      dateStyle: 'medium',
    }) || null,
)

/** "City, Country" (whichever parts are present), or `null`. */
const locationLabel = computed(() => {
  const place = props.activity.city ?? props.activity.town
  return [place, props.activity.country].filter(Boolean).join(', ') || null
})

const distanceMetric = computed(() =>
  formatDistance(props.activity.distance, props.activity.activityType, props.units),
)
const durationLabel = computed(() => formatHmsDuration(props.activity.totalTimerTime))
const tempoMetric = computed(() =>
  usesPace.value
    ? formatPace(props.activity.pace, props.activity.activityType, props.units)
    : formatSpeed(props.activity.averageSpeed, props.activity.activityType, props.units),
)
const elevationMetric = computed(() => formatElevation(props.activity.elevationGain, props.units))
const caloriesMetric = computed<FormattedMetric>(() => {
  const calories = props.activity.calories
  return calories !== null && calories !== undefined && Number.isFinite(calories)
    ? { value: formatCalories(calories, props.activity.caloriesMethod), unit: 'kcal' }
    : NA_METRIC
})
const avgHrMetric = computed<FormattedMetric>(() => {
  const hr = props.activity.averageHr
  return hr !== null && hr !== undefined && Number.isFinite(hr)
    ? { value: formatNumber(hr), unit: 'bpm' }
    : NA_METRIC
})

/**
 * The formatted metric for each column, keyed for the template and the mobile
 * summary. Non-distance sessions show `NA_METRIC` for the distance, pace/speed,
 * and elevation columns so those columns read as an em dash. Calories and avg
 * HR apply regardless of whether the activity is distance-based.
 */
const cells = computed<Record<ActivityMetricKey, FormattedMetric>>(() => ({
  distance: isDistanceBased.value ? distanceMetric.value : NA_METRIC,
  duration: { value: durationLabel.value, unit: null },
  paceSpeed: isDistanceBased.value ? tempoMetric.value : NA_METRIC,
  elevation: isDistanceBased.value ? elevationMetric.value : NA_METRIC,
  calories: caloriesMetric.value,
  avgHr: avgHrMetric.value,
}))

/** The localized unit symbol of a column, or `''` for a unitless value. */
function cellUnit(key: ActivityMetricKey): string {
  const unit = cells.value[key].unit
  return unit === null ? '' : unitLabel(unit)
}

/** The compact "distance · duration · pace [· extra sort column]" line shown
 * only on mobile. The extra column (calories/avg HR) is appended when the
 * list is actively sorted by one of them, since it wouldn't otherwise appear
 * on narrow viewports. */
const mobileSummary = computed(() => {
  const parts: string[] = []
  if (cells.value.distance.value !== '--') {
    parts.push(formatMetric(cells.value.distance))
  }
  if (durationLabel.value !== '--') {
    parts.push(durationLabel.value)
  }
  if (cells.value.paceSpeed.value !== '--') {
    parts.push(formatMetric(cells.value.paceSpeed))
  }
  const extraColumn = props.columns.find((col) => col.key === 'calories' || col.key === 'avgHr')
  if (extraColumn && cells.value[extraColumn.key].value !== '--') {
    parts.push(formatMetric(cells.value[extraColumn.key]))
  }
  return parts.join(' · ')
})
</script>

<template>
  <div
    class="content-auto flex flex-col gap-2 px-3 py-3 transition-colors hover:bg-muted/50 sm:px-4"
  >
    <div class="flex min-w-0 items-start gap-3 sm:items-center">
      <!-- Compact route preview: lazy thumbnail or a bounded client route sketch. -->
      <ActivityMiniMap :activity="activity" :current-user-id="currentUserId" />

      <div class="flex min-w-0 flex-1 flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
        <!-- Identity: type icon, linked name, date · location, mobile metric summary. -->
        <div class="flex min-w-0 items-center gap-3 sm:flex-1">
          <span
            class="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"
          >
            <component :is="presentation.icon" class="size-6" aria-hidden="true" />
          </span>
          <div class="min-w-0 flex-1">
            <RouterLink
              :to="{ name: 'activity', params: { id: activity.id } }"
              class="line-clamp-2 min-h-11 items-center rounded-input font-medium break-words text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/30 focus-visible:outline-none"
            >
              {{ activity.name }}
            </RouterLink>
            <p v-if="dateLabel || locationLabel" class="truncate text-hint">
              <span v-if="dateLabel">{{ dateLabel }}</span>
              <span v-if="dateLabel && locationLabel"> · </span>
              <span v-if="locationLabel">{{ locationLabel }}</span>
            </p>
            <p
              v-if="mobileSummary"
              class="mt-0.5 truncate text-meta tabular-nums text-foreground sm:hidden"
            >
              {{ mobileSummary }}
            </p>
          </div>
        </div>

        <!-- Headline metrics in fixed columns that align with the list header. -->
        <div class="hidden shrink-0 items-baseline gap-6 sm:flex">
          <div v-for="col in columns" :key="col.key" :class="['tabular-nums', col.cellClass]">
            <p
              v-if="cells[col.key].value !== '--'"
              class="text-metric font-medium leading-tight whitespace-nowrap text-foreground"
            >
              {{ cells[col.key].value }}
              <span v-if="cells[col.key].unit" class="text-hint font-normal">{{
                cellUnit(col.key)
              }}</span>
            </p>
            <p v-else class="text-metric font-medium leading-tight text-muted-foreground">—</p>
          </div>
        </div>
      </div>
    </div>
    <ActivitySocialBar :activity="activity" :current-user-id="currentUserId" :readonly="readonly" />
  </div>
</template>
