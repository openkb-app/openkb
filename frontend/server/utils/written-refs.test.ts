import { describe, it, expect } from 'vitest'
import { danglingReferenceWarnings, resolvePageLinks, type SitePathTarget } from './written-refs'

describe('resolvePageLinks', () => {
  const lookup = async (path: string): Promise<SitePathTarget> => {
    if (path === '/handbook/leave') return { nid: 7, title: 'Leave' }
    if (path === '/handbook') return 'space'
    return null
  }

  it('writes a link to a page here as a doc link, and keeps and names one to no page', async () => {
    const result = await resolvePageLinks(
      'See [leave rules](../handbook/leave.md#b-rules) and [gone](./gone.md), [web](https://example.com/a.md).',
      async () => '/team/notes',
      lookup,
    )
    expect(result.markdown).toBe('See :doc[leave rules]{nid="7" block="b-rules"} and [gone](./gone.md), [web](https://example.com/a.md).')
    expect(result.warnings).toEqual(['The link "./gone.md" names no page here (/team/gone); kept as written.'])
  })

  it('leaves the label empty where it is the page title, so the link follows the title', async () => {
    const result = await resolvePageLinks('- [Leave](../handbook/leave.md)\n- [Leave](/handbook/leave)', async () => '/team/notes', lookup)
    expect(result).toEqual({ markdown: '- :doc{nid="7"}\n- :doc{nid="7"}', warnings: [] })
  })

  it('writes a site path to a page as a doc link; another site path stays a plain link', async () => {
    const result = await resolvePageLinks(
      'See [the rules](/handbook/leave#b-1), [the space](/handbook), [heading](/handbook/leave#rules) and [admin](/admin/content).',
      async () => null,
      lookup,
    )
    expect(result).toEqual({
      markdown: 'See :doc[the rules]{nid="7" block="b-1"}, [the space](/handbook), [heading](/handbook/leave#rules) and [admin](/admin/content).',
      warnings: [],
    })
  })

  it('writes a path that redirects to a page as a doc link of that page, and names the redirect', async () => {
    const redirecting = async (path: string): Promise<SitePathTarget> =>
      path === '/handbook/old-leave' ? { nid: 7, title: 'Leave', redirectedTo: '/handbook/leave' } : null
    const result = await resolvePageLinks('See [the rules](/handbook/old-leave) and [Leave](./old-leave.md).', async () => '/handbook/notes', redirecting)
    expect(result).toEqual({
      markdown: 'See :doc[the rules]{nid="7"} and :doc{nid="7"}.',
      warnings: [
        'The link "/handbook/old-leave" redirects to the page "Leave" (/handbook/leave); stored as a link to that page.',
        'The link "./old-leave.md" redirects to the page "Leave" (/handbook/leave); stored as a link to that page.',
      ],
    })
  })

  it('writes a relative link to a space, or to a heading of a page, as its site path', async () => {
    const result = await resolvePageLinks('[Handbook](../handbook.md), [rules](../handbook/leave.md#rules)', async () => '/team/notes', lookup)
    expect(result).toEqual({ markdown: '[Handbook](/handbook), [rules](/handbook/leave#rules)', warnings: [] })
  })

  it('keeps and names a link it cannot place: bad encoding, or a page with no path', async () => {
    const bad = await resolvePageLinks('[bad](./%E0%A4%A.md)', async () => '/team/notes', lookup)
    expect(bad).toEqual({ markdown: '[bad](./%E0%A4%A.md)', warnings: ['The link "./%E0%A4%A.md" names no page here; kept as written.'] })
    const pathless = await resolvePageLinks('[leave](../handbook/leave.md)', async () => null, lookup)
    expect(pathless.warnings).toEqual(['The link "../handbook/leave.md" names no page here; kept as written.'])
  })

  it('finds a page written with characters the parser encodes', async () => {
    const result = await resolvePageLinks('[Über](../handbook/über%20uns.md)', async () => '/team/notes', async path => path === '/handbook/über uns' ? { nid: 8, title: 'Über uns' } : null)
    expect(result).toEqual({ markdown: ':doc[Über]{nid="8"}', warnings: [] })
  })

  it('finds a page whose file name holds a reserved escape', async () => {
    const result = await resolvePageLinks('[a/b](../handbook/a%2Fb.md)', async () => '/team/notes', async path => path === '/handbook/a%2Fb' ? { nid: 9, title: 'a/b' } : null)
    expect(result).toEqual({ markdown: ':doc{nid="9"}', warnings: [] })
  })

  it('compares the label without its Markdown escapes', async () => {
    const result = await resolvePageLinks('[R\\&D \\*notes\\*](/handbook/rd)', async () => null, async () => ({ nid: 3, title: 'R&D *notes*' }))
    expect(result.markdown).toBe(':doc{nid="3"}')
  })

  it('names a link to a page here it does not rewrite: a reference-style link, a link in <…>, an image', async () => {
    const result = await resolvePageLinks(
      'See [leave][l] and [<leave>](<../handbook/leave.md>), ![x](/handbook/leave).\n\n[l]: ../handbook/leave.md#b-rules',
      async () => '/team/notes',
      lookup,
    )
    expect(result.markdown).toBe('See [leave][l] and [<leave>](<../handbook/leave.md>), ![x](/handbook/leave).\n\n[l]: ../handbook/leave.md#b-rules')
    expect(result.warnings).toEqual([
      'The link "../handbook/leave.md#b-rules" names the page /handbook/leave but was kept as written. Write it as :doc{nid="7" block="b-rules"}.',
      'The link "../handbook/leave.md" names the page /handbook/leave but was kept as written. Write it as :doc{nid="7"}.',
    ])
  })

  it('reads a label and a title with escaped brackets', async () => {
    const label = await resolvePageLinks('[a \\] b](/handbook/leave)', async () => null, lookup)
    expect(label.markdown).toBe(':doc[a \\] b]{nid="7"}')
    const title = await resolvePageLinks('[Leave \\[draft\\]](/handbook/draft)', async () => null, async () => ({ nid: 4, title: 'Leave [draft]' }))
    expect(title.markdown).toBe(':doc{nid="4"}')
  })

  it('keeps a reserved escape when a relative link becomes a site path', async () => {
    const result = await resolvePageLinks('[rules](../handbook/a%2Fb.md#rules)', async () => '/team/notes', async path => path === '/handbook/a%2Fb' ? { nid: 9, title: 'a/b' } : null)
    expect(result).toEqual({ markdown: '[rules](/handbook/a%2Fb#rules)', warnings: [] })
  })

  it('takes only a block id as a block: another `#b-…` fragment keeps the link plain', async () => {
    const result = await resolvePageLinks('[rules](/handbook/leave#b-a.b)', async () => null, lookup)
    expect(result.markdown).toBe('[rules](/handbook/leave#b-a.b)')
  })

  it('leaves code alone', async () => {
    const markdown = '```\n[leave](../handbook/leave.md)\n```\n\nAnd `[leave](/handbook/leave)`.'
    expect((await resolvePageLinks(markdown, async () => '/team/notes', lookup)).markdown).toBe(markdown)
  })
})

describe('danglingReferenceWarnings', () => {
  it('names the pages, users and files that are not here', async () => {
    const warnings = await danglingReferenceWarnings(
      [':doc[Known]{nid="1"} :doc[Gone]{nid="2"} :mention{uid="3"}', '::attachment{file="11111111-2222-4333-8444-555555555555"}\n::'],
      {
        pages: async () => ({ 1: { title: 'Known', path: '/a/known' } }),
        users: async () => ({}),
        files: async () => ({}),
      },
    )
    expect(warnings).toEqual([
      'No page you may read has the id 2.',
      'No user you may see has the id 3.',
      'No file you may download has the uuid 11111111-2222-4333-8444-555555555555. Upload it and write the uuid the upload answers.',
    ])
  })
})
