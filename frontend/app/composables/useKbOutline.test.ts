import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { computed, ref, reactive, nextTick, toValue, watch, type Ref } from 'vue'
import type { KbSpaceDetail } from '#shared/utils/kb-spaces'
import type { KbNavNode, KbSpaceTree, Outline } from '#shared/utils/kb-outline'
import {
  spaceInContext,
  spaceSlugOf,
  useKbOutline,
  useSpaceDetail,
  useSpaceNavigation,
} from './useKbOutline'
import { createTestI18n } from '~~/test/i18n'

// The composable runs outside a component here, so `useI18n` answers the
// app's English messages directly.
vi.mock('vue-i18n', async importOriginal => ({
  ...await importOriginal<typeof import('vue-i18n')>(),
  useI18n: () => createTestI18n().global,
}))

/**
 * The space in context and the write side of the navigation composable.
 *
 * Every move replaces the whole tree and names the tree it replaces, so two of
 * them in flight at once would have the second refused against a tree the first
 * has not stored yet. This pins that the composable never puts two in the air,
 * that each write names the tree the field actually holds, and that a refusal
 * leaves the reader looking at Drupal's answer rather than at a guess.
 *
 * The composable reaches for Nuxt's auto-imports, which are globals at runtime;
 * they are stubbed here with the smallest thing that behaves like them.
 */

const SPACE_ID = 'space-uuid'

/** Drupal's tree for an outline. */
function nav(outline: Outline): KbNavNode[] {
  return outline.map(node => ({
    id: node.id,
    title: node.id,
    path: `/general/${node.id}`,
    draft: false,
    children: nav(node.children ?? []),
  }))
}

/** A space holding one page, `/general/a`. */
const general: KbSpaceDetail = {
  id: SPACE_ID,
  name: 'General',
  internalId: 7,
  slug: 'general',
  description: '',
  readAccess: 'members_only',
  moderation: true,
  agentReview: true,
  pageCount: 1,
  outline: [{ id: 'a' }],
  tree: nav([{ id: 'a' }]),
  managers: [],
  members: [],
  viewers: [],
}

/**
 * Stubs the Nuxt globals over the space reads.
 *
 * @param route The route the reader is on: the router's and the page's.
 * @param answers The space read per slug; any other slug answers an error.
 */
function stubNavigation(
  route: { name: string, path: string },
  answers: Record<string, KbSpaceDetail> = {},
) {
  const states = new Map<string, Ref<unknown>>()
  const fetched: string[] = []
  const refreshed: string[] = []
  const current = reactive({ ...route })
  const routerRoute = reactive({ ...route })

  vi.stubGlobal('computed', computed)
  vi.stubGlobal('toValue', toValue)
  vi.stubGlobal('watch', watch)
  vi.stubGlobal('useRoute', () => current)
  vi.stubGlobal('useRouter', () => ({ currentRoute: computed(() => routerRoute) }))
  vi.stubGlobal('useState', (key: string, init: () => unknown) => {
    if (!states.has(key)) states.set(key, ref(init()))
    return states.get(key)!
  })
  vi.stubGlobal('SHARED_READ', {})
  vi.stubGlobal('useRequestFetch', () => (url: string) => {
    fetched.push(url)
    const answer = answers[decodeURIComponent(url.replace('/api/spaces/', ''))]
    return answer ? Promise.resolve(answer) : Promise.reject(Object.assign(new Error('404'), { statusCode: 404 }))
  })
  vi.stubGlobal('useAsyncData', (key: () => string, _handler: unknown, options: { enabled: () => boolean }) => {
    const slug = computed(() => key().replace('okb-space-', ''))
    const data = computed(() => {
      if (!options.enabled()) return null
      fetched.push(`/api/spaces/${slug.value}`)
      return answers[slug.value] ?? null
    })
    const status = computed(() => (options.enabled() ? 'success' : 'idle'))
    return { data, status, refresh: async (opts: { dedupe?: string }) => { refreshed.push(`${key()} ${opts.dedupe}`) } }
  })
  vi.stubGlobal('useSpaces', () => ({ spaces: ref([{ ...general, canManage: true, canWrite: true }]) }))
  vi.stubGlobal('useToast', () => ({ add: () => {} }))
  return {
    fetched,
    refreshed,
    route: current,
    routerRoute,
    pageSpace: (value: { path: string, slug: string | null }) => {
      states.set('okb-page-space', ref(value))
    },
  }
}

/**
 * Stubs the Nuxt globals over one space of the given tree.
 *
 * @param outline The tree the field holds.
 * @param rendered The tree Drupal answers, every page placed.
 */
function stubNuxt(outline: Outline, rendered: Outline = outline) {
  return stubNavigation(
    { name: 'slug', path: '/general' },
    { general: { ...general, pageCount: 0, outline, tree: nav(rendered) } },
  )
}

