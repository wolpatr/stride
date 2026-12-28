<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute } from 'vue-router'
import { ArrowLeft, Route } from '@lucide/vue'

import type { ActivityDownloads, ActivityOwner, HrZoneBucket } from '@/features/activities/types'
import type {
  ReplayMapDriver,
  ReplayPlayhead,
  ReplaySeekSource,
} from '@/features/activities/utils/replay'
import type { StreamChart } from '@/features/activities/utils/streams'

import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ErrorState } from '@/components/ui/error-state'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useOnline } from '@/composables/useOnline'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { useCurrentUser } from '@/features/auth/composables/useCurrentUser'
import { useAuthStore } from '@/features/auth/stores/auth'
import ActivityDetailHeader from '@/features/activities/components/ActivityDetailHeader.vue'
import ActivityGallery from '@/features/activities/components/ActivityGallery.vue'
import ActivityGearCard from '@/features/activities/components/ActivityGearCard.vue'
import ActivityHrZones from '@/features/activities/components/ActivityHrZones.vue'
import ActivityLegSwitcher from '@/features/activities/components/ActivityLegSwitcher.vue'
import ActivityLegsTable from '@/features/activities/components/ActivityLegsTable.vue'
import ActivityLapsTable from '@/features/activities/components/ActivityLapsTable.vue'
import ActivityMetricsGrid from '@/features/activities/components/ActivityMetricsGrid.vue'
import ActivityPrivacyAlerts from '@/features/activities/components/ActivityPrivacyAlerts.vue'
import ActivityStreamChart from '@/features/activities/components/ActivityStreamChart.vue'
import ActivityWorkoutSets from '@/features/activities/components/ActivityWorkoutSets.vue'
import ActivitySocialBar from '@/features/activitySocial/components/ActivitySocialBar.vue'
import { useStreamChartBasis } from '@/features/activities/composables/useStreamChartBasis'
import {
  useActivityLapsQuery,
  useActivityLegsQuery,
  useActivityLegsTrack,
  useActivityOriginalFileQuery,
  useActivityOwnerQuery,
  useActivityQuery,
  useActivitySetsQuery,
  useActivityStreamsQuery,
  useActivityWorkoutStepsQuery,
  useDisplayUnits,
} from '@/features/activities/composables/useActivityDetail'
import { activityTypeIsMultisport } from '@/features/activities/utils/activityType'
import {
  buildRouteMapModel,
  buildSplitsChart,
  chartXForSample,
  chartXForSplit,
  nearestSampleForChartX,
} from '@/features/activities/utils/routeMap'
import {
  buildMetricVisibility,
  canViewField,
  isActivityOwner,
  streamMetricVisibility,
} from '@/features/activities/utils/privacy'
import {
  buildStreamCharts,
  CHART_BASIS_LABEL_KEY,
  chartBases,
  extractTrackPoints,
} from '@/features/activities/utils/streams'
import {
  currentSplitIndex,
  replayChartX,
  sameReplayRouteContent,
} from '@/features/activities/utils/replay'
import { isUuid } from '@/utils/validation'

// The replay experience is a separate chunk, only loaded on an activity detail page that has a route.
const ActivityReplay = defineAsyncComponent(
  () => import('@/features/activities/components/ActivityReplay.vue'),
)

const route = useRoute()
const { t } = useI18n()
const { unitLabel } = useUnitFormat()
const { data: currentUser } = useCurrentUser()
const online = useOnline()
const auth = useAuthStore()
const isOffline = computed(() => !online.value || auth.isOfflineSession === true)
const units = useDisplayUnits()

const activityId = computed(() => {
  const raw = route.params.id
  return typeof raw === 'string' && isUuid(raw) ? raw.toLowerCase() : null
})

// `isLoading` (not `isPending`) so a malformed id, whose query never runs, shows not-found instead of the skeleton.
const { data: activity, isLoading, isError, refetch } = useActivityQuery(activityId)

