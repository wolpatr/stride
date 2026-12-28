import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { flushPromises, mount } from '@vue/test-utils'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { nextTick, ref } from 'vue'

import type { Activity, ActivityDetail } from '@/features/activities/types'
import { fetchActivityDetail, fetchActivityLegs } from '@/features/activities/services/activities'
import { queryKeys } from '@/services/queryKeys'
import { makeActivity, makeActivitySummary, activityUuid } from './fixtures/activity'

import { fetchComments } from '@/features/activitySocial/services/activitySocial'
import { apiFetch } from '@/services/http'
import i18n from '@/i18n'
import ActivityGallery from '@/features/activities/components/ActivityGallery.vue'
import ActivityStreamChart from '@/features/activities/components/ActivityStreamChart.vue'
import ActivityDetailView from '@/features/activities/views/ActivityDetailView.vue'

const { route } = vi.hoisted(() => ({
  route: { params: {} as Record<string, unknown>, hash: '' },
}))

vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({ push: vi.fn<(to: unknown) => Promise<void>>() }),
  RouterLink: { template: '<a><slot /></a>' },
}))
vi.mock('@/services/http', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/http')>()),
  apiFetch: vi.fn<typeof apiFetch>(),
}))
vi.mock('@/features/activities/services/activities', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/activities/services/activities')>()),
  fetchActivityDetail: vi.fn<typeof fetchActivityDetail>(),
  fetchActivityLegs: vi.fn<typeof fetchActivityLegs>(),
}))
vi.mock('@/features/activitySocial/services/activitySocial', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/activitySocial/services/activitySocial')>()),
  fetchComments: vi.fn<typeof fetchComments>(),
}))
vi.mock('pinia', async (importOriginal) => ({
  ...(await importOriginal<typeof import('pinia')>()),
  storeToRefs: () => ({ isAuthenticated: ref(true) }),
}))
vi.mock('@/features/auth/stores/auth', () => ({ useAuthStore: () => ({}) }))
vi.mock('@/features/auth/composables/useCurrentUser', () => ({
  useCurrentUser: () => ({ data: ref(null) }),
}))

async function mountView(queryClient = new QueryClient()) {
  const wrapper = mount(ActivityDetailView, {
    global: { plugins: [i18n, [VueQueryPlugin, { queryClient }]] },
  })
  await flushPromises()
  return wrapper
}

