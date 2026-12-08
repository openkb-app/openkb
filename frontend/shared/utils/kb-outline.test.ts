import { describe, expect, it } from 'vitest'
import {
  addChild,
  buildTree,
  canRestructure,
  isDescendant,
  moveNode,
  nestTarget,
  outlineIds,
  parseOutline,
  spaceTrees,
  trailToPath,
  treeOfPath,
  treePages,
  type KbNavNode,
  type KbSpaceListItem,
  type Outline,
} from './kb-outline'
import type { KbPageListItem } from './kb-spaces'

const eng = { id: 'space-eng', name: 'Engineering' }
const product = { id: 'space-prod', name: 'Product & Design' }

function page(id: string, space: KbPageListItem['space'] = eng): KbPageListItem {
  return { id, title: id.toUpperCase(), path: `/${id}`, space }
}

/** A readable rendering of a tree's shape, for order + nesting assertions. */
function shape(outline: Outline): string {
  return outline
    .map(node => (node.children?.length ? `${node.id}(${shape(node.children)})` : node.id))
    .join(',')
}

/** The pages by id, as buildTree() takes them. */
function byId(...pages: KbPageListItem[]): Map<string, KbPageListItem> {
  return new Map(pages.map(item => [item.id, item]))
}

/** A node of Drupal's tree, built from a stored-shape outline. */
function nav(outline: Outline): KbNavNode[] {
  return outline.map(node => ({
    id: node.id,
    title: node.id.toUpperCase(),
    path: `/${node.id}`,
    draft: false,
    children: nav(node.children ?? []),
  }))
}

/** One space as `/api/spaces` lists it — tree and access included. */
function space(
  base: { id: string, name: string },
  tree: Outline,
  access: { canManage?: boolean, canWrite?: boolean, moderation?: boolean, stored?: Outline } = {},
): KbSpaceListItem {
  return {
    ...base,
    internalId: 1,
    slug: base.name.toLowerCase(),
    description: '',
    readAccess: 'members_only',
    moderation: access.moderation ?? true,
    outline: access.stored ?? tree,
    tree: nav(tree),
    canManage: access.canManage ?? false,
    // A manager writes too — the ranks are one scale.
    canWrite: access.canWrite ?? access.canManage ?? false,
  }
}

describe('parseOutline', () => {
  it('reads a stored tree', () => {
    expect(parseOutline('[{"id":"a","children":[{"id":"b"}]}]'))
      .toEqual([{ id: 'a', children: [{ id: 'b', children: [] }] }])
  })

  it('degrades to no structure rather than throwing', () => {
    // A sidecar string field can hold anything; none of it may break a render.
    expect(parseOutline(null)).toEqual([])
    expect(parseOutline('')).toEqual([])
    expect(parseOutline('   ')).toEqual([])
    expect(parseOutline('{not json')).toEqual([])
    expect(parseOutline('{"id":"a"}')).toEqual([])
  })

  it('drops entries that carry no usable id', () => {
    expect(parseOutline('[{"id":"a"},"loose",{"nope":1},{"id":""}]'))
      .toEqual([{ id: 'a', children: [] }])
  })
})

describe('canRestructure', () => {
  it('holds a moderated space to its managers', () => {
    const moderated = { moderation: true }
    expect(canRestructure(space(eng, [], { ...moderated, canManage: true }))).toBe(true)
    expect(canRestructure(space(eng, [], { ...moderated, canWrite: true }))).toBe(false)
    expect(canRestructure(space(eng, [], moderated))).toBe(false)
  })

  it('lets a writer restructure a space that runs no review', () => {
    const wiki = { moderation: false }
    expect(canRestructure(space(eng, [], { ...wiki, canManage: true }))).toBe(true)
    expect(canRestructure(space(eng, [], { ...wiki, canWrite: true }))).toBe(true)
    expect(canRestructure(space(eng, [], wiki))).toBe(false)
  })

  it('holds a space that reports no review flag to the manager bar', () => {
    // Fail closed: only an explicit "no review" opens restructuring to writers.
    const unflagged = { ...space(eng, [], { canWrite: true }), moderation: undefined }
    expect(canRestructure(unflagged as unknown as KbSpaceListItem)).toBe(false)
    const managed = { ...space(eng, [], { canManage: true }), moderation: undefined }
    expect(canRestructure(managed as unknown as KbSpaceListItem)).toBe(true)
  })
})

describe('buildTree', () => {
  it('resolves ids to pages and carries depth', () => {
    const tree = buildTree(
      [{ id: 'a', children: [{ id: 'b', children: [{ id: 'c' }] }] }],
      byId(page('a'), page('b'), page('c')),
    )
    expect(tree).toHaveLength(1)
    expect(tree[0]!.depth).toBe(0)
    expect(tree[0]!.children[0]!.depth).toBe(1)
    expect(tree[0]!.children[0]!.children[0]!.page.id).toBe('c')
  })

  it('lifts the children of an id without a page to where it stood', () => {
    const tree = buildTree([{ id: 'ghost', children: [{ id: 'a' }] }], byId(page('a')))
    expect(tree.map(node => node.page.id)).toEqual(['a'])
    expect(tree[0]!.depth).toBe(0)
  })
})