const activityLoaded = computed(() => !!activity.value)
// A multisport activity has no streams of its own: its map is its legs' and the rest is its legs'.
const isMultisport = computed(
  () => !!activity.value && activityTypeIsMultisport(activity.value.activityType),
)
const ownDataLoaded = computed(() => activityLoaded.value && !isMultisport.value)
const { data: streams } = useActivityStreamsQuery(activityId, ownDataLoaded)
const { data: laps } = useActivityLapsQuery(activityId, ownDataLoaded)

const currentUserId = computed(() => currentUser.value?.id ?? null)

// Only the owner manages gear; non-owners (incl. public viewers) never see the
// gear card.
const isOwner = computed(
  () => !!activity.value && isActivityOwner(activity.value, currentUserId.value),
)

const ownerQuery = useActivityOwnerQuery(activity)
const owner = computed<ActivityOwner | null>(() => {
  if (!activity.value) {
    return null
  }
  // Self: build the identity from the cached current user.
  if (currentUser.value && isActivityOwner(activity.value, currentUserId.value)) {
    return {
      name: currentUser.value.name,
      avatarUrl: currentUser.value.avatarUrl,
    }
  }
  // Other viewers (authenticated or public): the fetched owner, or null when
  // the "show user info on public links" setting withholds it.
  return ownerQuery.data.value ?? null
})

const metricVisibility = computed(() =>
  activity.value ? buildMetricVisibility(activity.value, currentUserId.value) : null,
)

// A leg opens under its multisport activity; the switcher and the legs table read the same legs. The parent's
// detail seeds the legs, so a leg's legs query waits for it and reads the cache instead of requesting them again.
const parentId = computed(() => activity.value?.parentActivityId ?? null)
const { data: parentActivity } = useActivityQuery(parentId)
const multisportId = computed(() => (isMultisport.value ? activityId.value : parentId.value))
const hasLegsContext = computed(
  // The parent reads as `null` when this viewer cannot read it; its legs are then not read either.
  () => isMultisport.value || (parentId.value !== null && !!parentActivity.value),
)
const legsQuery = useActivityLegsQuery(multisportId, hasLegsContext)
const legs = computed(() => legsQuery.data.value ?? [])
/** The legs card shows while the legs load or fail to, and once loaded only when there are any. */
const showLegsCard = computed(
  () => isMultisport.value && (legsQuery.data.value === undefined || legs.value.length > 0),
)

const canViewMap = computed(
  () => !!activity.value && canViewField(activity.value, 'hideMap', currentUserId.value),
)
const legsTrackPoints = useActivityLegsTrack(
  () => legs.value.map((leg) => leg.id),
  () => isMultisport.value && canViewMap.value,
)
const trackPoints = computed(() =>
  isMultisport.value ? legsTrackPoints.value : extractTrackPoints(streams.value),
)
const showMap = computed(() => canViewMap.value && trackPoints.value.length > 0)