describe('ActivityDetailView', () => {
  beforeEach(() => {
    vi.mocked(apiFetch).mockReset()
    vi.mocked(fetchActivityDetail).mockReset()
    vi.mocked(fetchActivityLegs).mockReset()
  })

  it.each(['1', 'abc'])(
    'shows the not-found state without a request when the id %s is not a UUID',
    async (id) => {
      route.params = { id }

      const wrapper = await mountView()

      expect(wrapper.text()).toContain(i18n.global.t('activities.notFound.title'))
      expect(apiFetch).not.toHaveBeenCalled()
    },
  )

  it('requests the legs once on a leg page, as the parent detail carries them', async () => {
    const parentId = activityUuid(1)
    const legId = activityUuid(2)
    const legs = [makeActivitySummary({ id: legId, parentActivityId: parentId })]
    vi.mocked(fetchActivityDetail).mockImplementation(async (id) => {
      const detail: ActivityDetail = {
        activity:
          id === legId
            ? makeActivity({ id: legId, parentActivityId: parentId })
            : makeActivity({ id: parentId, activityType: 'multisport' }),
        laps: [],
        sets: [],
        workoutSteps: [],
        legs: id === parentId ? legs : null,
        owner: null,
        originalFileFormat: null,
      }
      return detail
    })
    vi.mocked(fetchActivityLegs).mockResolvedValue(legs)
    route.params = { id: legId }

    await mountView()

    expect(fetchActivityLegs).not.toHaveBeenCalled()
  })
  describe('chart axis', () => {
    /** The streams answer: a heart rate over three samples, with the distance channel given. */
    function streams(distance: (number | null)[] | null) {
      return {
        offsets_ms: [0, 1000, 2000],
        latitude: null,
        longitude: null,
        elevation: null,
        heart_rate: [120, 130, 140],
        power: null,
        cadence: null,
        speed: null,
        pace: null,
        temperature: null,
        distance,
        heart_rate_zones: null,
      }
    }

    async function mountWithStreams(distance: (number | null)[] | null) {
      const id = activityUuid(1)
      vi.mocked(fetchActivityDetail).mockResolvedValue({
        activity: makeActivity({ id }),
        laps: [],
        sets: [],
        workoutSteps: [],
        legs: null,
        owner: null,
        originalFileFormat: null,
      })
      vi.mocked(apiFetch).mockImplementation((async (path: string) =>
        path.split('?')[0]?.endsWith('/streams') ? streams(distance) : []) as never)
      route.params = { id }
      return mountView()
    }

    beforeEach(() => {
      localStorage.clear()
    })

    it('offers distance and time when the streams carry a distance', async () => {
      const wrapper = await mountWithStreams([0, 5, 10])

      const basis = wrapper.find('[data-testid="chart-basis"]')
      expect(basis.exists()).toBe(true)
      expect(basis.text()).toContain(i18n.global.t('activities.streams.basisDistance'))
      expect(basis.text()).toContain(i18n.global.t('activities.streams.basisTime'))
    })

    it('charts against time with no switch when the streams carry no distance', async () => {
      const wrapper = await mountWithStreams(null)

      expect(wrapper.text()).toContain(i18n.global.t('activities.streams.heartRate'))
      expect(wrapper.find('[data-testid="chart-basis"]').exists()).toBe(false)
    })
  })

  describe('split selection', () => {
    async function mountWithRoute(queryClient = new QueryClient()) {
      const id = activityUuid(1)
      vi.mocked(fetchActivityDetail).mockResolvedValue({
        activity: makeActivity({ id }),
        laps: [],
        sets: [],
        workoutSteps: [],
        legs: null,
        owner: null,
        originalFileFormat: null,
      })
      vi.mocked(apiFetch).mockImplementation((async (path: string) =>
        path.split('?')[0]?.endsWith('/streams')
          ? {
              offsets_ms: [0, 900_000, 1_800_000],
              latitude: [38.7, 38.71, 38.72],
              longitude: [-9.1, -9.1, -9.1],
              elevation: [100, 120, 140],
              heart_rate: [120, 140, 160],
              power: null,
              cadence: null,
              speed: [3, 3.2, 3.4],
              pace: [0.333, 0.3125, 0.294],
              temperature: null,
              distance: [0, 1500, 3000],
              heart_rate_zones: null,
            }
          : []) as never)
      route.params = { id }
      return mountView(queryClient)
    }

    beforeEach(() => {
      localStorage.clear()
    })

    it('tracks the selected split by identity even when splits share a sample index', async () => {
      const wrapper = await mountWithRoute()
      const charts = wrapper.findAllComponents(ActivityStreamChart)
      const splitsChart = charts.find((chart) => chart.props('render')?.kind === 'bar')
      expect(splitsChart).toBeDefined()
      const gallery = wrapper.findComponent(ActivityGallery)

      splitsChart!.vm.$emit('select-index', 2)
      await nextTick()

      expect(splitsChart!.props('selectedIndex')).toBe(2)
      expect(gallery.props('selectedSplitNumber')).toBe(3)
      expect(gallery.props('selectedIndex')).toBe(2)

      gallery.vm.$emit('select-split', 1)
      await nextTick()

      expect(splitsChart!.props('selectedIndex')).toBe(0)
      expect(gallery.props('selectedSplitNumber')).toBe(1)

      gallery.vm.$emit('select-index', 2)
      await nextTick()

      expect(splitsChart!.props('selectedIndex')).toBeNull()
      expect(gallery.props('selectedSplitNumber')).toBeNull()
    })

    it('seeks the replay playhead from chart scrubbing and syncs charts/split from the playhead', async () => {
      const wrapper = await mountWithRoute()
      await flushPromises()
      await nextTick()
      await vi.waitFor(() =>
        expect(wrapper.find('[data-testid="activity-replay"]').exists()).toBe(true),
      )
      const replay = wrapper.find('[data-testid="activity-replay"]')
      const range = replay.find('input[type="range"]')
      await range.setValue('1200000')
      await flushPromises()
      await nextTick()

      const charts = wrapper.findAllComponents(ActivityStreamChart)
      const splitsChart = charts.find((chart) => chart.props('render')?.kind === 'bar')
      const elevationChart = charts.find(
        (chart) => chart.props('title') === i18n.global.t('activities.streams.elevation'),
      )
      const gallery = wrapper.findComponent(ActivityGallery)

      expect(splitsChart!.props('selectedIndex')).toBe(1)
      expect(elevationChart!.props('selectedX')).toBeCloseTo(2, 6)
      expect(gallery.props('selectedSplitNumber')).toBe(2)
      expect(replay.text()).toContain('20:00')

      elevationChart!.vm.$emit('select-x', 3)
      await flushPromises()
      await nextTick()

      expect(replay.text()).toContain('30:00')
      expect(elevationChart!.props('selectedX')).toBeCloseTo(3, 6)
      expect(splitsChart!.props('selectedIndex')).toBeNull()
    })

    it('keeps replay progress when activity metadata updates with unchanged route content', async () => {
      const queryClient = new QueryClient()
      const wrapper = await mountWithRoute(queryClient)
      await flushPromises()
      await nextTick()
      await vi.waitFor(() =>
        expect(wrapper.find('[data-testid="activity-replay"]').exists()).toBe(true),
      )
      const replay = wrapper.find('[data-testid="activity-replay"]')
      await replay.find('input[type="range"]').setValue('1200000')
      await flushPromises()
      await nextTick()

      const charts = wrapper.findAllComponents(ActivityStreamChart)
      const elevationChart = charts.find(
        (chart) => chart.props('title') === i18n.global.t('activities.streams.elevation'),
      )
      const gallery = wrapper.findComponent(ActivityGallery)
      expect(elevationChart!.props('selectedX')).toBeCloseTo(2, 6)
      expect(gallery.props('selectedSplitNumber')).toBe(2)
      expect(gallery.props('selectedIndex')).toBe(1)

      const detailKey = queryKeys.activities.detail(activityUuid(1))
      queryClient.setQueryData<Activity>(detailKey, (activity) =>
        activity ? { ...activity, name: 'Evening run' } : activity,
      )
      await flushPromises()
      await nextTick()

      expect(replay.text()).toContain('20:00')
      expect(elevationChart!.props('selectedX')).toBeCloseTo(2, 6)
      expect(gallery.props('selectedSplitNumber')).toBe(2)
      expect(gallery.props('selectedIndex')).toBe(1)
    })

    it('resets replay engagement when the map is hidden so hover selection drives the chart after remount', async () => {
      const queryClient = new QueryClient()
      const wrapper = await mountWithRoute(queryClient)
      await flushPromises()
      await nextTick()
      await vi.waitFor(() =>
        expect(wrapper.find('[data-testid="activity-replay"]').exists()).toBe(true),
      )
      await wrapper.find('[data-testid="activity-replay"] input[type="range"]').setValue('1200000')
      await flushPromises()
      await nextTick()

      const detailKey = queryKeys.activities.detail(activityUuid(1))
      queryClient.setQueryData<Activity>(detailKey, (activity) =>
        activity ? { ...activity, privacy: { ...activity.privacy, hideMap: true } } : activity,
      )
      await flushPromises()
      await nextTick()
      expect(wrapper.find('[data-testid="activity-replay"]').exists()).toBe(false)

      queryClient.setQueryData<Activity>(detailKey, (activity) =>
        activity ? { ...activity, privacy: { ...activity.privacy, hideMap: false } } : activity,
      )
      await flushPromises()
      await nextTick()
      await vi.waitFor(() =>
        expect(wrapper.find('[data-testid="activity-replay"]').exists()).toBe(true),
      )

      const elevationChart = wrapper
        .findAllComponents(ActivityStreamChart)
        .find((chart) => chart.props('title') === i18n.global.t('activities.streams.elevation'))
      const gallery = wrapper.findComponent(ActivityGallery)
      gallery.vm.$emit('select-index', 1)
      await flushPromises()
      await nextTick()

      expect(wrapper.find('[data-testid="activity-replay"]').text()).toContain('00:00')
      expect(elevationChart!.props('selectedX')).toBeCloseTo(1.5, 6)
    })

    it('seeks the replay playhead only when a hovered map route sample is clicked', async () => {
      const wrapper = await mountWithRoute()
      await flushPromises()
      await nextTick()
      await vi.waitFor(() =>
        expect(wrapper.find('[data-testid="activity-replay"]').exists()).toBe(true),
      )
      const replay = wrapper.find('[data-testid="activity-replay"]')
      await replay.find('input[type="range"]').setValue('1200000')
      await flushPromises()
      await nextTick()

      const charts = wrapper.findAllComponents(ActivityStreamChart)
      const splitsChart = charts.find((chart) => chart.props('render')?.kind === 'bar')
      const elevationChart = charts.find(
        (chart) => chart.props('title') === i18n.global.t('activities.streams.elevation'),
      )
      const gallery = wrapper.findComponent(ActivityGallery)

      gallery.vm.$emit('select-index', 1)
      await flushPromises()
      await nextTick()

      expect(replay.text()).toContain('20:00')
      expect(gallery.props('selectedIndex')).toBe(1)
      expect(gallery.props('selectedSplitNumber')).toBeNull()
      expect(splitsChart!.props('selectedIndex')).toBeNull()
      expect(elevationChart!.props('selectedX')).toBeCloseTo(2, 6)

      gallery.vm.$emit('activate-index', 1)
      await flushPromises()
      await nextTick()

      expect(replay.text()).toContain('15:00')
      expect(gallery.props('selectedIndex')).toBe(1)
      expect(gallery.props('selectedSplitNumber')).toBeNull()
      expect(splitsChart!.props('selectedIndex')).toBeNull()
      expect(elevationChart!.props('selectedX')).toBeCloseTo(1.5, 6)
    })

    it('does not engage replay when hovering a map route sample', async () => {
      const wrapper = await mountWithRoute()
      await flushPromises()
      await nextTick()
      await vi.waitFor(() =>
        expect(wrapper.find('[data-testid="activity-replay"]').exists()).toBe(true),
      )
      const replay = wrapper.find('[data-testid="activity-replay"]')
      const charts = wrapper.findAllComponents(ActivityStreamChart)
      const elevationChart = charts.find(
        (chart) => chart.props('title') === i18n.global.t('activities.streams.elevation'),
      )
      const gallery = wrapper.findComponent(ActivityGallery)

      gallery.vm.$emit('select-index', 1)
      await flushPromises()
      await nextTick()

      expect(replay.text()).toContain('00:00')
      expect(gallery.props('selectedIndex')).toBe(1)
      expect(elevationChart!.props('selectedX')).toBeCloseTo(1.5, 6)
    })

    it.each(['distance', 'time'] as const)(
      'places the elevation crosshair at the selected split on the %s basis',
      async (basis) => {
        if (basis === 'time') {
          localStorage.setItem('stride:activityChartBasis', JSON.stringify('time'))
        }
        const wrapper = await mountWithRoute()
        const charts = wrapper.findAllComponents(ActivityStreamChart)
        const splitsChart = charts.find((chart) => chart.props('render')?.kind === 'bar')
        const elevationChart = charts.find(
          (chart) => chart.props('title') === i18n.global.t('activities.streams.elevation'),
        )
        expect(splitsChart).toBeDefined()
        expect(elevationChart).toBeDefined()

        splitsChart!.vm.$emit('select-index', 0)
        await nextTick()

        expect(elevationChart!.props('selectedX')).toBeCloseTo(basis === 'distance' ? 1 : 10, 6)
      },
    )
  })

  describe('social', () => {
    const social = {
      likeCount: 1,
      commentCount: 2,
      viewerLikeId: null,
      isLikeListVisible: false,
      recentLikers: [],
    }

    async function mountWithSocial(value: typeof social | null) {
      const id = activityUuid(1)
      vi.mocked(fetchActivityDetail).mockResolvedValue({
        activity: makeActivity({ id, social: value }),
        laps: [],
        sets: [],
        workoutSteps: [],
        legs: null,
        owner: null,
        originalFileFormat: null,
      })
      vi.mocked(fetchComments).mockResolvedValue({ items: [], nextCursor: null, users: new Map() })
      route.params = { id }
      return mountView()
    }

    beforeEach(() => {
      route.hash = ''
    })

    afterEach(() => {
      document.body.innerHTML = ''
    })

    it('shows the social bar without inline comments when the viewer gets social data', async () => {
      const wrapper = await mountWithSocial(social)

      expect(wrapper.find('[data-testid="activity-social-bar"]').exists()).toBe(true)
      expect(wrapper.find('#comments').exists()).toBe(false)
      expect(fetchComments).not.toHaveBeenCalled()
    })

    it('opens the comments dialog when reached through a #comments link', async () => {
      route.hash = '#comments'

      await mountWithSocial(social)
      await flushPromises()

      expect(
        document.body
          .querySelector('[role="dialog"] [role="tab"][aria-selected="true"]')
          ?.textContent?.trim(),
      ).toBe(i18n.global.t('activities.social.dialog.commentsTab', { count: 2 }))
    })

    it('shows no social bar when the viewer gets no social data', async () => {
      const wrapper = await mountWithSocial(null)

      expect(wrapper.find('[data-testid="activity-social-bar"]').exists()).toBe(false)
    })
  })
})
