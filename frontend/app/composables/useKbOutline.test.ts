import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { computed, ref, reactive, nextTick, type Ref } from 'vue'
import type {
  KbNavNode,
  KbSpaceNavigation,
  KbSpaceTree,
  Outline,
} from '#shared/utils/kb-outline'
import {
  loadSpaceNavigation,
  refreshSpaceNavigation,
  useKbOutline,
  useSpaceNavigation,
  type LoadedNavigation,
} from './useKbOutline'

/**
 * The write side of the navigation composable.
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
    path: `/kb/${node.id}`,
    draft: false,
    children: nav(node.children ?? []),
  }))
}

/** A space holding one page, `/kb/a`. */
const general: KbSpaceNavigation = {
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
}

/**
 * Stubs the Nuxt globals over one space.
 *
 * @param outline The tree the field holds.
 * @param rendered The tree Drupal answers, every page placed.
 */
function stubNuxt(outline: Outline, rendered: Outline = outline) {
  const space: KbSpaceNavigation = {
    id: SPACE_ID,
    name: 'General',
    internalId: 7,
    slug: 'general',
    description: '',
    readAccess: 'members_only',
    moderation: true,
    agentReview: true,
    pageCount: 0,
    outline,
    tree: nav(rendered),
    canManage: true,
    canWrite: true,
  }
  return stubNavigation(
    { name: 'slug', path: '/general' },
    { path: '/general', space },
    { '/general': space },
  )
}

/**
 * Stubs the Nuxt globals the space navigation reads.
 *
 * @param route The route the reader is on: the router's and the page's.
 * @param loaded The tree already loaded, and the path it was asked for.
 * @param answers Drupal's space per asked path; any other path answers none.
 */
function stubNavigation(
  route: { name: string, path: string },
  loaded: LoadedNavigation | null,
  answers: Record<string, KbSpaceNavigation> = {},
) {
  const states = new Map<string, Ref<unknown>>()
  const questions: string[] = []
  const current = reactive({ ...route })
  const routerRoute = reactive({ ...route })
  states.set('okb-space-outline', ref(loaded))

  vi.stubGlobal('computed', computed)
  vi.stubGlobal('useRoute', () => current)
  vi.stubGlobal('useRouter', () => ({ currentRoute: { value: routerRoute } }))
  vi.stubGlobal('useState', (key: string, init: () => unknown) => {
    if (!states.has(key)) states.set(key, ref(init()))
    return states.get(key)!
  })
  vi.stubGlobal('useRequestFetch', () => (_url: string, init: { query: { outline: string } }) => {
    questions.push(init.query.outline)
    const answer = answers[init.query.outline]
    return Promise.resolve(answer ? [answer] : [])
  })
  vi.stubGlobal('useToast', () => ({ add: () => {} }))
  return {
    questions,
    route: current,
    routerRoute,
    loaded: () => states.get('okb-space-outline')!.value as LoadedNavigation | null,
    pending: (path: string | null) => setPending(states, path),
  }
}

/**
 * Sets the question in flight.
 *
 * @param states The stubbed `useState` store.
 * @param path The asked path, or null for none.
 */
function setPending(states: Map<string, Ref<unknown>>, path: string | null): void {
  const pending = states.get('okb-space-outline-pending') ?? ref(null)
  pending.value = path
  states.set('okb-space-outline-pending', pending)
}

/**
 * A `useRequestFetch` that answers each question only when the test says so.
 *
 * @param answers Drupal's space per asked path; any other path answers none.
 */
