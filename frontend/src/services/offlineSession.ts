let offlineSessionActive = false

/** Raised when a request is refused because the session is offline and read-only. */
export class OfflineSessionError extends Error {
  constructor() {
    super('The session is offline and read-only')
    this.name = 'OfflineSessionError'
  }
}

/**
 * Records whether the app is in a read-only offline session.
 *
 * @param active - Whether the offline session is active.
 */
export function setOfflineSessionActive(active: boolean): void {
  offlineSessionActive = active
}

/**
 * Whether the app is currently in a read-only offline session.
 *
 * @returns Whether the offline session is active.
 */
export function isOfflineSessionActive(): boolean {
  return offlineSessionActive
}
