import { describe, expect, it } from 'vitest'
import { posix } from 'node:path'
import { strFromU8, unzipSync } from 'fflate'
import { resolvePageLinks } from './written-refs'
import {
  bundleAssetFile,
  encodedSitePath,
  bundleHref,
  bundleIndex,
  encodedBundleHref,
  findPage,
  okfFiledPageFile,
  okfLinkHref,
  okfPageFile,
  okfPageHref,
  okfSharedPageFile,
  okfSitePathOfLink,
  okfSpaceIndexFile,
  publishedPages,
  zipBundle,
  type OkfFiling,
} from './okf-bundle'
import { exportOkfBody } from './okf'
import type { KbNavNode } from '#shared/utils/kb-outline'

/** A tree node of the space read. */
function node(path: string, children: KbNavNode[] = [], draft = false): KbNavNode {
  return { id: path, title: `T ${path.split('/').pop()}`, path, draft, children }
}

/** The readable spaces `s` and `o`, by UUID; pages filed by their alias. */
const FILING: OkfFiling = { spaces: new Map([['u-s', 's'], ['u-o', 'o']]), pages: new Map() }

/** Space `docs`, whose pages' aliases start with `old`, read as `docs` is exported. */
const DOCS_FILING: OkfFiling = {
  spaces: new Map([['u-docs', 'docs'], ['u-o', 'o']]),
  pages: new Map([['/old/guide', 'docs'], ['/old/guide/setup', 'docs'], ['/single', 'docs']]),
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
    expect(okfPageFile('/s/files')).toBe('s/files-page.md')
    expect(okfPageFile('/s/Files/setup')).toBe('s/Files-page/setup.md')
    expect(okfPageFile('/s/files-page')).toBe('s/files-page-page.md')
    expect(okfPageFile('/s/guide/files')).toBe('s/guide/files.md')
    expect(okfPageFile('/s/%C3%BCber%20uns')).toBe(okfPageFile('/s/über uns'))
    expect(okfSpaceIndexFile('s')).toBe('s/index.md')
  })

  it('files a page under its space slug whatever its alias prefix, and keeps the path of an alias that starts with it', () => {
    expect(okfPageFile('/old/guide/setup', 'docs')).toBe('docs/guide/setup.md')
    expect(okfPageFile('/old/index', 'docs')).toBe('docs/index-page.md')
    expect(okfPageFile('/single', 'docs')).toBe('docs/single.md')
    expect(okfPageFile('/s/guide/setup', 's')).toBe(okfPageFile('/s/guide/setup'))
    expect(okfFiledPageFile(DOCS_FILING, { path: '/old/guide' })).toBe('docs/guide.md')
    expect(okfFiledPageFile(DOCS_FILING, { path: '/x/other', space: 'u-o' })).toBe('o/other.md')
    expect(okfFiledPageFile(DOCS_FILING, { path: '/o/unknown' })).toBe('o/unknown.md')
    expect(okfFiledPageFile(DOCS_FILING, { path: '/%73ingle' })).toBe('docs/single.md')
    expect(bundleIndex('docs/index.md', 'docs', [{ path: '/old/guide', title: 'G', children: [] }], new Map(), { title: 'Docs', origin: 'https://kb.example' }))
      .toContain('* [G](./guide.md)\n')
  })

  it('links to and from a page whose alias prefix is not its space slug inside the space folder', async () => {
    const from = okfFiledPageFile(DOCS_FILING, { path: '/old/guide/setup', space: 'u-docs' })
    const { markdown } = await exportOkfBody(
      ':doc[Guide]{nid="1"}, :doc[Other]{nid="2"}, [Single](/single), [Home](/docs) and [Old](/old/guide/)',
      {
        pages: async () => ({ 1: { title: 'Guide', path: '/old/guide', space: 'u-docs' }, 2: { title: 'Other', path: '/x/other', space: 'u-o' } }),
        users: async () => ({}),
        files: async () => ({}),
        origin: 'https://kb.example',
        href: okfPageHref(from, DOCS_FILING),
        link: okfLinkHref(from, 'https://kb.example', DOCS_FILING),
      },
      { blockIds: false },
    )

    expect(from).toBe('docs/guide/setup.md')
    expect(markdown).toBe('[Guide](../guide.md), [Other](../../o/other.md), [Single](../single.md), [Home](../index.md) and [Old](../guide.md)')
  })

  it('links a plain path to a page of another space under another alias prefix absolutely', () => {
    const link = okfLinkHref('docs/guide.md', 'https://kb.example', DOCS_FILING)

    expect(link('/x/other')).toBe('https://kb.example/x/other')
    expect(link('/o/other')).toBe('../o/other.md')
  })

  it('names two pages that share a file', () => {
    const files = new Map([['/docs/x', 'docs/x.md'], ['/docs/y', 'docs/y.md'], ['/old/x', 'docs/x.md']])

    expect(okfSharedPageFile(files)).toEqual({ pages: ['/docs/x', '/old/x'], file: 'docs/x.md' })
    expect(okfSharedPageFile(new Map([['/docs/x', 'docs/x.md'], ['/docs/y', 'docs/y.md']]))).toBeNull()
  })

  it('names two pages whose files differ only in case', () => {
    const files = new Map([['/old/X', 'docs/X.md'], ['/docs/x', 'docs/x.md']])

    expect(okfSharedPageFile(files)).toEqual({ pages: ['/old/X', '/docs/x'], file: 'docs/x.md' })
  })

  it('links every page relatively, in the bundle or not, without block anchors', async () => {
    const { markdown } = await exportOkfBody(':doc[Setup]{nid="1"} and :doc[Other]{nid="2" block="b-1"}', {
      pages: async () => ({ 1: { title: 'Setup', path: '/s/setup' }, 2: { title: 'Other', path: '/o/deep/other' } }),
      users: async () => ({}),
      files: async () => ({}),
      origin: 'https://kb.example',
      href: okfPageHref('s/faq.md', FILING),
    }, { blockIds: false })

    expect(markdown).toBe('[Setup](./setup.md) and [Other](../o/deep/other.md)')
  })

  it('links a site path or the site\'s own URL of a space relatively, any other site path absolutely', async () => {
    const link = okfLinkHref('s/guide/faq.md', 'https://kb.example', FILING)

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
      href: okfPageHref('s/faq.md', FILING),
    }

    const okf = await exportOkfBody(body, { ...resolvers, link: okfLinkHref('s/faq.md', 'https://kb.example', FILING) }, { blockIds: false })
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

    const index = bundleIndex('s/index.md', 's', publishedPages(TREE), descriptions, { title: 'Space', description: 'All of it.', origin: 'https://kb.example' })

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

  it('places a page file in the space folder\'s files/, at its path in Drupal\'s private folder', () => {
    const taken = new Set<string>()

    expect(bundleAssetFile('s', 'images/2026-12/photo.png', taken)).toBe('s/files/images/2026-12/photo.png')
    expect(bundleAssetFile('s', 'images/2026-11/photo.png', taken)).toBe('s/files/images/2026-11/photo.png')
    expect(bundleAssetFile('s', 'attachments/2026-12/notes.md', taken)).toBe('s/files/attachments/2026-12/notes.md.txt')
    expect(bundleAssetFile('s', 'attachments/2026-12/.env', taken)).toBe('s/files/attachments/2026-12/_.env')
    expect(bundleAssetFile('s', 'attachments/2026-12/a\\..\\x.pdf', taken)).toBe('s/files/attachments/2026-12/a-..-x.pdf')
    expect(bundleAssetFile('s', 'attachments/../x.pdf', taken)).toBe('s/files/attachments/_../x.pdf')
    expect(bundleAssetFile('s', 'attachments/my report (1).pdf', taken)).toBe('s/files/attachments/my-report--1-.pdf')
  })

  it('gives a renamed file that would clash a name of its own, ignoring case', () => {
    const taken = new Set<string>()

    expect(bundleAssetFile('s', 'a/notes.md.txt', taken)).toBe('s/files/a/notes.md.txt')
    expect(bundleAssetFile('s', 'a/notes.md', taken)).toBe('s/files/a/notes.md-2.txt')
    expect(bundleAssetFile('s', 'a/Notes.MD.txt', taken)).toBe('s/files/a/Notes.MD-3.txt')
  })

  it('links a file relatively from the page, percent-encoded', () => {
    expect(encodedBundleHref('s/guide.md', 's/files/images/2026-12/photo.png')).toBe('./files/images/2026-12/photo.png')
    expect(encodedBundleHref('s/guide/setup/install.md', 's/files/a/my report (final) #2.pdf'))
      .toBe('../../files/a/my%20report%20%28final%29%20%232.pdf')
    expect(encodedBundleHref('s/guide.md', 's/files/a/Größe & 100%.pdf')).toBe('./files/a/Gr%C3%B6%C3%9Fe%20%26%20100%25.pdf')
  })

  it('zips the pages and the page files at their paths', () => {
    const zip = zipBundle({ 's/index.md': '# A\n', 's/b.md': 'b' }, { 's/files/a/b.png': new Uint8Array([1, 2, 3]) })

    const files = unzipSync(zip)
    expect(Object.keys(files).sort()).toEqual(['s/b.md', 's/files/a/b.png', 's/index.md'])
    expect(strFromU8(files['s/index.md']!)).toBe('# A\n')
    expect([...files['s/files/a/b.png']!]).toEqual([1, 2, 3])
  })
})