function deferredSpaceFetch(answers: Record<string, KbSpaceNavigation>) {
  const resolvers = new Map<string, () => void>()
  vi.stubGlobal('useRequestFetch', () => (_url: string, init: { query: { outline: string } }) =>
    new Promise((resolve) => {
      const question = init.query.outline
      const answer = answers[question]
      resolvers.set(question, () => resolve(answer ? [answer] : []))
    }))
  return resolvers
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
    const { questions } = stubNuxt([{ id: 'a' }, { id: 'b' }])
    vi.stubGlobal('csrfFetch', () => Promise.reject(new Error('403')))
    const { trees, move } = useKbOutline()

    await move(trees.value[0] as KbSpaceTree, 'b', { parentId: 'a', index: 0 })
    await nextTick()
    expect((trees.value[0] as KbSpaceTree).outline).toEqual([
      { id: 'a', children: [] }, { id: 'b', children: [] },
    ])
    expect(questions).toEqual(['/general'])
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

describe('the space in context', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('has no space in context for a page the loaded tree does not hold', () => {
    stubNavigation(
      { name: 'slug', path: '/other/page' },
      { path: '/general', space: general },
    )
    const { space } = useSpaceNavigation()
    expect(space.value).toBeNull()
  })

  it('keeps the loaded space while the next one loads', () => {
    const { pending } = stubNavigation(
      { name: 'slug', path: '/other/page' },
      { path: '/general', space: general },
    )
    pending('/other/page')
    const { space } = useSpaceNavigation()
    expect(space.value?.slug).toBe('general')
  })

  it('has the loaded space in context on its pages', async () => {
    const { route } = stubNavigation(
      { name: 'slug', path: '/general' },
      { path: '/general', space: general },
    )
    const { space } = useSpaceNavigation()
    expect(space.value?.slug).toBe('general')

    route.path = '/kb/a'
    await nextTick()
    expect(space.value?.slug).toBe('general')
  })

  it('has no space in context off the page route, and keeps the tree', () => {
    stubNavigation({ name: 'index', path: '/' }, { path: '/general', space: general })
    const { space, loaded } = useSpaceNavigation()
    expect(space.value).toBeNull()
    expect(loaded.value?.space?.slug).toBe('general')
  })

  it('re-reads by the space path after a top-level delete', async () => {
    // Deleting the page the reader entered on drops its alias. The page's own
    // route stays on the deleted path; the router is on the parent.
    const { questions, routerRoute, loaded } = stubNavigation(
      { name: 'slug', path: '/kb/a' },
      { path: '/kb/a', space: general },
      { '/general': { ...general, tree: [] } },
    )
    routerRoute.path = '/general'
    await refreshSpaceNavigation()
    expect(questions).toEqual(['/general'])
    expect(loaded()?.space?.slug).toBe('general')
    expect(loaded()?.path).toBe('/general')
  })

  it('keeps the tree after a delete, the router on a parent page', async () => {
    const tree = nav([{ id: 'p', children: [{ id: 'c' }] }])
    const { questions, routerRoute, loaded } = stubNavigation(
      { name: 'slug', path: '/kb/c' },
      { path: '/kb/c', space: { ...general, tree } },
      { '/general': { ...general, tree: nav([{ id: 'p' }]) } },
    )
    routerRoute.path = '/kb/p'
    await refreshSpaceNavigation()
    expect(questions).toEqual(['/general'])
    expect(loaded()?.space?.tree.map(node => node.path)).toEqual(['/kb/p'])
  })

  it('keeps the tree when a renamed page answers no space', async () => {
    // The router stays on the old alias until the reseat lands; the old alias
    // answers no space.
    const { questions, routerRoute, loaded } = stubNavigation(
      { name: 'slug', path: '/kb/a' },
      { path: '/general', space: general },
      { '/general': { ...general, tree: [] } },
    )
    routerRoute.path = '/kb/a'
    await refreshSpaceNavigation()
    expect(questions).toEqual(['/general', '/kb/a'])
    expect(loaded()?.space?.slug).toBe('general')
  })

  it('loads the space of the route when the page left the loaded space', async () => {
    const other = { ...general, id: 'other-uuid', slug: 'other', tree: nav([{ id: 'a' }]) }
    const { questions, loaded } = stubNavigation(
      { name: 'slug', path: '/kb/a' },
      { path: '/general', space: general },
      { '/general': { ...general, tree: [] }, '/kb/a': other },
    )
    await refreshSpaceNavigation()
    expect(questions).toEqual(['/general', '/kb/a'])
    expect(loaded()?.space?.slug).toBe('other')
  })

  it('keeps only the newest answer', async () => {
    const other = { ...general, slug: 'other' }
    const { loaded } = stubNavigation({ name: 'slug', path: '/x' }, null)
    const resolvers = deferredSpaceFetch({ '/general': general, '/other': other })
    const first = loadSpaceNavigation('/general')
    const second = loadSpaceNavigation('/other')
    resolvers.get('/other')!()
    await second
    resolvers.get('/general')!()
    await first
    expect(loaded()?.space?.slug).toBe('other')
  })

  it('drops a switch in flight on a return to the loaded space', async () => {
    // A→B→A before B answers: B's late answer must not replace A.
    const other = { ...general, slug: 'other', tree: nav([{ id: 'b' }]) }
    const { loaded } = stubNavigation(
      { name: 'slug', path: '/kb/a' },
      { path: '/general', space: general },
    )
    const resolvers = deferredSpaceFetch({ '/other': other })
    const toOther = loadSpaceNavigation('/other')
    await loadSpaceNavigation('/kb/a')
    resolvers.get('/other')!()
    await toOther
    expect(loaded()?.space?.slug).toBe('general')
  })

  it('keeps a re-read in flight across a page change inside the space', async () => {
    const updated = { ...general, tree: nav([{ id: 'a' }, { id: 'b' }]) }
    const { loaded } = stubNavigation(
      { name: 'slug', path: '/kb/a' },
      { path: '/general', space: general },
    )
    const resolvers = deferredSpaceFetch({ '/general': updated })
    const reRead = refreshSpaceNavigation()
    await loadSpaceNavigation('/kb/a')
    resolvers.get('/general')!()
    await reRead
    expect(loaded()?.space?.tree.map(node => node.path)).toEqual(['/kb/a', '/kb/b'])
  })

  it('drops the tree when the space path answers no space', async () => {
    const { questions, routerRoute, loaded } = stubNavigation(
      { name: 'slug', path: '/kb/a' },
      { path: '/general', space: general },
    )
    routerRoute.path = '/'
    routerRoute.name = 'index'
    await refreshSpaceNavigation()
    expect(questions).toEqual(['/general'])
    expect(loaded()?.space).toBeNull()
  })
})