/** Rich route model for the activity detail map, with privacy-hidden fields omitted. */
const routeMap = computed(() =>
  activity.value && streams.value && !isMultisport.value
    ? buildRouteMapModel(
        streams.value,
        activity.value,
        laps.value ?? null,
        units.value,
        currentUserId.value,
        unitLabel,
      )
    : null,
)
const selectedSampleIndex = ref<number | null>(null)
const selectedSplitIndex = ref<number | null>(null)
const replayEngaged = ref(false)
const replayElapsedMs = ref(0)
const galleryRef = ref<InstanceType<typeof ActivityGallery> | null>(null)
const replayRef = ref<{
  seekToElapsed: (elapsedMs: number, source?: ReplaySeekSource) => void
} | null>(null)
const replayDriver: ReplayMapDriver = {
  setPosition: (point, options) => galleryRef.value?.setReplayPosition(point, options),
  setRoute: (route) => galleryRef.value?.setReplayRoute(route),
  recenter: () => galleryRef.value?.recenter(),
}
const showReplay = computed(
  () =>
    !!activity.value &&
    canViewMap.value &&
    !isMultisport.value &&
    !!routeMap.value &&
    routeMap.value.samples.length > 1,
)
const splitsChart = computed(() =>
  activity.value && routeMap.value
    ? buildSplitsChart(routeMap.value, activity.value, units.value, unitLabel)
    : null,
)
const selectedSplitNumber = computed(() => {
  const route = routeMap.value
  const index = selectedSplitIndex.value
  return route && index !== null ? (route.splits[index]?.index ?? null) : null
})
const elevationSelectedX = computed(() => {
  if (!activity.value || !routeMap.value) {
    return null
  }
  if (replayEngaged.value) {
    return replayChartX(
      routeMap.value,
      replayElapsedMs.value,
      chartBasis.value,
      activity.value,
      units.value,
    )
  }
  if (selectedSplitIndex.value !== null) {
    return chartXForSplit(
      routeMap.value,
      selectedSplitIndex.value,
      chartBasis.value,
      activity.value,
      units.value,
    )
  }
  return chartXForSample(
    routeMap.value,
    selectedSampleIndex.value,
    chartBasis.value,
    activity.value,
    units.value,
  )
})

/** Selects the route sample nearest a clicked elevation-chart x value and seeks replay there. */
function onElevationSelectX(x: number | null): void {
  if (x === null || !routeMap.value || !activity.value) {
    return
  }
  const sampleIndex = nearestSampleForChartX(
    routeMap.value,
    x,
    chartBasis.value,
    activity.value,
    units.value,
  )
  selectedSampleIndex.value = sampleIndex
  selectedSplitIndex.value = null
  const sample = sampleIndex === null ? undefined : routeMap.value.samples[sampleIndex]
  if (sample) {
    replayRef.value?.seekToElapsed(sample.offsetMs, 'external')
  }
}

/** Selects a route sample from the map, clearing any split selection. */
function onMapSelectIndex(index: number | null): void {
  selectedSampleIndex.value = index
  selectedSplitIndex.value = null
}

/** Seeks the replay playhead to a clicked map route sample. */
function onMapActivateIndex(index: number): void {
  selectedSampleIndex.value = index
  selectedSplitIndex.value = null
  const sample = routeMap.value?.samples[index]
  if (sample) {
    replayRef.value?.seekToElapsed(sample.offsetMs, 'external')
  }
}

/** Selects the split of a clicked split marker. */
function onMapSelectSplit(splitNumber: number | null): void {
  const route = routeMap.value
  if (splitNumber === null || !route) {
    selectedSplitIndex.value = null
    return
  }
  const index = route.splits.findIndex((split) => split.index === splitNumber)
  if (index < 0) {
    selectedSplitIndex.value = null
    return
  }
  selectedSplitIndex.value = index
  selectedSampleIndex.value = route.splits[index]?.sampleIndex ?? null
  const split = route.splits[index]
  if (split) {
    replayRef.value?.seekToElapsed(split.elapsedSeconds * 1000, 'external')
  }
}

/** Selects the split and its route sample of a clicked split bar and seeks replay to it. */
function selectSplit(index: number | null): void {
  const route = routeMap.value
  if (index === null || !route) {
    selectedSplitIndex.value = null
    selectedSampleIndex.value = null
    return
  }
  const split = route.splits[index]
  selectedSplitIndex.value = split ? index : null
  selectedSampleIndex.value = split?.sampleIndex ?? null
  if (split) {
    replayRef.value?.seekToElapsed(split.elapsedSeconds * 1000, 'external')
  }
}

/** Syncs a replay playhead update into the map/chart selection and elevation crosshair. */
function onReplayPlayhead(update: ReplayPlayhead): void {
  replayEngaged.value = true
  replayElapsedMs.value = update.elapsedMs
  if (update.source === 'user') {
    selectedSampleIndex.value = update.sampleIndex
    selectedSplitIndex.value = update.splitIndex
  }
}

