import { describe, it, expect, vi } from 'vitest'
import { shippedAllowedHtml } from '~~/test/shipped-comark-format'
import { citationsByBlock, collectFences, markdownToTree, parseComark, referencesByBlock, liftTitleBlockId, trustedHosts, CODE_BLOCK_TAG, COMPONENT_TAGS, HTML_ELEMENTS, type AllowedHtml, type ComarkNode, type ComarkProps, type FenceRenderer } from './comark-tree'
import { highlightToTokens } from './code-highlight'
import { CITATION_TAG } from './citations'
import { FENCE_TAG } from './fences'

type Element = [string, Record<string, unknown>, ...ComarkNode[]]

/** The node at an index, read as an element. */
function at(nodes: ComarkNode[], index = 0): Element {
  const found = nodes[index]
  if (typeof found !== 'object') throw new Error(`nodes[${index}] is not an element: ${JSON.stringify(found)}`)
  return found as Element
}

function children(of: Element): ComarkNode[] {
  return of.slice(2) as ComarkNode[]
}

function tags(nodes: ComarkNode[]): Array<string | null> {
  return nodes.map(node => (typeof node === 'string' ? null : node[0]))
}

/** Every word in a subtree, elements dissolved. */
function collect(nodes: ComarkNode[]): string {
  return nodes.map(node => (typeof node === 'string' ? node : collect(children(node as Element)))).join('')
}

/** The first element in a subtree with this tag. */
function find(nodes: ComarkNode[], tag: string): Element | undefined {
  for (const node of nodes) {
    if (typeof node === 'string') continue
    if (node[0] === tag) return node as Element
    const inner = find(children(node as Element), tag)
    if (inner) return inner
  }
  return undefined
}

/** Every element in a subtree with this tag, in document order. */
function findAll(nodes: ComarkNode[], tag: string): Element[] {
  return nodes.flatMap((node) => {
    if (typeof node === 'string') return []
    const element = node as Element
    return [...(element[0] === tag ? [element] : []), ...findAll(children(element), tag)]
  })
}

describe('markdownToTree', () => {
  it('keeps plain markdown as the parser’s own elements', async () => {
    const nodes = await markdownToTree('# Hi\n\nHello.')
    expect(tags(nodes)).toEqual(['h1', 'p'])
    expect(children(at(nodes, 1))).toEqual(['Hello.'])
  })

  it('keeps a component fence with its attributes', async () => {
    const md = `# T

intro

::callout{type="warning"}
inside
::

after
`
    const nodes = await markdownToTree(md)
    expect(tags(nodes)).toEqual(['h1', 'p', 'callout', 'p'])
    expect(at(nodes, 2)[1]).toEqual({ type: 'warning' })
    expect(children(at(nodes, 2))).toEqual(['inside'])
  })

  it('returns an empty tree for empty input', async () => {
    expect(await markdownToTree('')).toEqual([])
    expect(await markdownToTree('   \n\n')).toEqual([])
  })
})

describe('task-list checkboxes', () => {
  it('keeps the checkbox state the parser wrote', async () => {
    const nodes = await markdownToTree('- [x] checked\n- [ ] unchecked\n')
    const [checked, unchecked] = children(at(nodes))
    expect(at(children(checked as Element))[1]).toMatchObject({ type: 'checkbox', checked: true, disabled: true })
    expect(at(children(unchecked as Element))[1]).not.toHaveProperty('checked')
  })

  it('names each checkbox by the words of its own item', async () => {
    const nodes = await markdownToTree('- [x] buy **milk**\n')
    const item = children(at(nodes))[0] as Element
    expect(at(children(item))[1]['aria-label']).toBe('buy milk')
  })
})

describe('block attributes', () => {
  // comark parses trailing `{#id}` block attributes and the `#id` fence-prop
  // shorthand into `id` props.
  it('parses {#id} block attributes into the tree', async () => {
    const md = `## Section {#b-3f9a}

A paragraph. {#b-71c2}

::callout{type="info" #b-c9f0}
Body text.
::
`
    const nodes = await markdownToTree(md)
    expect(at(nodes, 0)[1]).toEqual({ id: 'b-3f9a' })
    expect(at(nodes, 1)[1]).toEqual({ id: 'b-71c2' })
    expect(at(nodes, 2)[1]).toEqual({ type: 'info', id: 'b-c9f0' })
    // the marker is consumed, never rendered as text
    expect(JSON.stringify(nodes)).not.toContain('{#')
  })

  it('dissolves a ::block wrapper fence onto the container it carries', async () => {
    const md = `::block{#b-tbl}
| a | b |
| --- | --- |
| 1 | 2 |
::
`
    const nodes = await markdownToTree(md)
    expect(tags(nodes)).toEqual(['table'])
    expect(at(nodes)[1]).toEqual({ id: 'b-tbl' })
  })
})

describe('block links', () => {
  it('gives an id-bearing paragraph a link to itself and a list none', async () => {
    const md = `A paragraph. {#b-71c2}

::block{#b-list1}
- one
- two
::
`
    const nodes = await markdownToTree(md, { blockLinks: true })
    // The label carries the block's own words, so a page of links is navigable.
    expect(children(at(nodes, 0)).at(-1)).toEqual(
      ['a', { 'class': 'okb-block-link', 'href': '#b-71c2', 'aria-label': 'Link to block: A paragraph.' }, '¶'],
    )
    // The list keeps its id — it is addressable — but an anchor is no valid
    // child of a <ul>, so it carries no affordance.
    expect(at(nodes, 1)[1]).toEqual({ id: 'b-list1' })
    expect(JSON.stringify(nodes)).not.toContain('#b-list1')
  })

  it('falls back to a generic name for a block with no words of its own', async () => {
    const nodes = await markdownToTree('![](/a.png) {#b-img1}\n', { blockLinks: true })
    expect(find(nodes, 'a')?.[1]['aria-label']).toBe('Link to this block')
  })

  it('leaves an id-bearing paragraph alone without the option', async () => {
    const nodes = await markdownToTree('A paragraph. {#b-71c2}\n')
    expect(at(nodes)[1]).toEqual({ id: 'b-71c2' })
    expect(JSON.stringify(nodes)).not.toContain('okb-block-link')
  })
})

describe('user references', () => {
  const resolveUsers = vi.fn(async (uids: number[]) => Object.fromEntries(uids.filter(uid => uid === 7).map(uid => [uid, 'Avery Quinn'])))

  it('carries the names of a component\'s uids the reader may see, asked for in one batch', async () => {
    resolveUsers.mockClear()
    const nodes = await markdownToTree('::decision{owner="7, 99"}\nA.\n::\n\n::decision{owner="Old Name (7)"}\nB.\n::', { resolveUsers })
    const decisions = nodes.filter(node => Array.isArray(node) && node[0] === 'decision') as Array<[string, Record<string, unknown>]>
    expect(decisions.map(node => node[1].userNames)).toEqual([{ 7: 'Avery Quinn' }, { 7: 'Avery Quinn' }])
    expect(decisions[1]![1].owner).toBe('Old Name (7)')
    expect(resolveUsers).toHaveBeenCalledExactlyOnceWith([7, 99])
  })

  it('keeps a single uid a string and names it', async () => {
    const nodes = await markdownToTree('::decision{owner="7"}\nA.\n::', { resolveUsers })
    expect((nodes[0] as [string, Record<string, unknown>])[1]).toMatchObject({ owner: '7', userNames: { 7: 'Avery Quinn' } })
  })

  it('drops an author-written userNames and asks nothing without a user list', async () => {
    resolveUsers.mockClear()
    const nodes = await markdownToTree('::decision{title="T" userNames="x"}\nA.\n::', { resolveUsers })
    expect((nodes[0] as [string, Record<string, unknown>])[1]).not.toHaveProperty('userNames')
    expect(resolveUsers).not.toHaveBeenCalled()
  })
})

