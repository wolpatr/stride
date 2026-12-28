import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'

import type { User } from '@/features/auth/types'

import i18n from '@/i18n'
import { queryKeys } from '@/services/queryKeys'
import HomeActivityCard from '@/features/home/components/HomeActivityCard.vue'
import { makeActivitySummary, activityUuid, userUuid } from './fixtures/activity'
import { authedPinia } from './fixtures/authedPinia'

const OWNER_ID = userUuid(7)

const currentUser: User = {
  id: OWNER_ID,
  name: 'Demo User',
  username: 'demo',
  email: 'demo@example.com',
  preferredLanguage: 'en',
  accessType: 'user',
  active: true,
  mfaEnabled: false,
  avatarUrl: null,
  isStravaLinked: false,
  isGarminConnectLinked: false,
  hasLocalPassword: true,
  units: 'metric',
  weightUnits: 'metric',
  currency: 'euro',
  firstDayOfWeek: 'monday',
}

function setNavigatorOnline(value: boolean): void {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value })
  window.dispatchEvent(new Event(value ? 'online' : 'offline'))
}

beforeEach(() => {
  setNavigatorOnline(true)
})

afterEach(() => {
  setNavigatorOnline(true)
})

describe('HomeActivityCard offline', () => {
  it('hides the per-photo delete control on the feed card while offline', async () => {
    const activity = makeActivitySummary({ id: activityUuid(1), userId: OWNER_ID })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    queryClient.setQueryData(queryKeys.currentUser(), currentUser)
    queryClient.setQueryData(queryKeys.activities.media(activity.id), [
      { id: activityUuid(2), activityId: activity.id, url: '/media/photo.jpg' },
    ])
    setNavigatorOnline(false)

    const wrapper = mount(HomeActivityCard, {
      props: { activity, units: 'metric', currentUserId: OWNER_ID },
      global: {
        plugins: [authedPinia(), i18n, [VueQueryPlugin, { queryClient }]],
        stubs: { RouterLink: { props: ['to'], template: '<a><slot /></a>' } },
      },
    })
    await flushPromises()

    expect(
      wrapper.find(`[aria-label="${i18n.global.t('activities.media.expand')}"]`).exists(),
    ).toBe(true)
    expect(
      wrapper.find(`[aria-label="${i18n.global.t('activities.media.deleteTitle')}"]`).exists(),
    ).toBe(false)
  })
})
