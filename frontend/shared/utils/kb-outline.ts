/**
 * The per-space page tree: its wire shape, its rendering, and the pure moves
 * the drag UI performs on it.
 *
 * Structure lives on the space (its `outline` field), not on pages — a
 * nested ordered array of page UUIDs where sibling order *is* array order.
 * So a drag is one write of one field: no node save, no per-page
 * invalidation, no search re-tracking, and nothing that a moderation state
 * could hold back.
 */
import type { KbPageListItem, KbSpace, KbSpaceDetail, KbSpaceSummary } from './kb-spaces'

/** One entry of the stored tree. `children` is omitted when there are none. */
export interface OutlineNode {
  id: string
  children?: OutlineNode[]
}

/** A space's whole tree, as stored in the space's `outline` field. */
export type Outline = OutlineNode[]

/** An outline node resolved against the page list, ready to render. */
export interface KbTreeNode {
  page: KbPageListItem
  children: KbTreeNode[]
  /** 0 for a top-level page; used for indentation and collapse depth. */
  depth: number
}

/** Where a dragged node lands: under `parentId` (null = top level), at `index`. */
export interface OutlineDrop {
  parentId: string | null
  index: number
}

/**
 * Parses a stored outline, tolerating everything a field can hold.
 *
 * The field is a plain string, so an absent, empty or hand-mangled value
 * degrades to "no structure yet" rather than breaking a read.
 */
export function parseOutline(raw: string | null | undefined): Outline {
  if (!raw || !raw.trim()) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? sanitiseOutline(parsed) : []
  }
  catch {
    return []
  }
}

/**
 * One canonical reading of a tree, whatever produced it.
 *
 * Every tree the frontend holds passes through this — a stored field value, a
 * response — so an omitted `children` and an explicit empty one are the same
 * tree. `Outline::normalize()` is the same reading in Drupal, which is
 * what lets the endpoint compare a tree the client sends against the one it
 * stored.
 */
export function sanitiseOutline(nodes: unknown[]): Outline {
  const clean: Outline = []
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue
    const { id, children } = node as { id?: unknown, children?: unknown }
    if (typeof id !== 'string' || !id) continue
    clean.push({ id, children: Array.isArray(children) ? sanitiseOutline(children) : [] })
  }
  return clean
}

/** Every id in the tree, depth-first. */
export function outlineIds(outline: Outline): string[] {
  return outline.flatMap(node => [node.id, ...outlineIds(node.children ?? [])])
}

/**
 * A page of a space's tree as Drupal answers it: every page the session may
 * read is in it once, pages the stored outline does not hold appended at the
 * top level.
 */
export interface KbNavNode {
  id: string
  title: string
  path: string
  /** Unpublished (default revision); only the space's editors get these. */
  draft: boolean
  children: KbNavNode[]
}

/** The pages of Drupal's tree, by id. */
function pagesById(nodes: KbNavNode[], space: KbSpace): Map<string, KbPageListItem> {
  const pages = new Map<string, KbPageListItem>()
  const walk = (level: KbNavNode[]): void => {
    for (const node of level) {
      pages.set(node.id, { id: node.id, title: node.title, path: node.path, draft: node.draft, space })
      walk(node.children)
    }
  }
  walk(nodes)
  return pages
}

/** Drupal's tree reduced to the stored shape. */
function navOutline(nodes: KbNavNode[]): Outline {
  return nodes.map(node => ({ id: node.id, children: navOutline(node.children) }))
}

/**
 * Resolves an outline against the pages into renderable nodes.
 *
 * Ids without a page are skipped, and their children rise to where they stood.
 */
export function buildTree(outline: Outline, pages: Map<string, KbPageListItem>, depth = 0): KbTreeNode[] {
  const built: KbTreeNode[] = []
  for (const node of outline) {
    const page = pages.get(node.id)
    const children = buildTree(node.children ?? [], pages, page ? depth + 1 : depth)
    if (page) built.push({ page, children, depth })
    else built.push(...children)
  }
  return built
}

