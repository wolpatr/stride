import 'fake-indexeddb/auto'

import { describe, expect, it, vi } from 'vitest'

import {
  cacheActivityTypes,
  currentServerKey,
  readCachedActivityTypes,
} from '@/features/activities/offline/activityOfflineCache'
import type { OfflineScope } from '@/features/activities/offline/offlineCachePolicy'

vi.mock('@/services/runtime', () => ({
  getApiBaseUrl: () => 'https://stride.example/api/v1',
  getBackendAssetUrl: (path: string) => path,
  getRuntimeBackendHost: () => 'https://stride.example',
}))

const DB_NAME = 'stride-offline'
const scope: OfflineScope = { server: currentServerKey(), userId: 'user-1' }

function openLegacyDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => {
      const database = request.result
      const entries = database.createObjectStore('entries', { keyPath: 'key' })
      entries.createIndex('scopeKey', 'scopeKey', { unique: false })
      database.createObjectStore('meta', { keyPath: 'key' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function deleteDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('delete blocked'))
  })
}

describe('offline cache database upgrades', () => {
  it('retries opening the database after a blocked upgrade once the old tab closes', async () => {
    const legacy = await openLegacyDatabase()

    await cacheActivityTypes(scope, ['run'])
    expect(await readCachedActivityTypes(scope)).toBeNull()

    legacy.close()
    await new Promise((resolve) => setTimeout(resolve, 10))
    await cacheActivityTypes(scope, ['run', 'ride'])

    expect(await readCachedActivityTypes(scope)).toEqual(['run', 'ride'])
  })

  it('closes its connection when another tab requests a database upgrade', async () => {
    await cacheActivityTypes(scope, ['run'])

    try {
      const upgraded = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, 3)
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
        request.onblocked = () => reject(new Error('open upgrade blocked'))
      })
      expect(upgraded.version).toBe(3)
      upgraded.close()
    } finally {
      await deleteDatabase()
    }
  })
})
