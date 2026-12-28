import { computed, type ComputedRef } from 'vue'

import { useOnline } from '@/composables/useOnline'
import { useAuthStore } from '@/features/auth/stores/auth'

/**
 * Whether the app is offline or in a read-only offline session, so views must
 * serve cached data and avoid network requests and writes.
 *
 * @returns A reactive offline flag.
 */
export function useOffline(): ComputedRef<boolean> {
  const online = useOnline()
  const auth = useAuthStore()
  return computed(() => !online.value || auth.isOfflineSession === true)
}
