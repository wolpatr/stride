<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { WifiOff } from '@lucide/vue'

import { useOnline } from '@/composables/useOnline'
import { useAuthStore } from '@/features/auth/stores/auth'

const { t } = useI18n()
const online = useOnline()
const auth = useAuthStore()
const offline = computed(() => !online.value || auth.isOfflineSession === true)
</script>

<template>
  <div
    v-if="offline"
    role="status"
    aria-live="polite"
    class="flex items-center justify-center gap-2 border-b border-warning/30 bg-warning/10 px-3 py-1.5 text-center text-hint text-foreground"
  >
    <WifiOff class="size-3.5 shrink-0 text-warning" aria-hidden="true" />
    <span>{{ t('activities.offline.banner') }}</span>
  </div>
</template>