describe('trailToPath', () => {
  const tree = buildTree(
    [{ id: 'a', children: [{ id: 'b', children: [{ id: 'c' }] }] }],
    byId(page('a'), page('b'), page('c')),
  )

  it('returns the ancestor chain, root first and the page last', () => {
    expect(trailToPath(tree, '/c').map(node => node.page.id)).toEqual(['a', 'b', 'c'])
  })

  it('is empty for a page the tree does not hold — the degradation case', () => {
    expect(trailToPath(tree, '/nowhere')).toEqual([])
  })
})

describe('isDescendant', () => {
  const outline: Outline = [{ id: 'a', children: [{ id: 'b', children: [{ id: 'c' }] }] }]

  it('sees through the whole subtree, not just direct children', () => {
    expect(isDescendant(outline, 'a', 'c')).toBe(true)
    expect(isDescendant(outline, 'b', 'c')).toBe(true)
    expect(isDescendant(outline, 'c', 'a')).toBe(false)
    expect(isDescendant(outline, 'a', 'a')).toBe(false)
  })
})

describe('moveNode', () => {
  const flat: Outline = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]

  it('reorders among siblings using positions as rendered', () => {
    // "Put a where c is" — the caller counts rows on screen, not rows after
    // the dragged one has been lifted out.
    expect(shape(moveNode(flat, 'a', { parentId: null, index: 2 }))).toBe('b,a,c')
    expect(shape(moveNode(flat, 'a', { parentId: null, index: 3 }))).toBe('b,c,a')
    expect(shape(moveNode(flat, 'c', { parentId: null, index: 0 }))).toBe('c,a,b')
  })

  it('re-parents, carrying the whole subtree', () => {
    const outline: Outline = [
      { id: 'a', children: [{ id: 'a1', children: [{ id: 'a2' }] }] },
      { id: 'b' },
    ]
    expect(shape(moveNode(outline, 'a1', { parentId: 'b', index: 0 })))
      .toBe('a,b(a1(a2))')
  })

  it('promotes a nested node to the top level', () => {
    const outline: Outline = [{ id: 'a', children: [{ id: 'a1' }] }, { id: 'b' }]
    expect(shape(moveNode(outline, 'a1', { parentId: null, index: 2 }))).toBe('a,b,a1')
  })

  it('refuses to drop a node into itself or its own descendant', () => {
    const outline: Outline = [{ id: 'a', children: [{ id: 'b', children: [{ id: 'c' }] }] }]
    expect(moveNode(outline, 'a', { parentId: 'a', index: 0 })).toBe(outline)
    expect(moveNode(outline, 'a', { parentId: 'c', index: 0 })).toBe(outline)
  })

  it('returns the same value for a move that changes nothing', () => {
    expect(moveNode(flat, 'b', { parentId: null, index: 1 })).toBe(flat)
    expect(moveNode(flat, 'missing', { parentId: null, index: 0 })).toBe(flat)
  })

  it('leaves the source tree untouched', () => {
    moveNode(flat, 'a', { parentId: 'c', index: 0 })
    expect(shape(flat)).toBe('a,b,c')
  })

  it('produces a tree the id set survives', () => {
    const moved = moveNode(flat, 'a', { parentId: 'c', index: 0 })
    expect(outlineIds(moved).sort()).toEqual(['a', 'b', 'c'])
  })
})