describe('the space-navigation middleware', () => {
  afterEach(() => vi.unstubAllGlobals())

  /** The middleware, with `defineNuxtRouteMiddleware` stubbed. */
  async function importMiddleware() {
    vi.stubGlobal('defineNuxtRouteMiddleware', (handler: unknown) => handler)
    vi.resetModules()
    const module = await import('../middleware/space-navigation.global')
    return module.default as unknown as (to: { name: string, path: string }) => Promise<void>
  }

  it('does not load a path the loaded space covers', async () => {
    const { questions } = stubNavigation(
      { name: 'slug', path: '/kb/a' },
      { path: '/general', space: general },
    )
    await (await importMiddleware())({ name: 'slug', path: '/kb/a' })
    expect(questions).toEqual([])
  })

  it('loads a path the loaded space does not cover, once', async () => {
    const { questions } = stubNavigation(
      { name: 'slug', path: '/kb/a' },
      { path: '/general', space: general },
    )
    const run = await importMiddleware()
    await run({ name: 'slug', path: '/other/b' })
    expect(questions).toEqual(['/other/b'])
  })

  it('does not load off the page route', async () => {
    const { questions } = stubNavigation({ name: 'index', path: '/' }, null)
    await (await importMiddleware())({ name: 'index', path: '/' })
    expect(questions).toEqual([])
  })
})