watch(showReplay, (visible) => {
  if (!visible) {
    replayEngaged.value = false
    replayElapsedMs.value = 0
  }
})
watch(activityId, () => {
  selectedSampleIndex.value = null
  selectedSplitIndex.value = null
  replayEngaged.value = false
  replayElapsedMs.value = 0
})
watch(routeMap, (route, previousRoute) => {
  if (replayEngaged.value && !sameReplayRouteContent(previousRoute, route)) {
    replayElapsedMs.value = 0
    selectedSampleIndex.value = route && route.samples.length > 0 ? 0 : null
    selectedSplitIndex.value = route ? currentSplitIndex(route, 0) : null
  }
  if (
    selectedSampleIndex.value !== null &&
    (!route || selectedSampleIndex.value >= route.samples.length)
  ) {
    selectedSampleIndex.value = null
  }
  if (
    selectedSplitIndex.value !== null &&
    (!route || selectedSplitIndex.value >= route.splits.length)
  ) {
    selectedSplitIndex.value = null
  }
})

const { data: originalFileFormat } = useActivityOriginalFileQuery(activityId)
const downloads = computed<ActivityDownloads>(() => ({
  originalFormat: originalFileFormat.value ?? null,
  canExportGpx: trackPoints.value.length > 0,
  canRefetchFromGarmin:
    !!activity.value?.garminActivityId &&
    activity.value.parentActivityId === null &&
    !!currentUser.value?.isGarminConnectLinked,
}))

const chartBasisOptions = computed(() => (streams.value ? chartBases(streams.value) : []))
const chartBasis = useStreamChartBasis(chartBasisOptions)
/** The switch's model: the tabs hand back a string, kept only when it names a basis on offer. */
const chartBasisModel = computed<string>({
  get: () => chartBasis.value,
  set: (value) => {
    const match = chartBasisOptions.value.find((basis) => basis === value)
    if (match) {
      chartBasis.value = match
    }
  },
})

const streamCharts = computed(() => {
  if (!activity.value || !streams.value) {
    return []
  }
  return buildStreamCharts(
    streams.value,
    activity.value,
    units.value,
    unitLabel,
    streamMetricVisibility(activity.value, currentUserId.value),
    chartBasis.value,
  )
})

const showLaps = computed(
  () =>
    !!activity.value &&
    canViewField(activity.value, 'hideLaps', currentUserId.value) &&
    (laps.value?.length ?? 0) > 0,
)

// Workout steps/sets. Fetched for every activity (like laps/streams); the
// section self-hides when there is no data, so data presence drives display
// regardless of activity type.
const { data: workoutSteps } = useActivityWorkoutStepsQuery(activityId, ownDataLoaded)
const { data: workoutSets } = useActivitySetsQuery(activityId, ownDataLoaded)
const hasWorkoutData = computed(
  () => (workoutSteps.value?.length ?? 0) > 0 || (workoutSets.value?.length ?? 0) > 0,
)

const showWorkout = computed(
  () =>
    !!activity.value &&
    canViewField(activity.value, 'hideWorkoutSetsSteps', currentUserId.value) &&
    hasWorkoutData.value,
)

// Active tab when both laps and workout sets are available.
const splitsTab = ref('laps')

// HR zones come with the streams; gate them by the same HR visibility as the
// HR chart so a privacy-restricted viewer never sees them.
const hrZones = computed(() => streams.value?.hrZones ?? null)
const showHrZones = computed(
  () =>
    !!activity.value &&
    canViewField(activity.value, 'hideHr', currentUserId.value) &&
    (hrZones.value?.length ?? 0) > 0,
)

// One chart-grid panel: either a metric chart or the HR-zones card. The HR
// zones are inserted immediately after the HR chart so they sit side by side
// in the two-column grid.
type ChartGridPanel =
  | { kind: 'chart'; key: string; chart: StreamChart }
  | { kind: 'hr-zones'; key: string; zones: HrZoneBucket[] }

