<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { Route as RouteIcon } from '@lucide/vue'

import type { ActivitySummary } from '@/features/activities/types'

import { useElementVisible } from '@/composables/useElementVisible'
import { useOffline } from '@/features/auth/composables/useOffline'
import { canViewField } from '@/features/activities/utils/privacy'
import {
  MINI_MAP_ROOT_MARGIN,
  useActivityMiniMapRoute,
} from '@/features/activities/composables/useActivityMiniMap'
import RouteSketch from '@/features/activities/components/RouteSketch.vue'
import { getBackendAssetUrl } from '@/services/runtime'

const props = defineProps<{
  /** The activity whose route preview is shown. */
  activity: ActivitySummary
  /** The viewer's user id, or `null` when unauthenticated. */
  currentUserId: string | null
}>()

const { t } = useI18n()
const offline = useOffline()
const root = ref<HTMLElement | null>(null)
const thumbnailFailed = ref(false)

const canViewMap = computed(() => canViewField(props.activity, 'hideMap', props.currentUserId))
const thumbnailUrl = computed(() => {
  const url = props.activity.mapThumbnailUrl
  return url && canViewMap.value ? getBackendAssetUrl(url) : null
})
const showThumbnail = computed(() =>
  Boolean(thumbnailUrl.value && !offline.value && !thumbnailFailed.value),
)
const needsRoute = computed(() => canViewMap.value && !showThumbnail.value)

const visible = useElementVisible(root, { rootMargin: MINI_MAP_ROOT_MARGIN })
const routeEnabled = computed(() => needsRoute.value && visible.value)
const { points, isLoading, hasAttempted } = useActivityMiniMapRoute(
  () => props.activity,
  () => props.currentUserId,
  routeEnabled,
  offline,
)

const showBox = computed(
  () =>
    canViewMap.value &&
    (showThumbnail.value || points.value.length > 0 || isLoading.value || !hasAttempted.value),
)

watch(
  () => props.activity.mapThumbnailUrl,
  () => {
    thumbnailFailed.value = false
  },
)
</script>

<template>
  <div
    v-if="showBox"
    ref="root"
    data-testid="activity-mini-map"
    class="relative h-16 w-20 shrink-0 overflow-hidden rounded-input border border-border bg-muted sm:w-24"
  >
    <img
      v-if="showThumbnail"
      :src="thumbnailUrl ?? ''"
      alt=""
      loading="lazy"
      decoding="async"
      class="size-full object-cover"
      @error="thumbnailFailed = true"
    />
    <RouteSketch v-else-if="points.length > 0" :points="points" show-endpoints />
    <div v-else class="flex size-full items-center justify-center" aria-hidden="true">
      <RouteIcon class="size-5 text-muted-foreground/60" />
    </div>
    <RouterLink
      :to="{ name: 'activity', params: { id: activity.id } }"
      class="absolute inset-0 rounded-input focus-visible:ring-3 focus-visible:ring-ring/40 focus-visible:outline-none"
      :aria-label="t('activities.list.openActivity', { name: activity.name })"
    />
  </div>
</template>
