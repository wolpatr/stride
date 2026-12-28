<script setup lang="ts">
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { WifiOff } from '@lucide/vue'

import { Button } from '@/components/ui/button'
import { useOnline } from '@/composables/useOnline'
import { useOffline } from '@/features/auth/composables/useOffline'
import { useAuthStore } from '@/features/auth/stores/auth'

const { t } = useI18n()
const online = useOnline()
const auth = useAuthStore()
const offline = useOffline()
const retrying = ref(false)

watch(online, (isOnline) => {
  if (isOnline && auth.isOfflineSession) {
    void auth.reconnectOfflineSession()
  }
})

async function retry(): Promise<void> {
  if (retrying.value) {
    return
  }
  retrying.value = true
  try {
    await auth.reconnectOfflineSession()
  } finally {
    retrying.value = false
  }
}
</script>

<template>
  <div
    v-if="offline"
    role="status"
    aria-live="polite"
    class="flex flex-wrap items-center justify-center gap-2 border-b border-warning/30 bg-warning/10 px-3 py-1.5 text-center text-hint text-foreground"
  >
    <WifiOff class="size-3.5 shrink-0 text-warning" aria-hidden="true" />
    <span>{{ t('activities.offline.banner') }}</span>
    <Button
      type="button"
      variant="outline"
      size="sm"
      class="min-h-11 sm:min-h-7"
      :disabled="retrying"
      @click="retry"
    >
      {{ t('activities.error.retry') }}
    </Button>
  </div>
</template>
