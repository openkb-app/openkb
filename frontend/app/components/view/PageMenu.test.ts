// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createApp, h, nextTick } from 'vue'
import type { DropdownMenuItem } from '@nuxt/ui'
import PageMenu from './PageMenu.vue'
import { okfMarkdownHref } from '#shared/utils/export-name'
import { createTestI18n } from '~~/test/i18n'

const MD_HREF = '/api/kb/general/getting-started.md'

/**
 * The menu in a bare Vue app, with the dropdown stubbed to hand its items back:
 * under test is which entries each mode offers, not how Nuxt UI renders them.
 */
async function mountMenu(
  props: { edit?: boolean, dirty?: boolean, markdownHref?: string },
  subpageDrafts: boolean[] = [],
): Promise<DropdownMenuItem[][]> {
  let items: DropdownMenuItem[][] = []
  vi.stubGlobal('useToast', () => ({ add: () => {} }))
  const children = subpageDrafts.map(draft => ({ page: { draft }, children: [] }))
  vi.stubGlobal('useKbOutline', () => ({
    refresh: async () => {},
    trailFor: (path: string) => ({ space: null, nodes: ['/general/getting-started', '/general/über uns'].includes(path) ? [{ children }] : [] }),
  }))

  const app = createApp({
    render: () => h(PageMenu, { nid: 1, title: 'Getting started', historyHref: '/node/1/revisions', ...props }),
  })
  app.component('UDropdownMenu', {
    props: ['items'],
    setup: (stub) => {
      return () => {
        items = stub.items
        return h('div')
      }
    },
  })
  for (const name of ['UButton', 'UModal', 'SpaceMoveDialog']) {
    app.component(name, { render: () => h('div') })
  }
  app.use(createTestI18n())
  app.mount(document.createElement('div'))
  await nextTick()
  return items
}

/** The labels of the menu's groups, a submenu's under its parent's. */
function labels(groups: DropdownMenuItem[][]): unknown[][] {
  return groups.map(group => group.map((item) => {
    if (!item.children) {
      return item.label
    }
    return { [item.label!]: (item.children as DropdownMenuItem[]).map(child => child.label) }
  }))
}

/** The entry labelled `label`, searched through the submenus too. */
function entry(groups: DropdownMenuItem[][], label: string): DropdownMenuItem | undefined {
  const all = groups.flat().flatMap(item => [item, ...((item.children as DropdownMenuItem[] | undefined) ?? [])])
  return all.find(item => item.label === label)
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the page menu', () => {
  it('offers view, export and print of the published page, reading', async () => {
    const groups = await mountMenu({ markdownHref: MD_HREF })

    expect(labels(groups)).toEqual([
      ['Versions', 'View as Markdown', { Export: ['Markdown (OKF)', 'Markdown (OKF+Blocks)', 'HTML'] }, 'Print…'],
      ['Shortcuts'],
    ])
    expect(entry(groups, 'View as Markdown')).toMatchObject({ to: okfMarkdownHref(MD_HREF), target: '_blank' })
    expect(entry(groups, 'View as Markdown')).not.toHaveProperty('download')
    expect(entry(groups, 'Markdown (OKF)')).toMatchObject({ to: '/api/kb/general/getting-started.okf.md', download: 'getting-started.md' })
    expect(entry(groups, 'Markdown (OKF+Blocks)')).toMatchObject({ to: MD_HREF.replace(/\.md$/, '.openkb.md'), download: 'getting-started.openkb.md' })
    expect(entry(groups, 'HTML')).toMatchObject({ to: '/api/kb/general/getting-started.html' })
  })

  it('offers the page with its subpages as an OKF bundle, where it has subpages', async () => {
    const groups = await mountMenu({ markdownHref: MD_HREF }, [true, false])

    expect(labels(groups)[0]).toEqual([
      'Versions',
      'View as Markdown',
      { Export: ['Markdown (OKF)', 'Markdown (OKF+Blocks)', 'Markdown bundle (OKF, ZIP)', 'HTML'] },
      'Print…',
    ])
    expect(entry(groups, 'Markdown bundle (OKF, ZIP)')).toMatchObject({ to: '/api/kb/general/getting-started.okf.zip' })
  })

  it('finds the subpages of a page whose address is encoded', async () => {
    const groups = await mountMenu({ markdownHref: '/api/kb/general/%C3%BCber%20uns.md' }, [false])

    expect(entry(groups, 'Markdown bundle (OKF, ZIP)')).toMatchObject({ to: '/api/kb/general/%C3%BCber%20uns.okf.zip' })
  })

  it('names the download of an encoded address as the route names its file', async () => {
    const groups = await mountMenu({ markdownHref: '/api/kb/general/%C3%BCber%20uns.md' }, [false])

    expect(entry(groups, 'Markdown (OKF)')).toMatchObject({ download: '-ber-uns.md' })
    expect(entry(groups, 'Markdown (OKF+Blocks)')).toMatchObject({ download: '-ber-uns.openkb.md' })
  })

  it('survives a malformed escape in the address', async () => {
    const groups = await mountMenu({ markdownHref: '/api/kb/general/100%.md' }, [false])

    expect(entry(groups, 'Markdown (OKF)')).toMatchObject({ download: '100-.md' })
  })

  it('offers no OKF bundle where every subpage is a draft', async () => {
    const groups = await mountMenu({ markdownHref: MD_HREF }, [true])

    expect(entry(groups, 'Markdown bundle (OKF, ZIP)')).toBeUndefined()
  })

  it('offers print alone where the page has no markdown address', async () => {
    const groups = await mountMenu({})

    expect(labels(groups)[0]).toEqual(['Versions', 'Print…'])
  })

  it('offers nothing about the content, editing', async () => {
    const groups = await mountMenu({ edit: true, dirty: true, markdownHref: MD_HREF })

    expect(labels(groups)).toEqual([
      ['Versions'],
      ['Shortcuts'],
      ['Revert unsaved changes'],
    ])
  })
})
