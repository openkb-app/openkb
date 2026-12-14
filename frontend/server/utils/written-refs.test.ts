import { describe, it, expect } from 'vitest'
import { danglingReferenceWarnings, resolveRelativePageLinks } from './written-refs'

describe('resolveRelativePageLinks', () => {
  const exists = async (path: string) => path === '/handbook/leave'

  it('links a page that exists by its site path, and keeps and names one that does not', async () => {
    const result = await resolveRelativePageLinks(
      'See [leave](../handbook/leave.md#rules) and [gone](./gone.md), [web](https://example.com/a.md).',
      async () => '/team/notes',
      exists,
    )
    expect(result.markdown).toBe('See [leave](/handbook/leave#rules) and [gone](./gone.md), [web](https://example.com/a.md).')
    expect(result.warnings).toEqual(['The link "./gone.md" names no page here (/team/gone); kept as written.'])
  })

  it('keeps and names a link it cannot place: bad encoding, or a page with no path', async () => {
    const bad = await resolveRelativePageLinks('[bad](./%E0%A4%A.md)', async () => '/team/notes', exists)
    expect(bad).toEqual({ markdown: '[bad](./%E0%A4%A.md)', warnings: ['The link "./%E0%A4%A.md" names no page here; kept as written.'] })
    const pathless = await resolveRelativePageLinks('[leave](../handbook/leave.md)', async () => null, exists)
    expect(pathless.warnings).toEqual(['The link "../handbook/leave.md" names no page here; kept as written.'])
  })

  it('links a page written with characters the parser encodes', async () => {
    const result = await resolveRelativePageLinks('[Über](../handbook/über%20uns.md)', async () => '/team/notes', async path => path === '/handbook/über uns')
    expect(result).toEqual({ markdown: '[Über](/handbook/%C3%BCber%20uns)', warnings: [] })
  })

  it('links a page whose file name holds a reserved escape', async () => {
    const result = await resolveRelativePageLinks('[a/b](../handbook/a%2Fb.md)', async () => '/team/notes', async path => path === '/handbook/a%2Fb')
    expect(result).toEqual({ markdown: '[a/b](/handbook/a%252Fb)', warnings: [] })
  })

  it('names a link to a page here it does not rewrite: a reference-style link, a link in <…>', async () => {
    const result = await resolveRelativePageLinks(
      'See [leave][l] and [<leave>](<../handbook/leave.md>).\n\n[l]: ../handbook/leave.md#rules',
      async () => '/team/notes',
      exists,
    )
    expect(result.markdown).toBe('See [leave][l] and [<leave>](<../handbook/leave.md>).\n\n[l]: ../handbook/leave.md#rules')
    expect(result.warnings).toEqual([
      'The link "../handbook/leave.md#rules" names the page /handbook/leave#rules but was kept as written. Write it as [text](/handbook/leave#rules).',
      'The link "../handbook/leave.md" names the page /handbook/leave but was kept as written. Write it as [text](/handbook/leave).',
    ])
  })

  it('leaves code alone', async () => {
    const markdown = '```\n[leave](../handbook/leave.md)\n```'
    expect((await resolveRelativePageLinks(markdown, async () => '/team/notes', exists)).markdown).toBe(markdown)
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