describe('okfSitePathOfLink', () => {
  it('resolves a page file against the page written to', () => {
    expect(okfSitePathOfLink('/team/notes', '../handbook/leave.md')).toBe('/handbook/leave')
    expect(okfSitePathOfLink('/team/notes', './other.md')).toBe('/team/other')
    expect(okfSitePathOfLink('/team/notes/sub', '../../handbook/leave.md')).toBe('/handbook/leave')
  })

  it('reads a space index and a reserved page name', () => {
    expect(okfSitePathOfLink('/team/notes', '../handbook/index.md')).toBe('/handbook')
    expect(okfSitePathOfLink('/team/notes', './index-page.md')).toBe('/team/index')
    expect(okfSitePathOfLink('/team/notes', './files-page.md')).toBe('/team/files')
    expect(okfSitePathOfLink('/team/notes', './files-page/setup.md')).toBe('/team/files/setup')
    expect(okfSitePathOfLink('/team/files/setup', './log-page.md')).toBe('/team/files/log')
  })

  it('reads the page written to decoded, and keeps a too-deep ../ at the top', () => {
    expect(okfSitePathOfLink('/team/%C3%BCber/uns', './a.md')).toBe('/team/über/a')
    expect(okfSitePathOfLink('/team/notes', `${'../'.repeat(3)}handbook/leave.md`)).toBe('/handbook/leave')
  })

  it('inverts the file of a page filed at its site path', () => {
    for (const path of ['/team/notes', '/team/index', '/team/files', '/team/files/setup', '/team/a/log']) {
      const file = okfPageFile(path)
      expect(okfSitePathOfLink('/team/x', posix.relative('team', file))).toBe(path)
    }
  })
})

describe('encodedSitePath', () => {
  it('encodes what a bare link target cannot hold, keeps valid escapes, and the write-back finds the page', async () => {
    const path = '/general/a (b) ä%2Fc'
    const href = encodedSitePath(path)

    expect(href).toBe('/general/a%20%28b%29%20%C3%A4%2Fc')
    const written = await resolvePageLinks(`[x](${href})`, async () => null, async found => found === path ? { nid: 5, title: 'T' } : null)
    expect(written.markdown).toBe(':doc[x]{nid="5"}')
  })
})