/**
 * The ancestor chain of a page, root first, the page itself last.
 *
 * Empty for a page the tree does not hold.
 */
export function trailToPath(tree: KbTreeNode[], path: string): KbTreeNode[] {
  for (const node of tree) {
    if (node.page.path === path) return [node]
    const below = trailToPath(node.children, path)
    if (below.length) return [node, ...below]
  }
  return []
}

/**
 * Adds `id` as the last child of `parentId`.
 *
 * A parent the tree does not hold leaves it untouched, so the new page stays
 * at the top level, where Drupal places a page the outline does not hold.
 */
export function addChild(outline: Outline, parentId: string, id: string): Outline {
  let placed = false
  const walk = (nodes: Outline): Outline => nodes.map((node) => {
    const children = node.children ?? []
    if (node.id === parentId) {
      placed = true
      return { id: node.id, children: [...children, { id, children: [] }] }
    }
    return { id: node.id, children: walk(children) }
  })
  const next = walk(outline)
  return placed ? next : outline
}

/** Whether `id` sits anywhere below `ancestorId` — the drop guard. */
export function isDescendant(outline: Outline, ancestorId: string, id: string): boolean {
  return outline.some(node => (node.id === ancestorId
    ? outlineIds(node.children ?? []).includes(id)
    : isDescendant(node.children ?? [], ancestorId, id)))
}

interface Detached {
  rest: Outline
  node: OutlineNode | null
  /** Where the node sat before, so a same-list move can compensate for it. */
  from: { parentId: string | null, index: number } | null
}

/** Removes a node and returns the rest of the tree plus the detached subtree. */
function detach(outline: Outline, id: string): Detached {
  let node: OutlineNode | null = null
  let from: Detached['from'] = null
  const walk = (nodes: Outline, parentId: string | null): Outline => {
    const kept: Outline = []
    nodes.forEach((current, index) => {
      if (current.id === id) {
        node = current
        from = { parentId, index }
        return
      }
      kept.push({ id: current.id, children: walk(current.children ?? [], current.id) })
    })
    return kept
  }
  return { rest: walk(outline, null), node, from }
}

/**
 * Moves a subtree — the one operation both drag axes reduce to.
 *
 * Reorder and re-parent differ only in the `parentId` of the drop, so the UI
 * has one code path and the endpoint one payload.
 *
 * `drop.index` is a position in the tree *as rendered* — a caller says "put it
 * where this row is", not "put it where this row will be once the dragged node
 * is gone". Removing the node first shifts its later siblings up by one, so a
 * move within the same list compensates for that here rather than in every
 * caller.
 *
 * Returns the outline unchanged when the move is not allowed or changes
 * nothing, so callers can treat "rejected" and "no-op" alike.
 */
export function moveNode(outline: Outline, id: string, drop: OutlineDrop): Outline {
  if (drop.parentId === id || (drop.parentId && isDescendant(outline, id, drop.parentId))) {
    return outline
  }
  const { rest, node, from } = detach(outline, id)
  if (!node || !from) return outline

  const sameList = from.parentId === drop.parentId
  const index = sameList && from.index < drop.index ? drop.index - 1 : drop.index
  if (sameList && index === from.index) return outline

  const insert = (nodes: Outline): Outline => {
    const at = Math.max(0, Math.min(index, nodes.length))
    return [...nodes.slice(0, at), node, ...nodes.slice(at)]
  }
  if (drop.parentId === null) return insert(rest)

  const walk = (nodes: Outline): Outline => nodes.map(current => (
    current.id === drop.parentId
      ? { id: current.id, children: insert(current.children ?? []) }
      : { id: current.id, children: walk(current.children ?? []) }
  ))
  return walk(rest)
}