const chartPanels = computed<ChartGridPanel[]>(() => {
  const panels: ChartGridPanel[] = []
  const zones = showHrZones.value ? hrZones.value : null
  let zonesInserted = false
  for (const chart of streamCharts.value) {
    panels.push({ kind: 'chart', key: chart.metric, chart })
    if (chart.metric === 'hr' && zones) {
      panels.push({ kind: 'hr-zones', key: 'hr-zones', zones })
      zonesInserted = true
    }
  }
  // HR zones present but no HR chart (unlikely) — still surface them.
  if (zones && !zonesInserted) {
    panels.push({ kind: 'hr-zones', key: 'hr-zones', zones })
  }
  return panels
})

// `data` is `null` (not `undefined`) once a fetch resolves to a missing or
// non-shareable activity; distinguish that from the still-loading state.
const notFound = computed(() => !isLoading.value && !isError.value && !activity.value)
</script>

<template>
  <div class="flex min-w-0 flex-col gap-3">
    <Button variant="ghost" size="sm" class="min-h-11 self-start" @click="$router.back()">
      <ArrowLeft class="size-4" />
      {{ t('activities.back') }}
    </Button>

    <!-- Loading: mirror the summary (athlete header + metrics), the map, the
         charts grid, and the splits table so the placeholder matches the load. -->
    <template v-if="isLoading">
      <!-- Summary: athlete header + at-a-glance metrics (one card, as loaded). -->
      <Card class="flex flex-col gap-3" aria-busy="true">
        <div class="flex items-start justify-between gap-3">
          <div class="flex min-w-0 items-center gap-3">
            <Skeleton class="size-14 shrink-0 rounded-full" />
            <div class="space-y-2">
              <Skeleton class="h-4 w-32" />
              <Skeleton class="h-5 w-40 rounded-full" />
              <Skeleton class="h-3 w-48" />
            </div>
          </div>
          <Skeleton class="size-8 shrink-0 rounded-input" />
        </div>
        <Skeleton class="h-7 w-2/3" />
        <div class="border-t border-border pt-4">
          <div class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <Skeleton v-for="n in 6" :key="n" class="h-16 rounded-input" />
          </div>
        </div>
        <div class="flex items-center gap-4 border-t border-border pt-2">
          <Skeleton class="size-8 rounded-input" />
          <Skeleton class="h-4 w-20" />
          <Skeleton class="h-4 w-24" />
        </div>
      </Card>

      <!-- Map zone: matches the gallery's height. -->
      <Skeleton class="h-72 w-full rounded-card lg:h-150" />

      <!-- Charts grid: two-column stream-chart placeholders. -->
      <div class="grid gap-3 lg:grid-cols-2" aria-busy="true">
        <Card v-for="n in 4" :key="n" class="flex min-w-0 flex-col gap-3">
          <div class="flex items-center gap-2">
            <Skeleton class="size-2.5 rounded-full" />
            <Skeleton class="h-5 w-32" />
          </div>
          <Skeleton class="h-56 w-full rounded-input" />
          <div class="flex flex-wrap gap-x-6 gap-y-2">
            <div class="space-y-1">
              <Skeleton class="h-3 w-12" />
              <Skeleton class="h-4 w-16" />
            </div>
            <div class="space-y-1">
              <Skeleton class="h-3 w-12" />
              <Skeleton class="h-4 w-16" />
            </div>
          </div>
        </Card>
      </div>

      <!-- Splits/laps table. -->
      <Card class="flex flex-col gap-3" aria-busy="true">
        <Skeleton class="h-5 w-24" />
        <div class="space-y-2">
          <Skeleton v-for="n in 4" :key="n" class="h-8 w-full" />
        </div>
      </Card>
    </template>

    <!-- Network error -->
    <ErrorState
      v-else-if="isError"
      :title="isOffline ? t('activities.offline.detailErrorTitle') : t('activities.error.title')"
      :description="
        isOffline
          ? t('activities.offline.detailErrorDescription')
          : t('activities.error.description')
      "
    >
      <template #action="{ retry }">
        <Button
          variant="outline"
          size="sm"
          @click="
            () => {
              retry()
              refetch()
            }
          "
        >
          {{ t('activities.error.retry') }}
        </Button>
      </template>
    </ErrorState>

    <!-- Not found / not shareable -->
    <Card v-else-if="notFound" class="flex flex-col items-center gap-3 py-12 text-center">
      <p class="text-item-title">{{ t('activities.notFound.title') }}</p>
      <p class="max-w-sm text-body">
        {{ t('activities.notFound.description') }}
      </p>
      <Button as-child variant="outline" size="sm">
        <RouterLink :to="{ name: 'home' }">{{ t('activities.notFound.action') }}</RouterLink>
      </Button>
    </Card>

    <!-- Content -->
    <template v-else-if="activity && metricVisibility">
      <!-- A leg links back to the multisport activity it is part of. -->
      <RouterLink
        v-if="parentActivity"
        :to="{ name: 'activity', params: { id: parentActivity.id } }"
        class="flex items-center gap-1.5 self-start text-body hover:underline"
      >
        <Route class="size-4 shrink-0" aria-hidden="true" />
        {{ t('activities.multisport.partOf', { name: parentActivity.name }) }}
      </RouterLink>

      <Alert v-if="isOffline" kind="info">{{ t('activities.offline.detailNotice') }}</Alert>

      <!-- Summary: title/user + at-a-glance metrics, before the map. -->
      <Card class="flex min-w-0 flex-col gap-3">
        <ActivityDetailHeader
          :activity="activity"
          :units="units"
          :current-user-id="currentUserId"
          :owner="owner"
          :downloads="downloads"
          :readonly="isOffline"
        />
        <div class="border-t border-border pt-4">
          <ActivityMetricsGrid :activity="activity" :units="units" :visibility="metricVisibility" />
        </div>
        <ActivitySocialBar
          :activity="activity"
          :current-user-id="currentUserId"
          :owner="owner"
          :open-comments="route.hash === '#comments'"
          :readonly="isOffline"
        />
      </Card>

      <!-- Leg switcher: Overview plus one tab per leg. -->
      <ActivityLegSwitcher
        v-if="multisportId && legs.length > 0"
        :parent-id="multisportId"
        :legs="legs"
        :active-id="activity.id"
      />

      <ActivityPrivacyAlerts :activity="activity" :current-user-id="currentUserId" />

      <ActivityGallery
        ref="galleryRef"
        :points="showMap ? trackPoints : []"
        :activity-id="activity.id"
        :is-owner="isOwner"
        :route="routeMap"
        :activity="activity"
        :units="units"
        :selected-index="selectedSampleIndex"
        :selected-split-number="selectedSplitNumber"
        :offline="isOffline"
        @select-index="onMapSelectIndex"
        @activate-index="onMapActivateIndex"
        @select-split="onMapSelectSplit"
      />

      <ActivityReplay
        v-if="showReplay && routeMap"
        ref="replayRef"
        :activity="activity"
        :route="routeMap"
        :units="units"
        :driver="replayDriver"
        @playhead="onReplayPlayhead"
      />

      <ActivityStreamChart
        v-if="splitsChart && activity"
        :title="t('activities.map.splitsChart')"
        :render="splitsChart"
        selectable
        :selected-index="selectedSplitIndex"
        @select-index="selectSplit"
      />

      <Card v-if="showLegsCard" class="flex flex-col gap-3">
        <h2 class="text-card-heading">{{ t('activities.multisport.legs') }}</h2>
        <div v-if="legsQuery.isPending.value" class="space-y-2" aria-busy="true">
          <Skeleton v-for="n in 3" :key="n" class="h-8 w-full" />
        </div>
        <ErrorState
          v-else-if="legsQuery.isError.value"
          :title="t('activities.multisport.error')"
          class="py-4"
        >
          <template #action>
            <Button variant="outline" size="sm" @click="legsQuery.refetch()">
              {{ t('activities.error.retry') }}
            </Button>
          </template>
        </ErrorState>
        <ActivityLegsTable v-else :legs="legs" :units="units" :current-user-id="currentUserId" />
      </Card>

      <ActivityGearCard v-if="isOwner && !isMultisport && !isOffline" :activity="activity" />

      <div v-if="chartPanels.length > 0" class="flex min-w-0 flex-col gap-3">
        <!-- Both bases available → switch every chart between distance and time. -->
        <Tabs
          v-if="chartBasisOptions.length > 1"
          v-model="chartBasisModel"
          class="max-w-full self-end overflow-x-auto"
          data-testid="chart-basis"
        >
          <TabsList :aria-label="t('activities.streams.basisLabel')">
            <TabsTrigger
              v-for="basis in chartBasisOptions"
              :key="basis"
              :value="basis"
              class="min-h-11 sm:min-h-8"
            >
              {{ t(CHART_BASIS_LABEL_KEY[basis]) }}
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <div class="grid min-w-0 gap-3 lg:grid-cols-2">
          <template v-for="panel in chartPanels" :key="panel.key">
            <ActivityStreamChart
              v-if="panel.kind === 'chart'"
              :title="t(panel.chart.titleKey)"
              :render="panel.chart.render"
              :stats="panel.chart.stats"
              :selected-x="panel.chart.metric === 'elevation' ? elevationSelectedX : null"
              :selectable="panel.chart.metric === 'elevation' && Boolean(routeMap)"
              @select-x="
                (x) => {
                  if (panel.chart.metric === 'elevation') onElevationSelectX(x)
                }
              "
            />
            <Card v-else class="flex min-w-0 flex-col gap-3">
              <div class="flex items-center gap-2">
                <span class="bg-hr size-2.5 rounded-full" aria-hidden="true" />
                <h3 class="text-card-heading">{{ t('activities.hrZones.title') }}</h3>
              </div>
              <div class="flex flex-1 items-center">
                <ActivityHrZones :zones="panel.zones" class="w-full" />
              </div>
            </Card>
          </template>
        </div>
      </div>

      <Card v-if="showLaps || showWorkout" class="flex min-w-0 flex-col gap-3">
        <!-- Both available → switch between Laps and Sets. -->
        <Tabs v-if="showLaps && showWorkout" v-model="splitsTab" class="min-w-0">
          <TabsList class="max-w-full overflow-x-auto">
            <TabsTrigger value="laps" class="min-h-11 shrink-0 sm:min-h-8">
              {{ t('activities.laps.title') }}
            </TabsTrigger>
            <TabsTrigger value="sets" class="min-h-11 shrink-0 sm:min-h-8">
              {{ t('activities.workout.title') }}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="laps">
            <ActivityLapsTable :laps="laps ?? []" :activity="activity" :units="units" />
          </TabsContent>
          <TabsContent value="sets">
            <ActivityWorkoutSets
              :workout-steps="workoutSteps ?? []"
              :workout-sets="workoutSets ?? []"
            />
          </TabsContent>
        </Tabs>

        <!-- Only one available → a plain titled table. -->
        <template v-else-if="showLaps">
          <h2 class="text-card-heading">{{ t('activities.laps.title') }}</h2>
          <ActivityLapsTable :laps="laps ?? []" :activity="activity" :units="units" />
        </template>
        <template v-else>
          <h2 class="text-card-heading">{{ t('activities.workout.title') }}</h2>
          <ActivityWorkoutSets
            :workout-steps="workoutSteps ?? []"
            :workout-sets="workoutSets ?? []"
          />
        </template>
      </Card>
    </template>
  </div>
</template>
