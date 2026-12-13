import { describe, expect, it } from 'vitest'
import { strFromU8, unzipSync } from 'fflate'
import {
  bundleHref,
  bundleIndex,
  findPage,
  okfLinkHref,
  okfPageFile,
  okfPageHref,
  okfSpaceIndexFile,
  publishedPages,
  zipBundle,
} from './okf-bundle'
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

  it('places every page at its site path, renames reserved names, and never names a file or folder with leading dots', () => {
    expect(okfPageFile('/s/guide')).toBe('s/guide.md')
    expect(okfPageFile('/s/guide/setup')).toBe('s/guide/setup.md')
    expect(okfPageFile('/s/index')).toBe('s/index-page.md')
    expect(okfPageFile('/s/Log')).toBe('s/Log-page.md')
    expect(okfPageFile('/s/Index')).toBe('s/Index-page.md')
    expect(okfPageFile('/s/guide/')).toBe('s/guide.md')
    expect(okfPageFile('/s/index-page')).toBe('s/index-page-page.md')
    expect(okfPageFile('/s/Log-page')).toBe('s/Log-page-page.md')
    expect(okfPageFile('/s/../evil')).toBe('s/page/evil.md')
    expect(okfPageFile('/s/.hidden')).toBe('s/hidden.md')
    expect(okfPageFile('/')).toBe('page.md')
    expect(okfPageFile('/s/über')).toBe('s/-ber.md')
    expect(okfSpaceIndexFile('s')).toBe('s/index.md')
  })

  it('links every page relatively, in the bundle or not, without block anchors', async () => {
    const { markdown } = await exportOkfBody(':doc[Setup]{nid="1"} and :doc[Other]{nid="2" block="b-1"}', {
      pages: async () => ({ 1: { title: 'Setup', path: '/s/setup' }, 2: { title: 'Other', path: '/o/deep/other' } }),
      users: async () => ({}),
      files: async () => ({}),
      origin: 'https://kb.example',
      href: okfPageHref('s/faq.md'),
    }, { blockIds: false })

    expect(markdown).toBe(':doc[Setup]{nid="1" href="./setup.md"} and :doc[Other]{nid="2" block="b-1" href="../o/deep/other.md"}')
  })

  it('links a site path or the site\'s own URL of a space relatively, any other site path absolutely', async () => {
    const link = okfLinkHref('s/guide/faq.md', 'https://kb.example', new Set(['s', 'o']))

    expect(link('/s/guide/setup')).toBe('./setup.md')
    expect(link('/o/other#usage')).toBe('../../o/other.md#usage')
    expect(link('/o/other#b-12ab')).toBe('../../o/other.md')
    expect(link('https://kb.example/o/index')).toBe('../../o/index-page.md')
    expect(link('/o')).toBe('../../o/index.md')
    expect(link('/o/')).toBe('../../o/index.md')
    expect(link('/o/other/')).toBe('../../o/other.md')
    expect(link('/o/Index')).toBe('../../o/Index-page.md')
    expect(link('https://kb.example/o')).toBe('../../o/index.md')
    expect(link('/admin/config')).toBe('https://kb.example/admin/config')
    expect(link('/system/files/a.pdf')).toBe('https://kb.example/system/files/a.pdf')
    expect(link('/s/guide?x=1')).toBe('https://kb.example/s/guide?x=1')
    expect(link('https://kb.example')).toBe('https://kb.example/')
    expect(link('https://other.example/s/guide')).toBe('https://other.example/s/guide')
    expect(link('//cdn.example/s/a')).toBe('//cdn.example/s/a')
    expect(link('./sibling.md')).toBe('./sibling.md')
    expect(link('#top')).toBe('#top')
    expect(link('mailto:a@kb.example')).toBe('mailto:a@kb.example')
  })

  it('writes Markdown links through the link resolver, and leaves them without one', async () => {
    const body = '[Team](/s) and [Admin](/admin)'
    const resolvers = {
      pages: async () => ({}),
      users: async () => ({}),
      files: async () => ({}),
      origin: 'https://kb.example',
      href: okfPageHref('s/faq.md'),
    }

    const okf = await exportOkfBody(body, { ...resolvers, link: okfLinkHref('s/faq.md', 'https://kb.example', new Set(['s'])) }, { blockIds: false })
    const stored = await exportOkfBody(body, resolvers, { blockIds: true })

    expect(okf.markdown).toBe('[Team](./index.md) and [Admin](https://kb.example/admin)')
    expect(stored.markdown).toBe(body)
  })

  it('finds the subtree of a page', () => {
    expect(findPage(publishedPages(TREE), '/s/setup')?.children.map(page => page.path)).toEqual(['/s/install'])
    expect(findPage(publishedPages(TREE), '/s/wip')).toBeNull()
  })

  it('links between files relatively', () => {
    expect(bundleHref('s/guide/install.md', 's/faq.md')).toBe('../faq.md')
    expect(bundleHref('s/guide.md', 's/guide/setup.md')).toBe('./guide/setup.md')
    expect(bundleHref('s/faq.md', 'o/faq.md')).toBe('../o/faq.md')
  })

  it('writes the bundle metadata, the origin and the page tree into the root index', () => {
    const descriptions = new Map([['/s/setup', 'How to\nset it up.']])

    const index = bundleIndex('s/index.md', publishedPages(TREE), descriptions, { title: 'Space', description: 'All of it.', origin: 'https://kb.example' })

    expect(index).toBe(
      '---\nokf_version: "0.3"\ntitle: "Space"\ndescription: "All of it."\nx-openkb-origin: "https://kb.example"\n---\n\n'
      + '# Space\n\n'
      + '* [T guide](./guide.md)\n'
      + '  * [T setup](./setup.md) - How to set it up.\n'
      + '    * [T install](./install.md)\n'
      + '  * [T faq](./faq.md)\n'
      + '* [T index](./index-page.md)\n',
    )
  })

  it('zips the files at their paths', () => {
    const zip = zipBundle({ 's/index.md': '# A\n', 's/b.md': 'b' })

    const files = unzipSync(zip)
    expect(Object.keys(files).sort()).toEqual(['s/b.md', 's/index.md'])
    expect(strFromU8(files['s/index.md']!)).toBe('# A\n')
  })
})