/** A space as `GET /api/spaces` lists it — page count and access included. */
export interface KbSpaceListItem extends KbSpaceSummary {
  /** How many pages the session may read in it. */
  pageCount: number
  /** Whether the session administers the space — its roster and settings. */
  canManage?: boolean
  /** Whether the session may write in this space — create and edit its pages. */
  canWrite?: boolean
}

/** A space with its page tree and the session's access to it. */
export interface KbSpaceNavigation extends KbSpaceListItem, Pick<KbSpaceDetail, 'outline' | 'tree'> {}

/**
 * Whether a session may restructure a space, from what the space payload says.
 *
 * Structure follows content: a space that holds writing to a review bar holds
 * restructuring to the manager bar, and a space with no review lets its writers
 * do both. The space's `restructure` access in Drupal
 * (`openkb_space_access_openkb_space_access()`) is the same rule, and what the
 * write answers to. A space whose flag never arrived reads as moderated, so
 * the stricter bar is what an absent value gets.
 */
export function canRestructure(space: KbSpaceListItem): boolean {
  return space.moderation === false ? space.canWrite === true : space.canManage === true
}

/** One space's navigation, as the sidebar and the landing page render it. */
export interface KbSpaceTree {
  space: KbSpace
  slug: string
  /** Whether this tree can be rearranged — {@link canRestructure}. */
  canRestructure: boolean
  /** The tree as the field holds it — what a write sends as its `expect`. */
  stored: Outline
  /** The tree as rendered — what a move is computed against and written back. */
  outline: Outline
  tree: KbTreeNode[]
}

/**
 * The navigation of the spaces given, each with its tree.
 *
 * `overrides` holds the outline of a drag, keyed by space UUID: what the field
 * holds once its write lands. It rearranges the pages Drupal answered and adds
 * none.
 */
export function spaceTrees(spaces: KbSpaceNavigation[], overrides: Record<string, Outline> = {}): KbSpaceTree[] {
  return spaces.map((space) => {
    const group = { id: space.id, name: space.name }
    const outline = overrides[space.id] ?? navOutline(space.tree ?? [])
    return {
      space: group,
      slug: space.slug,
      canRestructure: canRestructure(space),
      stored: overrides[space.id] ?? space.outline ?? [],
      outline,
      tree: buildTree(outline, pagesById(space.tree ?? [], group)),
    }
  })
}

/** The space tree holding a given page, or null. */
export function treeOfPath(trees: KbSpaceTree[], path: string): KbSpaceTree | null {
  return trees.find(group => trailToPath(group.tree, path).length > 0) ?? null
}

/** What placing a new page under the page in context takes. */
export interface NestTarget {
  /** The space whose tree holds the parent — what the outline write addresses. */
  slug: string
  /** The page the new page becomes a child of. */
  parentId: string
  /** The tree to write back, with the new page added to it. */
  outline: Outline
  /** The tree the write claims to be replacing. */
  stored: Outline
}

/**
 * Where a page created from `path` can be nested, or null where it cannot be.
 *
 * Three things have to hold, and each of them can fail on its own: a page is in
 * context at all (home and the space landing pages have none), it belongs to
 * the space being created in, and the session may restructure that space
 * ({@link canRestructure}) — the same signal the drag handle answers to, so the
 * two ways of placing a page are offered together or not at all.
 */
export function nestTarget(
  trees: KbSpaceTree[],
  path: string,
  spaceId: string | null | undefined,
): NestTarget | null {
  if (!spaceId) return null
  const group = trees.find(candidate => candidate.space?.id === spaceId)
  if (!group?.slug || !group.canRestructure) return null
  const parent = trailToPath(group.tree, path).at(-1)
  return parent
    ? { slug: group.slug, parentId: parent.page.id, outline: group.outline, stored: group.stored }
    : null
}

/** Whether a tree holds a published page, at any depth. */
export function treeHasPublishedPage<T extends { children: T[] }>(nodes: T[], isDraft: (node: T) => boolean): boolean {
  return nodes.some(node => !isDraft(node) || treeHasPublishedPage(node.children, isDraft))
}
