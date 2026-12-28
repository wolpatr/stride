import { readonly, ref, type Ref } from 'vue'

/** Current browser connectivity, updated by the window's online/offline events. */
const online = ref(readOnline())
let listening = false

/** Reads the browser's current connectivity flag, defaulting to online outside a browser. */
function readOnline(): boolean {
  return typeof navigator === 'undefined' ? true : navigator.onLine !== false
}

/** Attaches the window connectivity listeners once and syncs with current connectivity. */
function listen(): void {
  if (listening || typeof window === 'undefined') {
    return
  }
  listening = true
  online.value = readOnline()
  window.addEventListener('online', () => {
    online.value = true
  })
  window.addEventListener('offline', () => {
    online.value = false
  })
}

/**
 * Whether the browser currently reports a network connection. The value follows
 * the window's `online` and `offline` events, so views can switch to cached
 * read-only data and show an offline indicator without polling.
 *
 * @returns A read-only reactive connectivity flag.
 */
export function useOnline(): Readonly<Ref<boolean>> {
  listen()
  return readonly(online) as Readonly<Ref<boolean>>
}

/**
 * Reads connectivity synchronously, for code paths (such as session restore)
 * that must decide before a reactive consumer is mounted.
 *
 * @returns `true` unless the browser reports it is offline.
 */
export function isOnlineNow(): boolean {
  return readOnline()
}