/** The stub resolver stands in for the per-reader JSON:API read: an unreadable target is absent, exactly as a deleted one is. */
describe('document links', () => {
  const resolving = (map: Record<number, { title: string, path: string }>) => ({
    resolveDocs: async (nids: number[]) =>
      Object.fromEntries(nids.filter(nid => nid in map).map(nid => [nid, map[nid]!])),
  })

  it('renders the target’s live title and alias for a reader who may see it', async () => {
    const nodes = await markdownToTree(
      'See :doc[Old name]{nid="42"} first.',
      resolving({ 42: { title: 'Release process', path: '/handbook/release' } }),
    )
    expect(find(nodes, 'doc')).toEqual(
      ['doc', { href: '/handbook/release', nid: 42, block: undefined, title: undefined }, 'Release process'],
    )
    expect(JSON.stringify(nodes)).not.toContain('Old name')
  })

  it('renders the stored label and /node/<nid> when the target does not resolve', async () => {
    const unreadable = await markdownToTree('See :doc[Old name]{nid="42"} first.', resolving({}))
    const deleted = await markdownToTree('See :doc[Old name]{nid="42"} first.', resolving({ 7: { title: 'Other', path: '/o' } }))
    expect(find(unreadable, 'doc')?.[1]).toMatchObject({ href: '/node/42' })
    expect(children(find(unreadable, 'doc')!)).toEqual(['Old name'])
    // A deleted target and an unreadable one must render as the same node.
    expect(deleted).toEqual(unreadable)
  })

  it('carries a block target into the fragment, resolved or not', async () => {
    const md = 'Read :doc[Rollback]{nid="42" block="b-4f2a"} now.'
    const seen = await markdownToTree(md, resolving({ 42: { title: 'Release process', path: '/handbook/release' } }))
    const unseen = await markdownToTree(md, resolving({}))
    expect(find(seen, 'doc')?.[1].href).toBe('/handbook/release#b-4f2a')
    expect(find(unseen, 'doc')?.[1].href).toBe('/node/42#b-4f2a')
  })

  it('names the passage, not the page, when a block is the target', async () => {
    const nodes = await markdownToTree(
      'Read :doc[Rollback]{nid="42" block="b-4f2a"} now.',
      resolving({ 42: { title: 'Release process', path: '/handbook/release' } }),
    )
    // Only the stored label names the passage a block link points at.
    expect(find(nodes, 'doc')?.[1]).toMatchObject({ block: 'b-4f2a', title: 'Release process' })
    expect(children(find(nodes, 'doc')!)).toEqual(['Rollback'])
  })

  it('asks for every linked nid once, in one batch', async () => {
    const calls: number[][] = []
    await markdownToTree(
      'a :doc[A]{nid="1"} b :doc[B]{nid="2"}\n\nc :doc[A again]{nid="1"}',
      { resolveDocs: async (nids) => { calls.push(nids); return {} } },
    )
    expect(calls).toEqual([[1, 2]])
  })

  it('leaves a component naming no page as the author’s words', async () => {
    const nodes = await markdownToTree('A :doc[Nowhere]{nid="nope"} link.', resolving({}))
    expect(children(at(nodes))).toEqual(['A ', 'Nowhere', ' link.'])
  })
})

