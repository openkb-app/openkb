import { describe, expect, it } from 'vitest'
import { strFromU8, unzipSync } from 'fflate'
import { bundleHref, bundleIndexes, bundleLayout, bundlePageHref, findPage, publishedPages, zipBundle } from './okf-bundle'
import { exportOkfBody } from './okf'
import type { KbNavNode } from '#shared/utils/kb-outline'

/** A tree node of the space read. */
function node(path: string, children: KbNavNode[] = [], draft = false): KbNavNode {
  return { id: path, title: `T ${path.split('/').pop()}`, path, draft, children }
}

const TREE: KbNavNode[] = [
  node('/s/guide', [
    node('/s/setup', [node('/s/install')]),
    node('/s/wip', [node('/s/faq')], true),
  ]),
  node('/s/index'),
]

describe('the OKF bundle', () => {
  it('leaves unpublished pages out; their subpages take their place', () => {
    const pages = publishedPages(TREE)

    expect(pages.map(page => page.path)).toEqual(['/s/guide', '/s/index'])
    expect(pages[0]!.children.map(page => page.path)).toEqual(['/s/setup', '/s/faq'])
  })

  it('places a parent beside the folder of its subpages, and renames reserved names', () => {
    const layout = bundleLayout(publishedPages(TREE))

    expect(Object.fromEntries(layout)).toEqual({
      '/s/guide': 'guide.md',
      '/s/setup': 'guide/setup.md',
      '/s/install': 'guide/setup/install.md',
      '/s/faq': 'guide/faq.md',
      '/s/index': 'index-page.md',
    })
  })

  it('gives every page of a folder its own name, ignoring case', () => {
    const layout = bundleLayout(publishedPages([
      node('/s/über'),
      node('/s/äber'),
      node('/s/index-page'),
      node('/s/Index'),
      node('/s/a/x', [node('/s/a/x/y')]),
      node('/s/b/X', [node('/s/b/x/y')]),
      node('/s/'),
      node('/s/page'),
    ]))

    expect(Object.fromEntries(layout)).toEqual({
      '/s/über': '-ber.md',
      '/s/äber': '-ber-2.md',
      '/s/index-page': 'index-page.md',
      '/s/Index': 'Index-page-2.md',
      '/s/a/x': 'x.md',
      '/s/a/x/y': 'x/y.md',
      '/s/b/X': 'X-2.md',
      '/s/b/x/y': 'X-2/y.md',
      '/s/': 'page.md',
      '/s/page': 'page-2.md',
    })
  })

  it('never names a file or folder with leading dots', () => {
    const layout = bundleLayout(publishedPages([
      node('/s/..', [node('/s/../evil')]),
      node('/s/.hidden'),
    ]))

    expect(Object.fromEntries(layout)).toEqual({
      '/s/..': 'page.md',
      '/s/../evil': 'page/evil.md',
      '/s/.hidden': 'hidden.md',
    })
  })

  it('links a page in the bundle relatively and one outside by its URL', async () => {
    const layout = bundleLayout(publishedPages(TREE))
    const { markdown } = await exportOkfBody(':doc[Setup]{nid="1"} and :doc[Other]{nid="2" block="b-1"}', {
      pages: async () => ({ 1: { title: 'Setup', path: '/s/setup' }, 2: { title: 'Other', path: '/o/other' } }),
      users: async () => ({}),
      files: async () => ({}),
      origin: 'https://kb.example',
      href: bundlePageHref(layout, 'guide/faq.md', 'https://kb.example'),
    }, { blockIds: false })

    expect(markdown).toBe(':doc[Setup]{nid="1" href="./setup.md"} and :doc[Other]{nid="2" block="b-1" href="https://kb.example/o/other#b-1"}')
  })

  it('finds the subtree of a page', () => {
    expect(findPage(publishedPages(TREE), '/s/setup')?.children.map(page => page.path)).toEqual(['/s/install'])
    expect(findPage(publishedPages(TREE), '/s/wip')).toBeNull()
  })

  it('links between bundle files relatively', () => {
    expect(bundleHref('guide/setup/install.md', 'guide/faq.md')).toBe('../faq.md')
    expect(bundleHref('guide.md', 'guide/setup.md')).toBe('./guide/setup.md')
    expect(bundleHref('guide/faq.md', 'guide.md')).toBe('../guide.md')
  })

  it('writes the bundle metadata into the root index only, and an index per folder', () => {
    const pages = publishedPages(TREE)
    const layout = bundleLayout(pages)
    const descriptions = new Map([['/s/setup', 'How to\nset it up.']])

    const indexes = bundleIndexes(pages, layout, descriptions, { title: 'Space', description: 'All of it.' })

    expect(Object.keys(indexes).sort()).toEqual(['guide/index.md', 'guide/setup/index.md', 'index.md'])
    expect(indexes['index.md']).toBe(
      '---\nokf_version: "0.3"\ntitle: "Space"\ndescription: "All of it."\n---\n\n'
      + '# Space\n\n* [T guide](./guide.md)\n* [T index](./index-page.md)\n',
    )
    expect(indexes['guide/index.md']).toBe(
      '# T guide\n\n* [T setup](./setup.md) - How to set it up.\n* [T faq](./faq.md)\n',
    )
  })

  it('zips the files inside one folder', () => {
    const zip = zipBundle({ 'index.md': '# A\n', 'a/b.md': 'b' }, 'space')

    const files = unzipSync(zip)
    expect(Object.keys(files).sort()).toEqual(['space/a/b.md', 'space/index.md'])
    expect(strFromU8(files['space/index.md']!)).toBe('# A\n')
  })
})