/** A `csrfFetch` that answers writes only when the test says so. */
function deferredFetch() {
  const calls: Array<{ outline: Outline, expect: Outline, resolve: (value: Outline) => void }> = []
  type WriteInit = { body: { outline: Outline, expect: Outline } }
  vi.stubGlobal('csrfFetch', (_url: string, init: WriteInit) =>
    new Promise<{ outline: Outline }>((resolve) => {
      calls.push({
        outline: init.body.outline,
        expect: init.body.expect,
        resolve: stored => resolve({ outline: stored }),
      })
    }))
  return calls
}

describe('useKbOutline moves', () => {
  beforeEach(() => {
    vi.stubGlobal('console', { ...console, error: () => {} })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('sends one write at a time, in the order the moves were made', async () => {
    // Two drags in a row are one gesture to the person doing them. The second
    // must reach Drupal after the first has landed, or the first overwrites it.
    stubNuxt([{ id: 'a' }, { id: 'b' }, { id: 'c' }])
    const calls = deferredFetch()
    const { trees, move } = useKbOutline()

    const space = () => trees.value[0] as KbSpaceTree
    // b under a, then c under b — the three-level tree, dragged at speed.
    const first = move(space(), 'b', { parentId: 'a', index: 0 })
    await nextTick()
    const second = move(space(), 'c', { parentId: 'b', index: 0 })
    await nextTick()

    expect(calls).toHaveLength(1)
    expect(calls[0]!.outline).toEqual([
      { id: 'a', children: [{ id: 'b', children: [] }] }, { id: 'c', children: [] },
    ])

    calls[0]!.resolve(calls[0]!.outline)
    await first
    expect(calls).toHaveLength(2)
    expect(calls[1]!.outline).toEqual([
      { id: 'a', children: [{ id: 'b', children: [{ id: 'c', children: [] }] }] },
    ])
    // The second write names what the first one left behind, so the pair is
    // one chain rather than two writers racing.
    expect(calls[1]!.expect).toEqual(calls[0]!.outline)

    calls[1]!.resolve(calls[1]!.outline)
    await second
    // Both moves are shown, and the tree the caller sees is the one stored.
    expect(space().outline).toEqual(calls[1]!.outline)
  })

  it('shows a move before its write leaves', async () => {
    // The optimistic paint is what makes a drag feel like moving a thing.
    stubNuxt([{ id: 'a' }, { id: 'b' }])
    deferredFetch()
    const { trees, move } = useKbOutline()

    void move(trees.value[0] as KbSpaceTree, 'b', { parentId: 'a', index: 0 })
    await nextTick()
    expect((trees.value[0] as KbSpaceTree).outline).toEqual([
      { id: 'a', children: [{ id: 'b', children: [] }] },
    ])
  })

  it('puts the tree back and re-reads the tree when a write is refused', async () => {
    // A refused drag may have lost a race, so the pre-drag tree is itself out
    // of date: the optimistic paint goes and Drupal's answer is fetched.
    const { refreshed } = stubNuxt([{ id: 'a' }, { id: 'b' }])
    vi.stubGlobal('csrfFetch', () => Promise.reject(new Error('403')))
    const { trees, move } = useKbOutline()

    await move(trees.value[0] as KbSpaceTree, 'b', { parentId: 'a', index: 0 })
    await nextTick()
    expect((trees.value[0] as KbSpaceTree).outline).toEqual([
      { id: 'a', children: [] }, { id: 'b', children: [] },
    ])
    expect(refreshed).toEqual(['okb-space-general cancel'])
  })

  it('names the tree the field holds, not the one Drupal drew', async () => {
    // Drupal appends pages the stored tree never named. Claiming the rendered
    // tree as the stored one would be refused as stale on every drag.
    stubNuxt([{ id: 'b', children: [] }], [{ id: 'b' }, { id: 'a' }])
    const calls = deferredFetch()
    const { trees, move } = useKbOutline()

    const space = trees.value[0] as KbSpaceTree
    expect(space.outline).toEqual([{ id: 'b', children: [] }, { id: 'a', children: [] }])
    void move(space, 'a', { parentId: 'b', index: 0 })
    await nextTick()

    expect(calls[0]!.expect).toEqual([{ id: 'b', children: [] }])
    expect(calls[0]!.outline).toEqual([{ id: 'b', children: [{ id: 'a', children: [] }] }])
  })
})

describe('the space of a route', () => {
  it('is the first path segment', () => {
    expect(spaceSlugOf({ name: 'slug', path: '/general/a/b' }, null)).toBe('general')
    expect(spaceSlugOf({ name: 'slug', path: '/general' }, null)).toBe('general')
  })

  it('is the space of its members screen', () => {
    expect(spaceSlugOf({ name: 'space-members', path: '/general/-/members' }, null, [{ slug: 'other' }])).toBe('general')
  })

  it('is the space the page named for this path', () => {
    const named = { path: '/hand-set', slug: 'general' }
    expect(spaceSlugOf({ name: 'slug', path: '/hand-set' }, named)).toBe('general')
    expect(spaceSlugOf({ name: 'slug', path: '/hand-set' }, { path: '/hand-set', slug: null })).toBeNull()
  })

  it('ignores what a page named for another path', () => {
    expect(spaceSlugOf({ name: 'slug', path: '/other/b' }, { path: '/hand-set', slug: 'general' })).toBe('other')
  })

  it('is none for a first segment no listed space has', () => {
    expect(spaceSlugOf({ name: 'slug', path: '/user/2' }, null, [{ slug: 'general' }])).toBeNull()
    expect(spaceSlugOf({ name: 'slug', path: '/general/a' }, null, [{ slug: 'general' }])).toBe('general')
  })

  it('keeps the named space for pages under the same unlisted prefix', () => {
    const listed = [{ slug: 'lupus-decoupled-docs' }]
    const named = { path: '/lupus-decoupled/drupal', slug: 'lupus-decoupled-docs' }
    expect(spaceSlugOf({ name: 'slug', path: '/lupus-decoupled/drupal/blocks' }, named, listed)).toBe('lupus-decoupled-docs')
    expect(spaceSlugOf({ name: 'slug', path: '/user/2' }, named, listed)).toBeNull()
    expect(spaceSlugOf({ name: 'slug', path: '/lupus-decoupled-docs' }, named, listed)).toBe('lupus-decoupled-docs')
    expect(spaceSlugOf({ name: 'slug', path: '/lupus-decoupled/x' }, { path: '/lupus-decoupled/x', slug: 'other' }, listed)).toBe('other')
  })

  it('is none off the page route', () => {
    expect(spaceSlugOf({ name: 'index', path: '/' }, null)).toBeNull()
    expect(spaceSlugOf({ name: 'search', path: '/search' }, null)).toBeNull()
  })
})

describe('the space in context', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('is the space read of the route', () => {
    expect(spaceInContext('general', general, 'success', null)).toBe(general)
  })

  it('keeps the space shown last while the next one loads', () => {
    expect(spaceInContext('other', null, 'pending', general)).toBe(general)
  })

  it('is none for a path of no readable space', () => {
    expect(spaceInContext('nope', null, 'success', general)).toBeNull()
    expect(spaceInContext('nope', null, 'error', general)).toBeNull()
  })

  it('is none off the page route', () => {
    expect(spaceInContext(null, null, 'idle', general)).toBeNull()
  })

  it('reads the space of a page route by its slug, and nothing off it', async () => {
    const { fetched, routerRoute: route } = stubNavigation({ name: 'slug', path: '/general/a' }, { general })
    const { space } = useSpaceNavigation()
    expect(space.value?.slug).toBe('general')
    expect(fetched).toEqual(['/api/spaces/general'])

    route.name = 'index'
    route.path = '/'
    await nextTick()
    expect(space.value).toBeNull()
    expect(fetched).toEqual(['/api/spaces/general'])
  })

  it('reads the space a page named, not its first segment', () => {
    const { fetched, pageSpace } = stubNavigation({ name: 'slug', path: '/hand-set' }, { general })
    pageSpace({ path: '/hand-set', slug: 'general' })
    const { space } = useSpaceNavigation()
    expect(space.value?.slug).toBe('general')
    expect(fetched).toEqual(['/api/spaces/general'])
  })

  it('takes the drag access from the space list', () => {
    stubNavigation({ name: 'slug', path: '/general' }, { general })
    const { trees } = useKbOutline()
    expect(trees.value[0]!.canRestructure).toBe(true)
  })
})

describe('useSpaceDetail fetcher', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  /**
   * Runs the space read's handler against a fetch with the given outcome.
   *
   * @param outcome The space answered, or the status code the fetch fails with.
   */
  function fetchSpace(outcome: KbSpaceDetail | number): Promise<KbSpaceDetail | null> {
    let handler: () => Promise<KbSpaceDetail | null> = () => Promise.reject(new Error('no handler'))
    vi.stubGlobal('toValue', toValue)
    vi.stubGlobal('SHARED_READ', {})
    vi.stubGlobal('useRequestFetch', () => (url: string) => {
      expect(url).toBe('/api/spaces/general')
      return typeof outcome === 'number'
        ? Promise.reject(Object.assign(new Error(String(outcome)), { statusCode: outcome }))
        : Promise.resolve(outcome)
    })
    vi.stubGlobal('useAsyncData', (_key: unknown, fetcher: typeof handler) => {
      handler = fetcher
      return {}
    })
    useSpaceDetail('general')
    return handler()
  }

  it('answers the space read', async () => {
    await expect(fetchSpace(general)).resolves.toEqual(general)
  })

  it('answers no space for a 404', async () => {
    await expect(fetchSpace(404)).resolves.toBeNull()
  })

  it('rethrows a 500', async () => {
    await expect(fetchSpace(500)).rejects.toMatchObject({ statusCode: 500 })
  })
})