describe('inline components', () => {
  const linked = { resolveDocs: async () => ({ 7: { title: 'Rollback', path: '/handbook/rollback' } }) }

  it('leaves a component inside a paragraph where the parser put it', async () => {
    const nodes = await markdownToTree('See :doc[L]{nid="7"} first. {#b-71c2}', linked)
    expect(at(nodes)[0]).toBe('p')
    expect(at(nodes)[1]).toEqual({ id: 'b-71c2' })
    expect(tags(children(at(nodes)))).toEqual([null, 'doc', null])
  })

  it('keeps the text around a component, marks and all', async () => {
    const nodes = await markdownToTree('text **bold :doc[L]{nid="7"} end** tail', linked)
    expect(tags(children(at(nodes)))).toEqual([null, 'strong', null])
    const strong = children(at(nodes))[1] as Element
    expect(tags(children(strong))).toEqual([null, 'doc', null])
  })

  it.each([
    ':mention[A]{uid="1"}',
    ':doc[L]{nid="7"}',
    ':citation{nid="7"}',
    ':attachment[F]{file="u-1"}',
    ':image{file="u-1"}',
  ])('parses %s after any character', async (component) => {
    const tag = component.match(/^:(\w+)/)![1]
    for (const before of ['(', 'see:', 'x', '7', component]) {
      const paragraph = at(await parseComark(`${before}${component})`))
      expect(tags(children(paragraph)), before).toEqual(before === component ? [tag, tag, null] : [null, tag, null])
    }
  })

  it('leaves other component syntax after a character as text', async () => {
    for (const typed of ['x:foo', 'x:foo[a]', 'x:mentions[a]', '(:doc-x', 'x\\:mention[a]{uid="1"}', 'x:mention', 'std::doc', 're:citation', 'x:image.', 'data:image/png;base64,AAAA', 'x:image{{a}}']) {
      const paragraph = at(await parseComark(typed))
      expect(tags(children(paragraph)).filter(tag => ['mention', 'doc', 'citation', 'attachment', 'image'].includes(tag!)), typed).toEqual([])
    }
    expect(await parseComark('x:foo')).toEqual([['p', {}, 'x:foo']])
  })

  it('renders an inline image through the image component', async () => {
    const nodes = await markdownToTree(
      'An :image{file="aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"} here.',
      { resolveFiles: async () => ({ 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee': { url: '/system/files/pic.png', name: 'pic.png', size: 10, mime: 'image/png', owner: null, created: null } }) },
    )
    expect(find(nodes, 'image')?.[1]).toMatchObject({ src: '/system/files/pic.png', inline: true })
  })

  it('resolves page files for attachments and images, in one batch', async () => {
    const file = '11111111-2222-4333-8444-555555555555'
    const asked: string[][] = []
    const resolveFiles = async (uuids: string[]) => {
      asked.push(uuids)
      return { [file]: { url: '/system/files/a.pdf', name: 'a.pdf', size: 10, mime: 'application/pdf', owner: null, created: null } }
    }
    const nodes = await markdownToTree(
      `::attachment{file="${file}"}\n::\n\nSee :attachment{file="${file}"}.\n\n::image{file="${file}" alt="Plan"}\n::\n`,
      { resolveFiles },
    )
    expect(asked).toEqual([[file]])
    expect(nodes[0]?.[1]).toMatchObject({ file, url: '/system/files/a.pdf', name: 'a.pdf', size: 10, mime: 'application/pdf' })
    expect(find(children(at(nodes, 1)), 'attachment')?.[1]).toMatchObject({ inline: true, name: 'a.pdf' })
    expect(find(nodes, 'image')?.[1]).toMatchObject({ file, src: '/system/files/a.pdf', alt: 'Plan' })
  })

  it('keeps an attachment description, resolved or not', async () => {
    const file = '11111111-2222-4333-8444-555555555555'
    const source = `::attachment{file="${file}" description="Signed contract"}\n::\n`
    expect((await markdownToTree(source, { resolveFiles: async () => ({}) }))[0]?.[1]).toEqual({ file, description: 'Signed contract' })
    const resolved = await markdownToTree(source, {
      resolveFiles: async () => ({ [file]: { url: '/system/files/a.pdf', name: 'a.pdf', size: 10, mime: 'application/pdf', owner: null, created: null } }),
    })
    expect(resolved[0]?.[1]).toMatchObject({ file, description: 'Signed contract', name: 'a.pdf' })
  })

  it('keeps an inline file link\'s words as its slot, resolved or not', async () => {
    const file = '11111111-2222-4333-8444-555555555555'
    const source = `See :attachment[the plan]{file="${file}"} now.\n`
    const unresolved = await markdownToTree(source, { resolveFiles: async () => ({}) })
    expect(find(children(at(unresolved)), 'attachment')).toEqual(['attachment', { file, inline: true }, 'the plan'])
    const resolved = await markdownToTree(source, {
      resolveFiles: async () => ({ [file]: { url: '/system/files/a.pdf', name: 'a.pdf', size: 10, mime: 'application/pdf', owner: null, created: null } }),
    })
    expect(find(children(at(resolved)), 'attachment')).toEqual(['attachment', { file, url: '/system/files/a.pdf', name: 'a.pdf', size: 10, mime: 'application/pdf', inline: true }, 'the plan'])
  })

  it('resolves an embed\'s file and keeps its title', async () => {
    const file = '11111111-2222-4333-8444-555555555555'
    const source = `::embed{file="${file}" title="Chart"}\n::\n`
    expect((await markdownToTree(source, { resolveFiles: async () => ({}) }))[0]).toEqual(['embed', { file, title: 'Chart' }])
    const resolved = await markdownToTree(source, {
      resolveFiles: async () => ({ [file]: { url: '/system/files/c.html', name: 'c.html', size: 10, mime: 'text/html', owner: null, created: null } }),
    })
    expect(resolved[0]).toEqual(['embed', { file, title: 'Chart', url: '/system/files/c.html', name: 'c.html', size: 10, mime: 'text/html' }])
  })

  it('shows a page file only, for a raw <embed> too', async () => {
    const forged = `src="https://evil.example/x.html" url="https://evil.example/x.html" mime="text/html"`
    const nodes = await markdownToTree(`::embed{${forged}}\n::\n\n<embed ${forged}>\n`, { resolveFiles: async () => ({}), allowedHtml: shippedAllowedHtml() })
    expect(JSON.stringify(nodes)).not.toContain('evil.example')
  })

  it('leaves a page file the reader may not download unresolved', async () => {
    const file = '11111111-2222-4333-8444-555555555555'
    const nodes = await markdownToTree(`::attachment{file="${file}"}\n::\n`, { resolveFiles: async () => ({}) })
    expect(nodes[0]?.[1]).toEqual({ file })
  })

  it('drops author-written file props, resolved or not', async () => {
    const file = '11111111-2222-4333-8444-555555555555'
    const forged = `url="javascript:alert(1)" name="x.pdf" size="1" mime="text/html" src="javascript:alert(1)"`
    const unresolved = await markdownToTree(`::attachment{file="${file}" ${forged}}\n::\n\n::image{file="${file}" ${forged}}\n::\n`, { resolveFiles: async () => ({}) })
    expect(unresolved[0]?.[1]).toEqual({ file })
    expect(find(unresolved, 'image')?.[1]).toEqual({ file })

    const resolved = await markdownToTree(`::attachment{file="${file}" ${forged}}\n::\n`, {
      resolveFiles: async () => ({ [file]: { url: '/system/files/a.pdf', name: 'a.pdf', size: 10, mime: 'application/pdf', owner: null, created: null } }),
    })
    expect(resolved[0]?.[1]).toEqual({ file, url: '/system/files/a.pdf', name: 'a.pdf', size: 10, mime: 'application/pdf' })
  })

  it('leaves a block-level component alone', async () => {
    const nodes = await markdownToTree('::callout{type="info"}\ninside\n::\n')
    expect(at(nodes)[1]).not.toHaveProperty('inline')
  })

  it('names the block link by the words the reader sees', async () => {
    const nodes = await markdownToTree('See :doc[Stale label]{nid="7"} first. {#b-71c2}', { ...linked, blockLinks: true })
    const link = children(at(nodes)).at(-1) as Element
    expect(link[1]['aria-label']).toBe('Link to block: See Rollback first.')
  })

  it('keeps the block link a direct child of the block it addresses', async () => {
    const nodes = await markdownToTree('See :doc[L]{nid="7"} first. {#b-71c2}', { ...linked, blockLinks: true })
    const link = children(at(nodes)).at(-1) as Element
    expect(link[0]).toBe('a')
    expect(link[1]).toMatchObject({ class: 'okb-block-link' })
  })

  it('does not let a tag attribute choose the element', async () => {
    const nodes = await markdownToTree('See :doc[L]{nid="7"} first. {#b-1 tag="iframe"}', linked)
    expect(at(nodes)[0]).toBe('p')
  })

  it('does not let an inline attribute decide how a component renders', async () => {
    const nodes = await markdownToTree('::callout{inline="true" type="info"}\ninside\n::\n')
    expect(at(nodes)[1]).toEqual({ type: 'info' })
  })

  it('parses a doc link right after a quote, as the editor does', async () => {
    const nodes = await markdownToTree('He said ":doc[L]{nid="7"}" loudly.', linked)
    expect(tags(children(at(nodes)))).toEqual([null, 'doc', null])
  })
})

describe('unbuilt components', () => {
  it('renders a component nobody has built under the fallback tag, named', async () => {
    const nodes = await markdownToTree('::mystery{a="1"}\nwords\n::\n')
    expect(at(nodes)).toEqual(['unknown', { a: '1', name: 'mystery' }, 'words'])
  })

  it('marks one sitting in a paragraph as inline', async () => {
    const nodes = await markdownToTree('An :mystery[x] here.')
    expect(find(nodes, 'unknown')?.[1]).toMatchObject({ name: 'mystery', inline: true })
  })

  it('marks one nested in an inline component as inline too', async () => {
    const nodes = await markdownToTree('a :callout[holds :mystery[y] here] b')
    expect(find(nodes, 'unknown')?.[1]).toMatchObject({ name: 'mystery', inline: true })
  })

  it('leaves one nested in a block component alone', async () => {
    const nodes = await markdownToTree('::callout\nholds :mystery[y] here\n::\n')
    expect(find(nodes, 'unknown')?.[1]).not.toHaveProperty('inline')
  })
})

describe('attribute filter', () => {
  it('drops event handlers and executable URLs', async () => {
    const md = '<img src="x" onerror="alert(1)">\n\n<a href="javascript:alert(1)">click</a>\n'
    const json = JSON.stringify(await markdownToTree(md))
    expect(json).not.toContain('onerror')
    expect(json).not.toContain('javascript:')
    expect(json).toContain('click')
  })

  it('renders an anchor left without a target as a span, not a link', async () => {
    const nodes = await markdownToTree('<a href="javascript:alert(1)">click</a>\n')
    expect(find(nodes, 'a')).toBeUndefined()
    expect(find(nodes, 'span')?.[2]).toBe('click')
  })

  it('keeps an ordinary link and an inline data:image', async () => {
    const md = '<a href="/pages/one">one</a>\n\n<img src="data:image/png;base64,AAAA">\n'
    const json = JSON.stringify(await markdownToTree(md))
    expect(json).toContain('/pages/one')
    expect(json).toContain('data:image/png;base64,AAAA')
  })

  it.each([
    ['raster', 'data:image/png;base64,iVBORw0KGgo='],
    ['base64 svg', 'data:image/svg+xml;base64,PHN2Zy8+'],
    ['encoded svg', 'data:image/svg+xml,%3Csvg%2F%3E'],
    ['unescaped svg, as the write door stores it', 'data:image/svg+xml;utf8,%3Csvg%2F%3E'],
  ])('renders an image written as a %s data URI', async (_form, src) => {
    expect(find(await markdownToTree(`![a](${src})`), 'img')?.[1]).toMatchObject({ src, alt: 'a' })
  })

  // A browser runs no script inside an `<img>`, so the SVG is drawn and never
  // executed. Every other media type stays refused, as an image and as a link.
  it.each([
    'data:text/html;base64,AAA=',
    'data:application/javascript,alert%281%29',
    'data:image%2Fpng;base64,AAA=',
  ])('admits no data URI that is not an image: %s', async (src) => {
    const nodes = await markdownToTree(`![a](${src})\n\n[b](${src})\n`)
    expect(find(nodes, 'img')).toBeUndefined()
    expect(find(nodes, 'a')).toBeUndefined()
  })

  it('admits an image data URI on an image only, not on a link', async () => {
    const nodes = await markdownToTree('[b](data:image/svg+xml,%3Csvg%2F%3E)\n')
    expect(find(nodes, 'a')).toBeUndefined()
  })

  it('drops a URL whose scheme is split by a control character', async () => {
    const nodes = await markdownToTree('<a href="java\nscript:alert(1)">click</a>\n')
    expect(JSON.stringify(nodes)).not.toContain('script:alert')
    expect(JSON.stringify(nodes)).toContain('click')
  })

  it('drops an event handler from a component prop', async () => {
    const nodes = await markdownToTree('::callout{onclick="alert(1)" type="info"}\ninside\n::\n')
    expect(at(nodes)[0]).toBe('callout')
    expect(at(nodes)[1]).toEqual({ type: 'info' })
  })

  // A `:` binding carries an expression the renderer resolves after this
  // filter, so its value cannot be checked here — only comark's own bindings
  // survive.
  it('drops a binding that hides an executable URL behind a JSON literal', async () => {
    const nodes = await markdownToTree('[click](/ok){:href=\'"javascript:alert(1)"\'}\n')
    expect(find(nodes, 'a')?.[1]).toEqual({ href: '/ok' })
  })

  it('drops a binding that reads an executable URL off a component prop', async () => {
    const md = '::callout{x="javascript:alert(1)"}\n[click](/ok){:href="props.x"}\n::\n'
    const nodes = await markdownToTree(md)
    expect(find(nodes, 'a')?.[1]).toEqual({ href: '/ok' })
  })

  it('writes the checkbox bindings comark emits as plain attributes', async () => {
    const nodes = await markdownToTree('- [x] done\n')
    expect(find(nodes, 'input')?.[1]).toMatchObject({ checked: true, disabled: true })
  })

  // `as` names the component a node mounts as, so a document that set it could
  // name any registered app component into the page.
  it('does not let an as attribute choose the component', async () => {
    const nodes = await markdownToTree('[y]{as="callout"} z\n')
    expect(find(nodes, 'span')?.[1]).toEqual({})
  })
})

describe('remote images', () => {
  const listed = shippedAllowedHtml()
  // No list stands for a chat answer whose list has not arrived: the floor
  // alone must keep every remote load out.
  const lists: Array<[string, AllowedHtml | undefined]> = [['the shipped list', listed], ['no list', undefined]]

  /** Whether any URL of the tree names the probe host. */
  function loadsProbe(nodes: ComarkNode[]): boolean {
    const json = JSON.stringify(nodes.map(node => typeof node === 'string' ? node : linkless(node)))
    return json.includes('evil.example')
  }

  /** The tree with every link's href taken out: a link loads nothing. */
  function linkless(node: ComarkNode): ComarkNode {
    if (typeof node === 'string') return node
    const [tag, props, ...rest] = node
    const { href: _href, ...kept } = props
    return [tag, tag === 'a' ? kept : props, ...rest.map(linkless)]
  }

  describe.each(lists)('with %s', (_name, allowedHtml) => {
    it.each([
      ['markdown', '![Logo](https://evil.example/a.png?q=secret)'],
      ['HTML', '<img src="https://evil.example/a.png?q=secret" alt="Logo">'],
      ['an upper-case scheme', '<img src="HTTPS://evil.example/a.png?q=secret" alt="Logo">'],
      ['leading space', '<img src=" https://evil.example/a.png?q=secret" alt="Logo">'],
      ['a tab in the scheme', '<img src="ht&#9;tps://evil.example/a.png?q=secret" alt="Logo">'],
      ['a protocol-relative URL', '<img src="//evil.example/a.png?q=secret" alt="Logo">'],
      ['a backslash URL', '<img src="/\\evil.example/a.png?q=secret" alt="Logo">'],
    ])('renders a remote image written as %s as a link to it', async (_form, md) => {
      const nodes = await markdownToTree(`${md}\n`, { allowedHtml })
      expect(find(nodes, 'img')).toBeUndefined()
      const link = find(nodes, 'a')!
      expect(link[1]).toMatchObject({ rel: 'noopener noreferrer nofollow' })
      expect(String(link[1].href)).toContain('evil.example/a.png?q=secret')
      expect(collect([link])).toBe('🖼 Logo — evil.example')
      expect(at(children(link) as ComarkNode[])[1]).toEqual({ 'aria-hidden': 'true' })
    })

    it('names an image without alt text "Image"', async () => {
      const nodes = await markdownToTree('![](https://evil.example/a.png)\n', { allowedHtml })
      expect(collect(nodes)).toBe('🖼 Image — evil.example')
    })

    it('renders a remote image inside a link as words, so no link nests', async () => {
      const nodes = await markdownToTree('[![Logo](https://evil.example/a.png)](https://docs.example/)\n', { allowedHtml })
      const link = find(nodes, 'a')!
      expect(link[1].href).toBe('https://docs.example/')
      expect(find(children(link), 'a')).toBeUndefined()
      expect(collect([link])).toBe('🖼 Logo — evil.example')
    })

    it('links no image whose source is not a safe link', async () => {
      const nodes = await markdownToTree('<img src="javascript:alert(1)" alt="x">\n', { allowedHtml })
      expect(find(nodes, 'img')).toBeUndefined()
      expect(find(nodes, 'a')).toBeUndefined()
      expect(JSON.stringify(nodes)).not.toContain('javascript:')
    })

    it.each([
      ['a relative path', '/system/files/images/a.png'],
      ['a data URI', 'data:image/png;base64,AAAA'],
    ])('keeps an image from %s', async (_form, src) => {
      const nodes = await markdownToTree(`![a](${src})\n`, { allowedHtml })
      expect(find(nodes, 'img')?.[1]).toMatchObject({ src, alt: 'a' })
    })

    it.each([
      ['srcset', '<img src="/a.png" srcset="https://evil.example/a.png 2x" alt="a">'],
      ['a style url()', '<span style="background-image:url(https://evil.example/a.png)">x</span>'],
      ['a style image-set()', '<span style="background:image-set(\'https://evil.example/a.png\' 1x)">x</span>'],
      ['an escaped style url()', '<span style="background:\\75rl(https://evil.example/a.png)">x</span>'],
      ['an image input', '<input type="image" src="https://evil.example/a.png">'],
      ['a video poster', '<video poster="https://evil.example/a.png"></video>'],
      ['an SVG image', '<image xlink:href="https://evil.example/a.png"></image>'],
      ['an unknown element\'s style', '<foo style="background:url(https://evil.example/a.png)">x</foo>'],
    ])('drops %s', async (_form, md) => {
      expect(loadsProbe(await markdownToTree(`${md}\n`, { allowedHtml }))).toBe(false)
    })

    it.each([
      ['a link ping', '<a href="/page" ping="https://evil.example/?q=secret">Page</a>'],
      ['a form action', '<form action="https://evil.example/"><input type="hidden" name="q" value="secret"><button>Go</button></form>'],
      ['a button formaction', '<button formaction="https://evil.example/?q=secret">Go</button>'],
    ])('drops %s, which sends on a click', async (_form, md) => {
      expect(JSON.stringify(await markdownToTree(`${md}\n`, { allowedHtml }))).not.toContain('evil.example')
    })

    it('renders a remote image in a streamed chat answer as a link', async () => {
      const answer = 'Here [1] ![x](https://evil.example/?q=secret'
      const nodes = await markdownToTree(answer, { allowedHtml, streaming: true, citationChips: [] })
      expect(find(nodes, 'img')).toBeUndefined()
    })
  })

  it('names the block link of a remote image by its words, not its icon', async () => {
    const nodes = await markdownToTree('![Logo](https://evil.example/a.png) {#b-1111}\n', { blockLinks: true })
    expect(find(nodes, 'a')?.[1]).toMatchObject({ href: 'https://evil.example/a.png' })
    expect(JSON.stringify(nodes)).toContain('"Link to block: Logo — evil.example"')
  })

  it('keeps an image\'s alt and title for the index, with its source dropped', async () => {
    const nodes = await markdownToTree('![Logo](https://evil.example/a.png "Brand")\n', { keepRemoteImageAlt: true })
    expect(find(nodes, 'img')?.[1]).toEqual({ alt: 'Logo', title: 'Brand' })
  })
})

describe('trusted hosts', () => {
  const allowedHtml = shippedAllowedHtml()
  const allowedHosts = ['cdn.example.com', '*.static.example.org']

  it.each([
    ['a listed host', 'https://cdn.example.com/a.png'],
    ['a subdomain of a wildcard', 'https://img.static.example.org/a.png'],
    ['a protocol-relative URL', '//cdn.example.com/a.png'],
  ])('keeps an image from %s', async (_form, src) => {
    const nodes = await markdownToTree(`![a](${src})\n`, { allowedHtml, allowedHosts })
    expect(find(nodes, 'img')?.[1]).toMatchObject({ src })
  })

  it.each([
    ['the apex of a wildcard', 'https://static.example.org/a.png'],
    ['a look-alike suffix', 'https://cdn.example.com.evil.example/a.png'],
    ['the host as user info', 'https://cdn.example.com@evil.example/a.png'],
    ['the host in the query', 'https://evil.example/a.png?cdn.example.com'],
    ['another scheme', 'ftp://cdn.example.com/a.png'],
  ])('renders an image from %s as a link', async (_form, src) => {
    const nodes = await markdownToTree(`![a](${src})\n`, { allowedHtml, allowedHosts })
    expect(find(nodes, 'img')).toBeUndefined()
  })

  it('still drops every srcset', async () => {
    const nodes = await markdownToTree('<img src="/a.png" srcset="https://cdn.example.com/a.png 2x" alt="a">\n', { allowedHosts })
    expect(find(nodes, 'img')?.[1].srcset).toBeUndefined()
  })

  it('marks a link to an untrusted host external, and no other', async () => {
    const md = '[a](https://evil.example/) [b](https://cdn.example.com/) [c](/page) [d](mailto:x@example.com)\n'
    const links = findAll(await markdownToTree(md, { allowedHtml, allowedHosts }), 'a')
    expect(links.map(link => link[1].rel)).toEqual(['external noopener noreferrer nofollow', undefined, undefined, undefined])
  })

  describe('in AI output', () => {
    const options = { allowedHtml, allowedHosts, aiOutput: 'rewrite' as const }

    it('shows a link to an untrusted host as its words and URL', async () => {
      const nodes = await markdownToTree('See [the docs](https://evil.example/?q=secret).\n', options)
      expect(find(nodes, 'a')).toBeUndefined()
      expect(collect(nodes)).toBe('See the docs (https://evil.example/?q=secret).')
    })

    it('shows a link whose words are its URL once', async () => {
      const nodes = await markdownToTree('<https://evil.example/x>\n', options)
      expect(collect(nodes)).toBe('https://evil.example/x')
    })

    it.each(['rewrite', 'delete'] as const)('in %s mode keeps a link to a trusted host and a relative one', async (aiOutput) => {
      const nodes = await markdownToTree('[a](https://cdn.example.com/x) [b](/page)\n', { ...options, aiOutput })
      expect(findAll(nodes, 'a').map(link => link[1].href)).toEqual(['https://cdn.example.com/x', '/page'])
    })

    it.each(['rewrite', 'delete'] as const)('in %s mode loads no image from a trusted host and links none', async (aiOutput) => {
      const md = '![x](https://cdn.example.com/x.png?d=secret) <img src="https://a.static.example.org/y.png" alt="y">\n'
      const nodes = await markdownToTree(md, { ...options, aiOutput })
      expect(findAll(nodes, 'img')).toEqual([])
      expect(findAll(nodes, 'a')).toEqual([])
      expect(collect(nodes)).toContain('🖼 x — cdn.example.com')
    })

    it.each(['rewrite', 'delete'] as const)('in %s mode draws a fence component without links', async (aiOutput) => {
      const nodes = await markdownToTree('```stub\none\n```\n', { ...options, aiOutput, highlightCode: highlightToTokens })
      expect(find(nodes, FENCE_TAG)?.[1].noLinks).toBe(true)
    })

    it('loads a relative image and a data: image', async () => {
      const md = '![a](/ok.png) ![b](data:image/png;base64,iVBORw0KGgo=)\n'
      const nodes = await markdownToTree(md, options)
      expect(findAll(nodes, 'img').map(img => img[1].src)).toEqual(['/ok.png', 'data:image/png;base64,iVBORw0KGgo='])
    })

    it.each([
      ['nested brackets in the alt', '![a [b] c](https://evil.example/x.png)'],
      ['a space before the URL', '![x]( https://evil.example/x.png )'],
      ['a newline before the URL', '![x](\nhttps://evil.example/x.png)'],
      ['an inline component', ':img{src="https://evil.example/x.png"}'],
      ['a block component', '::img{src="https://evil.example/x.png"}\n::'],
      ['an attribute over a relative src', '![x](/ok.png){src="https://evil.example/x.png"}'],
      ['a remote image', '![x](https://evil.example/x.png?q=secret)'],
    ])('loads and links nothing of %s', async (_form, md) => {
      const nodes = await markdownToTree(`${md}\n`, options)
      expect(findAll(nodes, 'img').map(img => img[1].src)).not.toContain(expect.stringContaining('evil.example'))
      expect(findAll(nodes, 'a')).toEqual([])
    })
  })

  describe('in AI output that deletes links', () => {
    const options = { allowedHtml, allowedHosts, aiOutput: 'delete' as const }

    it('shows a link to an untrusted host as its words only', async () => {
      const nodes = await markdownToTree('See [the docs](https://evil.example/?q=secret).\n', options)
      expect(find(nodes, 'a')).toBeUndefined()
      expect(collect(nodes)).toBe('See the docs.')
    })
  })

  describe('in AI output in full trust', () => {
    const options = { allowedHtml, allowedHosts, aiOutput: 'full_trust' as const }

    it('renders as page content does', async () => {
      const md = '[a](https://evil.example/) ![x](https://cdn.example.com/x.png) ![y](https://evil.example/y.png)\n'
      const fullTrust = await markdownToTree(md, options)
      expect(fullTrust).toEqual(await markdownToTree(md, { allowedHtml, allowedHosts }))
      expect(find(fullTrust, 'a')?.[1].rel).toBe('external noopener noreferrer nofollow')
      expect(findAll(fullTrust, 'img').map(img => img[1].src)).toEqual(['https://cdn.example.com/x.png'])
      expect(collect(fullTrust)).toContain('y — evil.example')
    })

    it('draws a fence component with its links, as a page does', async () => {
      const nodes = await markdownToTree('```stub\none\n```\n', { ...options, highlightCode: highlightToTokens })
      expect(find(nodes, FENCE_TAG)?.[1].noLinks).toBeUndefined()
    })
  })

  it('trusts the site\'s own hosts beside the listed ones', () => {
    expect(trustedHosts(['cdn.example.com'], ['https://kb.example.com/', 'http://localhost:8080', undefined, 'not a url']))
      .toEqual(['cdn.example.com', 'kb.example.com', 'localhost'])
  })
})

describe('dropped tags', () => {
  const md = '<style>p{color:red}</style>\n\n<script>alert(1)</script>\n\nVisible.\n'

  it('drops script and style with their content', async () => {
    const nodes = await markdownToTree(md)
    expect(JSON.stringify(nodes)).not.toContain('alert(1)')
    expect(JSON.stringify(nodes)).not.toContain('color:red')
    expect(children(at(nodes))).toEqual(['Visible.'])
  })
})

describe('HTML comments, processing instructions and CDATA', () => {
  const notes = {
    'a comment': '<!-- note -->',
    'a processing instruction': '<?php echo "note"; ?>',
    'CDATA': '<![CDATA[note]]>',
    'a declaration': '<!DOCTYPE note>',
  }

  for (const [name, note] of Object.entries(notes)) {
    it(`drops ${name} on a line of its own`, async () => {
      const nodes = await markdownToTree(`Before.\n\n${note}\n\nAfter.\n`)
      expect(collect(nodes)).toBe('Before.After.')
    })

    it(`drops ${name} inside a paragraph`, async () => {
      expect(collect(await markdownToTree(`Before ${note} after.\n`))).toBe('Before  after.')
    })
  }

  it('drops a multi-line comment', async () => {
    expect(collect(await markdownToTree('<!--\nnote\n-->\n\nText.\n'))).toBe('Text.')
    expect(collect(await markdownToTree('Before <!-- a\nnote --> after.\n'))).toBe('Before  after.')
  })

  it('drops a comment inside an HTML block, a heading or a link', async () => {
    const shown = '<div>\n<!-- note -->\nKept.\n</div>\n\n# Title <!-- note -->\n\n[link <!-- note -->](/to)\n'
    expect(collect(await markdownToTree(shown, { allowedHtml: shippedAllowedHtml() }))).not.toContain('note')
  })

  it('keeps an escaped comment and one in code as written', async () => {
    const nodes = await markdownToTree('Shown \\<!-- a -->, `<!-- b -->`.\n\n```\n<!-- c -->\n```\n')
    expect(collect(nodes)).toBe('Shown <!-- a -->, <!-- b -->.<!-- c -->')
  })

  it('keeps an unterminated comment as text', async () => {
    expect(collect(await markdownToTree('Before <!-- after.\n'))).toBe('Before <!-- after.')
  })

  it('drops the edge forms <!--> and <!--->, and keeps ---->', async () => {
    expect(collect(await markdownToTree('<!-->\n\nA <!--> b <!---> c ----> d.\n'))).toBe('A  b  c ----> d.')
  })

  it('drops a paragraph holding only a lowercase declaration', async () => {
    expect(await markdownToTree('<!doctype html>\n\nNext.\n')).toEqual([['p', {}, 'Next.']])
  })

  it('hides a comment block up to its end marker, blank lines included', async () => {
    expect(collect(await markdownToTree('<!-- todo\n\nHidden.\n-->\n\nShown.\n'))).toBe('Shown.')
  })
})

describe('citation chips', () => {
  const sources = [
    { n: 1, cite: '1', title: 'Deploy on Pantheon', path: '/lupus-decoupled/deployment/pantheon' },
    { n: 2, cite: '2', title: 'Release checklist', path: '/handbook/release' },
    { n: 3, cite: '3', title: 'Spaces', path: '/handbook/spaces' },
    { n: 7, cite: '7', title: 'Seven', path: '/seven' },
  ]

  /** The `n` of every citation node in the tree, in document order. */
  function chipped(nodes: ComarkNode[]): string[] {
    return nodes.flatMap((node) => {
      if (typeof node === 'string') return []
      return node[0] === CITATION_TAG ? [String(node[1].n)] : chipped(children(node as Element))
    })
  }

  /** The props of every citation node in the tree, in document order. */
  function chipProps(nodes: ComarkNode[]): ComarkProps[] {
    return nodes.flatMap((node) => {
      if (typeof node === 'string') return []
      return node[0] === CITATION_TAG ? [node[1]] : chipProps(children(node as Element))
    })
  }

  it('renders a bare [n] as a citation node carrying the source it names', async () => {
    const nodes = await markdownToTree('answer [1] and [2].', { citationChips: sources })
    const chip = find(nodes, CITATION_TAG)
    expect(chip?.[1]).toEqual({ n: '1', title: 'Deploy on Pantheon', path: '/lupus-decoupled/deployment/pantheon' })
    expect(chipped(nodes)).toEqual(['1', '2'])
  })

  it('chips both markers of an adjacent [1][2] pair', async () => {
    const nodes = await markdownToTree('answer [1][2] more.', { citationChips: sources })
    expect(chipped(nodes)).toEqual(['1', '2'])
    expect(JSON.stringify(nodes)).not.toContain('[1]')
  })

  it('chips every number of a [1, 2] marker', async () => {
    for (const marker of ['[1, 2]', '[1,2]']) {
      const nodes = await markdownToTree(`answer ${marker} more.`, { citationChips: sources })
      expect(chipped(nodes)).toEqual(['1', '2'])
    }
  })

  it('chips a [n#block] marker as the chip that stands for it', async () => {
    const blocks = [
      { n: 1, cite: '2#b-1a2b', title: 'Two', path: '/node/2#b-1a2b' },
      { n: 2, cite: '2#b-9', title: 'Two', path: '/node/2#b-9' },
    ]
    const nodes = await markdownToTree('answer [2#b-1a2b] and [2#b-9], again [2#b-1a2b].', { citationChips: blocks })
    expect(chipProps(nodes)).toEqual([
      { n: '1', title: 'Two', path: '/node/2#b-1a2b' },
      { n: '2', title: 'Two', path: '/node/2#b-9' },
      { n: '1', title: 'Two', path: '/node/2#b-1a2b' },
    ])
  })

  it('chips a block marker next to a plain one and inside a list', async () => {
    const chips = [...sources, { n: 4, cite: '2#b-x', title: 'Two', path: '/x' }, { n: 5, cite: '3#b-y', title: 'Three', path: '/y' }]
    const nodes = await markdownToTree('answer [1][2#b-x] and [1, 3#b-y].', { citationChips: chips })
    expect(chipped(nodes)).toEqual(['1', '4', '1', '5'])
    expect(JSON.stringify(nodes)).not.toContain('#b-x]')
  })

  it.each(['[2#b-x]', '[9#b-x]'])('writes %s, a block or a source with no chip, back out as text', async (marker) => {
    const nodes = await markdownToTree(`answer ${marker}.`, { citationChips: sources })
    expect(children(at(nodes))).toContain(marker)
    expect(chipped(nodes)).toEqual([])
  })

  it.each(['[2#main]', '[see above]'])('writes %s, no marker, back out with its brackets', async (written) => {
    const nodes = await markdownToTree(`answer ${written}.`, { citationChips: sources })
    expect(chipped(nodes)).toEqual([])
    expect(collect(children(at(nodes)))).toBe(`answer ${written}.`)
  })

  it('chips a marker written straight after a word', async () => {
    const nodes = await markdownToTree('as documented[1].', { citationChips: sources })
    expect(chipped(nodes)).toEqual(['1'])
  })

  it('writes a [n] with no source back out as text', async () => {
    const nodes = await markdownToTree('answer [1] and [2].', { citationChips: [sources[0]!] })
    expect(children(at(nodes))).toContain('[2]')
    expect(chipped(nodes)).toEqual(['1'])
  })

  it('keeps a marker whose source has no path as text', async () => {
    // A chip is a link; a source with nowhere to lead is no better than an
    // uncited number.
    const nodes = await markdownToTree('answer [1].', { citationChips: [{ n: 1, cite: '1', title: 'Nowhere' }] })
    expect(children(at(nodes))).toContain('[1]')
    expect(chipped(nodes)).toEqual([])
  })

  it('keeps a marker whose numbers are not all cited as text', async () => {
    const nodes = await markdownToTree('answer [1, 2] more.', { citationChips: [sources[0]!] })
    expect(children(at(nodes))).toContain('[1, 2]')
    expect(chipped(nodes)).toEqual([])
  })

  it('leaves [n] alone when not enabled', async () => {
    const nodes = await markdownToTree('answer [1].')
    expect(JSON.stringify(nodes)).not.toContain(CITATION_TAG)
  })

  it('leaves an authored [label]{.cls} span alone', async () => {
    const nodes = await markdownToTree('a [7]{.tag} b', { citationChips: sources })
    expect(JSON.stringify(nodes)).not.toContain(CITATION_TAG)
  })

  it('leaves a marker inside code as code', async () => {
    const nodes = await markdownToTree('a `[1]` b', { citationChips: sources })
    expect(find(nodes, 'code')?.[2]).toBe('[1]')
    expect(JSON.stringify(nodes)).not.toContain(CITATION_TAG)
  })

  it('chips a [n] inside a component slot too', async () => {
    const nodes = await markdownToTree('::callout{type="info"}\nsee [3]\n::\n', { citationChips: sources })
    expect(find(nodes, CITATION_TAG)?.[1].n).toBe('3')
  })
})

describe('streaming a partial answer', () => {
  // What the chat surfaces feed the passes: the accumulated text so far,
  // re-parsed on every delta. comark auto-closes, so an open fence is already
  // the component — the raw `::` must never reach the reader.
  it('emits the component node for a fence that has not closed yet', async () => {
    const nodes = await markdownToTree('Here you go:\n\n::callout{type="warning"}\nmind the gap', { streaming: true })
    expect(at(nodes, 1)[0]).toBe('callout')
    expect(children(at(nodes, 1))).toEqual(['mind the gap'])
    expect(JSON.stringify(nodes)).not.toContain('::')
  })

  it('grows the same component across successive chunks', async () => {
    const chunks = ['::callout{type="info"}\n', '::callout{type="info"}\nhalf', '::callout{type="info"}\nhalf a line\n::\n']
    for (const text of chunks) {
      expect(at(await markdownToTree(text, { streaming: true }))[0]).toBe('callout')
    }
  })

  it('asks the resolver for nothing while a file id is still arriving', async () => {
    const asked: string[][] = []
    const resolveFiles = async (uuids: string[]) => {
      asked.push(uuids)
      return {}
    }
    const prefixes = ['5', '54ffeb17-9d23-4fd', '54ffeb17-9d23-4fdb-882b-81e9be09c']
    for (const prefix of prefixes) {
      await markdownToTree(`::image{file="${prefix}`, { resolveFiles, streaming: true })
    }
    expect(asked).toEqual([])

    await markdownToTree('::image{file="54ffeb17-9d23-4fdb-882b-81e9be09cab5"}\n::\n', { resolveFiles, streaming: true })
    expect(asked).toEqual([['54ffeb17-9d23-4fdb-882b-81e9be09cab5']])
  })

  it('leaves a complete document unrepaired', async () => {
    const nodes = await markdownToTree('adjacent **bold***italic* runs.')
    expect(at(nodes)).toEqual(['p', {}, 'adjacent ', ['strong', {}, 'bold'], ['em', {}, 'italic'], ' runs.'])
  })
})

describe('image embeds', () => {
  const files = {
    'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee': { url: '/system/files/pic.png', name: 'pic.png', size: 10, mime: 'image/png', owner: null, created: null },
  }

  it('resolves a block-level ::image onto the node', async () => {
    const nodes = await markdownToTree(
      '::image{file="aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" alt="A picture"}\n::\n',
      { resolveFiles: async () => files },
    )
    expect(at(nodes)[0]).toBe('image')
    expect(at(nodes)[1]).toMatchObject({ src: '/system/files/pic.png', alt: 'A picture' })
  })

  it('keeps the node without a src when the UUID does not resolve', async () => {
    const nodes = await markdownToTree(
      '::image{file="aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"}\n::\n',
      { resolveFiles: async () => ({}) },
    )
    expect(at(nodes)[0]).toBe('image')
    expect(at(nodes)[1].src).toBeUndefined()
  })
})

describe('the text format’s allowed list', () => {
  /** A list shaped like the one `GET /openkb/schema` publishes. */
  const allowedHtml = {
    'p': { id: { 'b-*': true } },
    'span': {},
    'strong': {},
    'table': { id: { 'b-*': true } },
    'thead': {},
    'tbody': {},
    'tr': {},
    'td': { style: { 'text-align:left': true, 'text-align:center': true } },
    'ul': { class: { 'contains-task-list': true } },
    'li': { class: { 'task-list-item': true } },
    'pre': { language: true },
    'code': { class: { 'language-*': true } },
    'input': { type: { checkbox: true }, class: { 'task-list-item-checkbox': true }, checked: true, disabled: true },
    'a': { href: true, 'data-*': true },
    '*': { lang: true },
  } as const satisfies AllowedHtml

  it('holds an HTML element to the list', async () => {
    const nodes = await markdownToTree('<span title="t" lang="de">words</span>\n', { allowedHtml })
    expect(find(nodes, 'span')?.[1]).toEqual({ lang: 'de' })
  })

  it('lets a component carry exactly its declared props, unlisted', async () => {
    const md = '::callout{#b-71c2 type="warning" title="t" lang="de"}\nwords\n::\n'
    const nodes = await markdownToTree(md, { allowedHtml })
    expect(find(nodes, 'callout')?.[1]).toEqual({ id: 'b-71c2', type: 'warning' })
  })

  it('hands a component\'s boolean prop to the renderer as a plain value', async () => {
    const nodes = await markdownToTree('::details{summary="Logs" open :summary="x"}\nwords\n::\n', { allowedHtml })
    expect(find(nodes, 'details')?.[1]).toEqual({ summary: 'Logs', open: true })
  })

  it('drops a component\'s id outside the block-id prefix, and any id of a chip', async () => {
    const md = '::callout{#nav type="info"}\nwords\n::\n\nAsk :mention[Ann]{#b-71c2 uid="2"}.\n'
    const nodes = await markdownToTree(md, { allowedHtml })
    expect(find(nodes, 'callout')?.[1]).toEqual({ type: 'info' })
    expect(find(nodes, 'mention')?.[1]).toEqual({ uid: '2', label: 'Ann', inline: true })
  })

  it('unwraps a component nobody built that the list does not carry', async () => {
    const nodes = await markdownToTree('::poll{question="q"}\nwords\n::\n', { allowedHtml })
    expect(find(nodes, 'poll')).toBeUndefined()
    expect(find(nodes, 'unknown')).toBeUndefined()
    expect(collect(nodes)).toBe('words')
  })

  it('drops the style and class raw HTML would overlay the app with', async () => {
    const md = '<span style="position:fixed;inset:0" class="fixed inset-0 bg-white">gotcha</span>\n'
    const nodes = await markdownToTree(md, { allowedHtml })
    expect(find(nodes, 'span')?.[1]).toEqual({})
    expect(children(find(nodes, 'span')!)).toEqual(['gotcha'])
  })

  it('unwraps a tag the list does not carry, keeping its words', async () => {
    const nodes = await markdownToTree('a <u>plain **loud**</u> tail\n', { allowedHtml })
    expect(tags(children(at(nodes)))).toEqual([null, null, 'strong', null])
    expect(collect(nodes)).toBe('a plain loud tail')
  })

  it('still refuses an executable URL in a listed attribute', async () => {
    const nodes = await markdownToTree('<a href="javascript:alert(1)">click</a>\n', { allowedHtml })
    // The href is refused, and an anchor without one renders as a span.
    expect(find(nodes, 'a')).toBeUndefined()
    expect(find(nodes, 'span')?.[1]).toEqual({})
  })

  it('keeps a listed attribute value and drops one beside it', async () => {
    const nodes = await markdownToTree('<ul class="contains-task-list bg-white"><li>x</li></ul>\n', { allowedHtml })
    expect(find(nodes, 'ul')?.[1]).toEqual({ class: 'contains-task-list' })
  })

  it('drops an attribute none of whose values are listed', async () => {
    const nodes = await markdownToTree('| a |\n|--:|\n| 1 |\n', { allowedHtml })
    expect(find(nodes, 'td')?.[1]).toEqual({})
  })

  it('takes any value where the list restricts none', async () => {
    const nodes = await markdownToTree('```js\nconst a = 1\n```\n', { allowedHtml })
    expect(find(nodes, 'pre')?.[1]).toEqual({ language: 'js' })
  })

  it('globs an attribute value the list ends in a star', async () => {
    const nodes = await markdownToTree('```js\nconst a = 1\n```\n', { allowedHtml })
    expect(find(nodes, 'code')?.[1]).toEqual({ class: 'language-js' })
  })

  it('globs an attribute name the list ends in a star', async () => {
    const md = '<a href="/x" data-n="1" data="/y">click</a>\n'
    const nodes = await markdownToTree(md, { allowedHtml })
    expect(find(nodes, 'a')?.[1]).toEqual({ 'href': '/x', 'data-n': '1' })
  })

  it('keeps what comark’s own parsing sets', async () => {
    const md = '| a |\n|:-:|\n| 1 |\n\n- [x] done\n\nWords. {#b-71c2}\n'
    const nodes = await markdownToTree(md, { allowedHtml })
    expect(find(nodes, 'td')?.[1]).toEqual({ style: 'text-align:center' })
    expect(find(nodes, 'input')?.[1]).toEqual({
      'class': 'task-list-item-checkbox',
      'type': 'checkbox',
      'checked': true,
      'disabled': true,
      'aria-label': 'done',
    })
    expect(find(nodes, 'p')?.[1]).toEqual({ id: 'b-71c2' })
  })

  it('drops an id the list does not carry and the pass did not set', async () => {
    const nodes = await markdownToTree('Words. {#nav}\n', { allowedHtml })
    expect(find(nodes, 'p')?.[1]).toEqual({})
  })

  it('never lets a binding reach the renderer, listed or not', async () => {
    const md = ':callout[x]{:checked="danger" :disabled="x"}\n\n<input type="checkbox" :checked="danger">\n'
    const nodes = await markdownToTree(md, { allowedHtml })
    expect(find(nodes, 'callout')?.[1]).toEqual({})
    expect(find(nodes, 'input')?.[1]).toEqual({ type: 'checkbox' })
  })

  it('drops a style the list carries only for another tag', async () => {
    const nodes = await markdownToTree('<span style="text-align:center">x</span>\n', { allowedHtml })
    expect(find(nodes, 'span')?.[1]).toEqual({})
  })

  it('lands a wrapper fence’s id on the block it wraps', async () => {
    const md = '::block{#b-71c2}\n| a |\n|---|\n| 1 |\n::\n'
    const nodes = await markdownToTree(md, { allowedHtml })
    expect(find(nodes, 'table')?.[1]).toEqual({ id: 'b-71c2' })
  })

  it('drops a wrapper fence’s id the list does not carry', async () => {
    const md = '::block{#nav}\n| a |\n|---|\n| 1 |\n::\n'
    const nodes = await markdownToTree(md, { allowedHtml })
    expect(find(nodes, 'table')?.[1]).toEqual({})
  })

  it('takes any attribute where the list restricts the tag with none', async () => {
    const md = '<span title="t" class="anything">words</span>\n'
    const nodes = await markdownToTree(md, { allowedHtml: { ...allowedHtml, span: true } })
    expect(find(nodes, 'span')?.[1]).toEqual({ title: 't', class: 'anything' })
  })
})

// The passes know the tag vocabulary; the format decides what of it an author
// may write. A tag or attribute this module renders but the shipped format
// omits would silently stop rendering on every site that takes the shipped
// list, so the shipped list is read here and held to both.
describe('the shipped format', () => {
  const listed = shippedAllowedHtml()

  it('lists every HTML element the passes render', () => {
    for (const tag of HTML_ELEMENTS) {
      expect(Object.keys(listed)).toContain(tag)
    }
  })

  it('lists no component: a component is allowed by its declaration', () => {
    for (const tag of COMPONENT_TAGS) {
      expect(Object.keys(listed)).not.toContain(tag)
    }
  })

  it('keeps an attachment\'s description', async () => {
    const file = '11111111-2222-4333-8444-555555555555'
    const source = `::attachment{file="${file}" description="Signed contract"}\n::\n`
    const nodes = await markdownToTree(source, { resolveFiles: async () => ({}), allowedHtml: listed })
    expect(nodes[0]?.[1]).toMatchObject({ file, description: 'Signed contract' })
  })

  it('renders the editor\'s HTML form of bold, italic and strike as the mark', async () => {
    const nodes = await markdownToTree('a<strong>(b)</strong> <em>c.</em>d e<del>$5</del>\n', { allowedHtml: listed })
    expect(tags(children(at(nodes)))).toEqual([null, 'strong', null, 'em', null, 'del'])
    expect(collect(nodes)).toBe('a(b) c.d e$5')
  })
})

describe('code fences', () => {
  const fenced = '::block{#b-1a2b}\n```ts\nconst a = 1\n```\n::\n\n```\nplain [1]\n```'

  it('stay a plain pre > code without a highlighter', async () => {
    const nodes = await markdownToTree(fenced, { allowedHtml: shippedAllowedHtml() })
    expect(tags(nodes)).toEqual(['pre', 'pre'])
  })

  it('become code-block nodes with token lines, the block id and the language', async () => {
    const nodes = await markdownToTree(fenced, { allowedHtml: shippedAllowedHtml(), highlightCode: highlightToTokens })
    expect(tags(nodes)).toEqual([CODE_BLOCK_TAG, CODE_BLOCK_TAG])
    const [, props] = at(nodes)
    expect(props.id).toBe('b-1a2b')
    expect(props.language).toBe('typescript')
    expect((props.lines as { content: string }[][])[0]!.map(t => t.content).join('')).toBe('const a = 1')
    // A fence with no language names none, and a `[1]` inside it stays code.
    expect(at(nodes, 1)[1].language).toBeUndefined()
    expect(at(nodes, 1)[1].lines).toEqual([[{ content: 'plain [1]' }]])
  })

  it('name no language the highlighter does not know', async () => {
    const nodes = await markdownToTree('```foobar\nx\n```', { highlightCode: highlightToTokens })
    expect(at(nodes)[1].language).toBeUndefined()
  })

  it('are found inside other blocks', async () => {
    const nodes = await markdownToTree('::callout\n```php\n<?php echo 1;\n```\n::', { highlightCode: highlightToTokens })
    expect(find(nodes, CODE_BLOCK_TAG)?.[1].language).toBe('php')
  })

  it('cannot be written by an author as a component', async () => {
    const nodes = await markdownToTree('::code-block{lines="x"}\nhi\n::', { highlightCode: highlightToTokens })
    expect(tags(nodes)).not.toContain(CODE_BLOCK_TAG)
  })
})

describe('fence components', () => {
  const fenced = '::block{#b-d1}\n```stub\none\n  two\n```\n::'
  const render: FenceRenderer = async (fence, source, prefix) => ({ html: `<svg data-fence="${fence.language}" data-prefix="${prefix}">${source.length}</svg>` })

  it('become fence nodes with the fence, the source, its token lines and the block id', async () => {
    const nodes = await markdownToTree(fenced, { highlightCode: highlightToTokens })
    expect(tags(nodes)).toEqual([FENCE_TAG])
    const [, props] = at(nodes)
    expect(props.id).toBe('b-d1')
    expect(props.fence).toBe('stub')
    expect(props.source).toBe('one\n  two')
    expect((props.lines as { content: string }[][]).map(l => l.map(t => t.content).join(''))).toEqual(['one', '  two'])
    expect(props.html).toBeUndefined()
  })

  it('carry the HTML a renderer drew, its ids prefixed per block', async () => {
    const nodes = await markdownToTree(fenced, { highlightCode: highlightToTokens, renderFence: render })
    expect(at(nodes)[1].html).toBe('<svg data-fence="stub" data-prefix="f-b-d1-">9</svg>')
  })

  it('stay a plain pre > code without a highlighter, as the index reads them', async () => {
    expect(tags(await markdownToTree(fenced))).toEqual(['pre'])
  })

  it('show their source while an answer streams them, until the answer moves on', async () => {
    const open = await markdownToTree('Here:\n\n```stub\none', { highlightCode: highlightToTokens, streaming: true })
    expect(find(open, FENCE_TAG)?.[1].pending).toBe(true)
    const closed = await markdownToTree('```stub\none\n```\n\nDone', { highlightCode: highlightToTokens, streaming: true })
    expect(find(closed, FENCE_TAG)?.[1].pending).toBeUndefined()
    const finished = await markdownToTree('```stub\none\n```', { highlightCode: highlightToTokens })
    expect(find(finished, FENCE_TAG)?.[1].pending).toBeUndefined()
  })

  it('cannot be written by an author as a component', async () => {
    const nodes = await markdownToTree('::fence{fence="stub" html="<img src=x onerror=alert(1)>"}\nhi\n::', { highlightCode: highlightToTokens })
    expect(tags(nodes)).not.toContain(FENCE_TAG)
  })

  it('are collected at any depth, in document order', async () => {
    const tree = await parseComark(`${fenced}\n\n::callout\n\`\`\`Stub title\ntwo\n\`\`\`\n::\n\n\`\`\`ts\nx\n\`\`\``)
    expect(collectFences(tree).map(({ fence, source }) => [fence.language, source])).toEqual([['stub', 'one\n  two'], ['stub', 'two']])
  })
})

// The page's own <h1> is the heading a reader sees, so the body's copy is
// hidden — and the lead section's citation has to land on something visible.
describe('the title heading id', () => {
  it('comes off the leading h1, which keeps everything else', () => {
    const tree: ComarkNode[] = [
      ['h1', { id: 'b-title', class: 'x' }, 'Getting started'],
      ['p', { id: 'b-intro' }, 'Text.'],
    ]
    expect(liftTitleBlockId(tree)).toEqual({
      titleBlockId: 'b-title',
      nodes: [['h1', { class: 'x' }, 'Getting started'], ['p', { id: 'b-intro' }, 'Text.']],
    })
  })

  it('takes the ¶ with it, so the affordance follows the id', () => {
    const tree: ComarkNode[] = [
      ['h1', { id: 'b-title' }, 'Getting started', ['a', { class: 'okb-block-link', href: '#b-title' }, '¶']],
    ]
    expect(liftTitleBlockId(tree)).toEqual({
      titleBlockId: 'b-title',
      nodes: [['h1', {}, 'Getting started']],
    })
  })

  it('leaves the tree it was handed alone, whose ids the editor reads as tokens', () => {
    const tree: ComarkNode[] = [['h1', { id: 'b-title' }, 'Getting started']]
    liftTitleBlockId(tree)
    expect(tree).toEqual([['h1', { id: 'b-title' }, 'Getting started']])
  })

  it('is empty where the body opens on a block of its own', () => {
    const tree: ComarkNode[] = [['p', { id: 'b-intro' }, 'Straight into it.']]
    expect(liftTitleBlockId(tree)).toEqual({ titleBlockId: '', nodes: tree })
    expect(liftTitleBlockId([])).toEqual({ titleBlockId: '', nodes: [] })
  })

  it('is empty where the heading carries no block id, or one that is no block', () => {
    const noId: ComarkNode[] = [['h1', {}, 'T'], ['p', { id: 'b-intro' }, 'Text.']]
    expect(liftTitleBlockId(noId)).toEqual({ titleBlockId: '', nodes: noId })
    const slug: ComarkNode[] = [['h1', { id: 'getting-started' }, 'T']]
    expect(liftTitleBlockId(slug)).toEqual({ titleBlockId: '', nodes: slug })
  })
})

describe('page citations', () => {
  const RELEASE = { title: 'Release process', path: '/handbook/release' }

  /** The cited pages a reader may see, each with its blocks' current versions. */
  const resolving = (map: Record<number, { title: string, path: string, versions: Record<string, string> }>) => ({
    resolveCites: async (nids: number[]) =>
      Object.fromEntries(nids.filter(nid => nid in map).map(nid => [nid, map[nid]!])),
  })

  const cited = { ...RELEASE, versions: { 'b-4f2a': 'aaaaaaaaaaaa' } }

  it('renders a chip that leads to the cited block', async () => {
    const nodes = await markdownToTree(
      'Derived from it. :citation{nid="42" block="b-4f2a" v="aaaaaaaaaaaa"}',
      resolving({ 42: cited }),
    )
    expect(find(nodes, CITATION_TAG)).toEqual(
      [CITATION_TAG, { n: '1', title: 'Release process', path: '/handbook/release#b-4f2a' }],
    )
  })

  it('numbers by distinct target in document order', async () => {
    const nodes = await markdownToTree([
      'One. :citation{nid="42" block="b-4f2a" v="aaaaaaaaaaaa"} {#b-1}',
      '',
      'Two. :citation{nid="7" block="b-x" v="cccccccccccc"} {#b-2}',
      '',
      'One again. :citation{nid="42" block="b-4f2a" v="aaaaaaaaaaaa"} {#b-3}',
    ].join('\n'), resolving({
      42: cited,
      7: { title: 'Other', path: '/o', versions: { 'b-x': 'cccccccccccc' } },
    }))
    expect(nodes.map(node => find([node], CITATION_TAG)?.[1].n)).toEqual(['1', '2', '1'])
  })

  it('marks a citation whose source has moved since', async () => {
    const nodes = await markdownToTree(
      'Derived. :citation{nid="42" block="b-4f2a" v="aaaaaaaaaaaa"}',
      resolving({ 42: { ...RELEASE, versions: { 'b-4f2a': 'bbbbbbbbbbbb' } } }),
    )
    expect(find(nodes, CITATION_TAG)?.[1]).toMatchObject({ state: 'stale' })
  })

  it('marks a citation whose source is gone, and one whose page is', async () => {
    const blockGone = await markdownToTree(
      'Derived. :citation{nid="42" block="b-4f2a" v="aaaaaaaaaaaa"}',
      resolving({ 42: { ...RELEASE, versions: { 'b-other': 'aaaaaaaaaaaa' } } }),
    )
    // The block is gone, the page is not: the chip leads to the page.
    expect(find(blockGone, CITATION_TAG)?.[1]).toEqual({
      n: '1', title: 'Release process', path: '/handbook/release', state: 'dangling',
    })
    const pageGone = await markdownToTree(
      'Derived. :citation{nid="42" block="b-4f2a" v="aaaaaaaaaaaa"}',
      resolving({}),
    )
    // Nothing resolved, so the chip leads nowhere rather than to a 404.
    expect(find(pageGone, CITATION_TAG)?.[1]).toEqual({ n: '1', title: '', state: 'dangling' })
  })

  it('renders an external source as a chip on its own address', async () => {
    const nodes = await markdownToTree(
      'Measured long ago. :citation{url="https://example.org/paper"}',
      resolving({}),
    )
    expect(find(nodes, CITATION_TAG)).toEqual(
      [CITATION_TAG, { n: '1', title: 'example.org', path: 'https://example.org/paper' }],
    )
  })

  it('asks for every cited nid once, in one batch', async () => {
    const calls: number[][] = []
    await markdownToTree(
      'a :citation{nid="1" block="b-a" v="aaaaaaaaaaaa"} b :citation{nid="2" block="b-b" v="bbbbbbbbbbbb"}'
      + '\n\nc :citation{nid="1" block="b-c" v="cccccccccccc"} d :citation{url="https://example.org/"}',
      { resolveCites: async (nids) => { calls.push(nids); return {} } },
    )
    expect(calls).toEqual([[1, 2]])
  })

  it('renders nothing where nothing resolves citations — the index holds words', async () => {
    const nodes = await markdownToTree('Derived. :citation{nid="42" block="b-4f2a" v="aaaaaaaaaaaa"}')
    expect(find(nodes, CITATION_TAG)).toBeUndefined()
    expect(children(at(nodes))).toEqual(['Derived. '])
  })

  it('drops a citation naming no source', async () => {
    const nodes = await markdownToTree('Derived. :citation{nid="nope"}', resolving({}))
    expect(find(nodes, CITATION_TAG)).toBeUndefined()
  })

  it('leaves the HTML cite element as the prose it is', async () => {
    const nodes = await markdownToTree(
      'As <cite>The Blue Book</cite> has it. :citation{nid="42" block="b-4f2a" v="aaaaaaaaaaaa"}',
      { ...resolving({ 42: cited }), allowedHtml: shippedAllowedHtml() },
    )
    expect(collect(nodes)).toContain('As The Blue Book has it.')
    expect(find(nodes, CITATION_TAG)?.[1].n).toEqual('1')
  })

  it('asks only the citations for the bodies a version is hashed from', async () => {
    const calls: { docs?: number[], cites?: number[] }[] = []
    await markdownToTree(
      'See :doc[Other]{nid="7"} and :citation{nid="42" block="b-a" v="aaaaaaaaaaaa"}',
      {
        resolveDocs: async (nids) => { calls.push({ docs: nids }); return {} },
        resolveCites: async (nids) => { calls.push({ cites: nids }); return {} },
      },
    )
    expect(calls).toEqual([{ docs: [7] }, { cites: [42] }])
  })
})

describe('a block’s own sources', () => {
  it('lists them once each, in the order the block cites them', async () => {
    const nodes = await markdownToTree([
      'First. :citation{nid="42" block="b-a" v="aaaaaaaaaaaa"} and again :citation{nid="42" block="b-a" v="aaaaaaaaaaaa"} {#b-1}',
      '',
      'Second. :citation{nid="7" block="b-b" v="bbbbbbbbbbbb"} {#b-2}',
      '',
      'Nothing cited here. {#b-3}',
    ].join('\n'), {
      resolveCites: async () => ({
        42: { title: 'A', path: '/a', versions: { 'b-a': 'aaaaaaaaaaaa' } },
        7: { title: 'B', path: '/b', versions: { 'b-b': 'zzzzzzzzzzzz' } },
      }),
    })
    expect(citationsByBlock(nodes)).toEqual({
      'b-1': [{ n: '1', title: 'A', path: '/a#b-a' }],
      'b-2': [{ n: '2', title: 'B', path: '/b#b-b', state: 'stale' }],
    })
  })

  it('is empty for a page that cites nothing', async () => {
    expect(citationsByBlock(await markdownToTree('Plain words. {#b-1}'))).toEqual({})
  })
})

describe('a block’s references', () => {
  const refsOf = async (markdown: string) => referencesByBlock(await parseComark(markdown))

  it('names the page and the block a reference points at', async () => {
    expect(await refsOf([
      'Derived from it. :citation{nid="42" block="b-4f2a" v="aaaaaaaaaaaa"} {#b-1}',
      '',
      'See :doc[Release process]{nid="7"} and :doc[one step]{nid="7" block="b-x"}. {#b-2}',
    ].join('\n'))).toEqual({
      'b-1': { cites: ['42', '42#b-4f2a'], links: [] },
      'b-2': { cites: [], links: ['7', '7#b-x'] },
    })
  })

  it('makes no edge of a source outside the knowledge base', async () => {
    expect(await refsOf('Measured long ago. :citation{url="https://example.org/paper"} {#b-1}')).toEqual({})
  })

  it('names each edge once, however often a block writes it', async () => {
    const refs = await refsOf(
      'One. :citation{nid="42" block="b-a" v="aaaaaaaaaaaa"} and again :citation{nid="42" block="b-a" v="bbbbbbbbbbbb"} {#b-1}',
    )
    expect(refs['b-1']).toEqual({ cites: ['42', '42#b-a'], links: [] })
  })

  it('is empty for a page that references nothing', async () => {
    expect(await refsOf('Plain words. {#b-1}')).toEqual({})
  })
})