describe('spaceTrees', () => {
  it('gives each space the tree Drupal answered, its pages in that space', () => {
    const trees = spaceTrees([
      space(eng, [{ id: 'e1', children: [{ id: 'e2' }] }]),
      space(product, [{ id: 'p1' }]),
    ])
    expect(trees).toHaveLength(2)
    expect(shape(trees[0]!.outline)).toBe('e1(e2)')
    expect(trees[0]!.tree[0]!.children[0]!.page).toEqual({ id: 'e2', title: 'E2', path: '/e2', draft: false, space: eng })
    expect(trees[1]!.tree[0]!.page.space).toEqual(product)
  })

  it('rearranges the pages by a drag in flight, adding none', () => {
    const trees = spaceTrees(
      [space(eng, [{ id: 'e1' }, { id: 'e2' }])],
      { [eng.id]: [{ id: 'e2', children: [{ id: 'e1' }] }, { id: 'gone' }] },
    )
    expect(shape(trees[0]!.outline)).toBe('e2(e1),gone')
    expect(trees[0]!.tree.map(node => node.page.id)).toEqual(['e2'])
    expect(trees[0]!.tree[0]!.children[0]!.depth).toBe(1)
  })

  it('carries the restructure answer through, so drag is offered where it lands', () => {
    expect(spaceTrees([space(eng, [], { canManage: true })])[0]!.canRestructure).toBe(true)
    expect(spaceTrees([space(eng, [], { canWrite: true, moderation: false })])[0]!.canRestructure).toBe(true)
    expect(spaceTrees([space(eng, [], { canWrite: true })])[0]!.canRestructure).toBe(false)
  })

  it('keeps the stored tree beside the rendered one, so a write can name it', () => {
    // Drupal appends what the field does not hold; a write that claimed the
    // rendered tree as the stored one would be refused as stale on every drag.
    const trees = spaceTrees([space(eng, [{ id: 'e2' }, { id: 'e1' }], { stored: [{ id: 'e2' }] })])
    expect(shape(trees[0]!.stored)).toBe('e2')
    expect(shape(trees[0]!.outline)).toBe('e2,e1')
  })

  it('locates the space holding a page', () => {
    const trees = spaceTrees([space(eng, [{ id: 'e1' }]), space(product, [{ id: 'p1' }])])
    expect(treeOfPath(trees, '/p1')?.space.id).toBe(product.id)
    expect(treeOfPath(trees, '/nowhere')).toBeNull()
  })

  it('lists every page of every tree', () => {
    const trees = spaceTrees([space(eng, [{ id: 'e1', children: [{ id: 'e2' }] }]), space(product, [{ id: 'p1' }])])
    expect(treePages(trees).map(item => item.id)).toEqual(['e1', 'e2', 'p1'])
  })
})

describe('addChild', () => {
  const outline: Outline = [{ id: 'a', children: [{ id: 'b' }] }, { id: 'c' }]

  it('files the page last under its parent, at whatever depth', () => {
    expect(shape(addChild(outline, 'a', 'new'))).toBe('a(b,new),c')
    expect(shape(addChild(outline, 'b', 'new'))).toBe('a(b(new)),c')
  })

  it('leaves the tree alone when the parent is not in it', () => {
    expect(addChild(outline, 'gone', 'new')).toBe(outline)
  })
})

describe('nestTarget', () => {
  const trees = (canManage = true) => spaceTrees([
    space(eng, [{ id: 'e1', children: [{ id: 'e2', children: [] }] }], { canManage }),
    space(product, [{ id: 'p1' }], { canManage: true }),
  ])

  it('names the page in context, its space and the tree to write', () => {
    expect(nestTarget(trees(), '/e1', eng.id)).toEqual({
      slug: 'engineering',
      parentId: 'e1',
      outline: [{ id: 'e1', children: [{ id: 'e2', children: [] }] }],
      stored: [{ id: 'e1', children: [{ id: 'e2', children: [] }] }],
    })
    // A nested page is as much a parent as a top-level one.
    expect(nestTarget(trees(), '/e2', eng.id)?.parentId).toBe('e2')
  })

  it('offers nothing where no page is in context', () => {
    // Home, search, a space landing page: routes no page answers to.
    expect(nestTarget(trees(), '/', eng.id)).toBeNull()
    expect(nestTarget(trees(), '/engineering', eng.id)).toBeNull()
  })

  it('offers nothing when the page in context is in another space', () => {
    expect(nestTarget(trees(), '/p1', eng.id)).toBeNull()
    expect(nestTarget(trees(), '/e1', product.id)).toBeNull()
  })

  it('offers nothing without a space to create in', () => {
    expect(nestTarget(trees(), '/e1', null)).toBeNull()
  })

  it('offers nothing where the session may not restructure the space', () => {
    // Nesting and dragging are the same write; a session offered neither is
    // offered neither here.
    expect(nestTarget(trees(false), '/e1', eng.id)).toBeNull()
  })

  it('offers it to a writer where the space runs no review', () => {
    const wiki = spaceTrees([space(eng, [{ id: 'e1', children: [] }], { canWrite: true, moderation: false })])
    expect(nestTarget(wiki, '/e1', eng.id)?.parentId).toBe('e1')
  })
})

describe('a >50-page space', () => {
  const many = Array.from({ length: 137 }, (_, index) => page(`a${index}`))

  it('places every page, at whatever depth', () => {
    const outline: Outline = [
      { id: 'a0', children: many.slice(1, 60).map(a => ({ id: a.id })) },
      ...many.slice(60).map(a => ({ id: a.id })),
    ]
    const tree = buildTree(outline, byId(...many))
    expect(tree[0]!.children).toHaveLength(59)
    expect(tree).toHaveLength(78)
  })

  it('keeps a deep trail usable', () => {
    // 60 levels of nesting, one inside the next.
    let outline: Outline = [{ id: 'a59' }]
    for (let index = 58; index >= 0; index--) outline = [{ id: `a${index}`, children: outline }]
    const tree = buildTree(outline, byId(...many))
    expect(trailToPath(tree, '/a59')).toHaveLength(60)
  })
})
