/**
 * A component's boolean prop is comark's bare `name`, and false is not
 * written. A component's enum prop left out of the markdown loads as its
 * default and is written with it (NORMALIZATIONS.md, F29); a typed prop its
 * schema refuses is left out (F30).
 */
import { describe, expect, test } from 'vitest'
import { parseMarkdownToDoc, parseMarkdownToJson, serializeDocToMarkdown } from '../../app/comark/markdown-engine'

/** Loads `markdown` into the editor doc and writes it back. */
async function roundTripMarkdown(markdown: string): Promise<string> {
  return serializeDocToMarkdown(await parseMarkdownToDoc(markdown))
}

describe('a boolean prop', () => {
  test('a left-out `open` is false and is not written', async () => {
    const markdown = '::details{summary="Logs"}\nBody.\n::'
    expect((await parseMarkdownToJson(markdown)).content?.[0]?.attrs).toMatchObject({ open: false })
    expect(await roundTripMarkdown(markdown)).toBe(markdown)
  })

  test('an `open="true"` is true and is written bare', async () => {
    expect(await roundTripMarkdown('::details{summary="Logs" open="true"}\nBody.\n::')).toBe('::details{summary="Logs" open}\nBody.\n::')
  })
})

describe('a left-out enum prop', () => {
  test('a callout without a type is an info callout', async () => {
    expect((await parseMarkdownToJson('::callout\nHi.\n::')).content?.[0]?.attrs).toMatchObject({ type: 'info' })
    expect(await roundTripMarkdown('::callout\nHi.\n::')).toBe('::callout{type="info"}\nHi.\n::')
  })

  test('a decision without a status is proposed', async () => {
    const markdown = '::decision{title="Try pairing"}\nTwo people, one keyboard.\n::'
    expect((await parseMarkdownToJson(markdown)).content?.[0]).toMatchObject({ type: 'decision', attrs: { title: 'Try pairing', status: 'proposed', date: null, owner: null } })
    expect(await roundTripMarkdown(markdown)).toBe('::decision{title="Try pairing" status="proposed"}\nTwo people, one keyboard.\n::')
  })
})

describe('a typed prop its schema refuses', () => {
  test('a decision date that is no date and an owner that is no user are left out', async () => {
    const markdown = '::decision{title="Ship" status="accepted" date="dfadf 31.12.2012" owner="adfasdf"}\nWeekly.\n::'
    expect((await parseMarkdownToJson(markdown)).content?.[0]).toMatchObject({ attrs: { date: null, owner: null } })
    expect(await roundTripMarkdown(markdown)).toBe('::decision{title="Ship" status="accepted"}\nWeekly.\n::')
  })
})
