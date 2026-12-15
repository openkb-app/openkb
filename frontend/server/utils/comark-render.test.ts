import { describe, expect, it } from 'vitest'
import { renderStoredBody, textChanged } from './comark-render'

describe('renderStoredBody', () => {
  it('re-spells the body and keeps the title heading as stored', async () => {
    expect(await renderStoredBody('# Plan {#b-t}\n\nline one\\\nline two {#b-1}\n\n| a | b |\n|---|---|\n| 1 | 2 |\n'))
      .toBe('# Plan {#b-t}\n\nline one  \nline two {#b-1}\n\n| a   | b   |\n| --- | --- |\n| 1   | 2   |\n')
  })

  it('leaves a body comark already wrote alone', async () => {
    const stored = '# Plan {#b-t}\n\nline one  \nline two {#b-1}\n'
    expect(await renderStoredBody(stored)).toBe(stored)
  })

  it('writes until the body reads back as itself', async () => {
    const once = await renderStoredBody('## C \\#\n')
    expect(await renderStoredBody(once)).toBe(once)
  })

  it('keeps an empty body empty', async () => {
    expect(await renderStoredBody('')).toBe('')
  })

  it('writes a tag naming no element as text, with the rest of its container', async () => {
    expect(await renderStoredBody('The note <name> shows who.\n\nNext.')).toBe('The note \\<name> shows who.\n\nNext.\n')
    expect(await renderStoredBody('You via <agent name> here.')).toBe('You via \\<agent name> here.\n')
  })

  it('reads an HTML element as the editor does: its tag dropped, its words kept (L1)', async () => {
    expect(await renderStoredBody('Press <kbd>Enter</kbd> now.')).toBe('Press Enter now.\n')
  })
})

describe('renderStoredBody of what comark 0.8 wrote', () => {
  // The spellings openkb_workflow_post_update_respell_bodies_comark_010 changes.
  it.each([
    ['a link whose href holds a parenthesis', '[t](</a)b>)\n', '[t](/a\\)b)\n'],
    ['a link whose href holds a space', '[t](</a b>)\n', '[t](/a%20b)\n'],
    ['a processing instruction', 'Before.\n\n<?php echo 1; ?>\n\nAfter.\n', 'Before.\n\n\\<?php echo 1; ?>\n\nAfter.\n'],
    ['an underline inside bold', 'x **<u>a</u>** y\n', 'x <u>**a**</u> y\n'],
    ['a colon word after a parenthesis', 'Time (:smile) ok\n', 'Time (\\:smile) ok\n'],
    ['a colon word after a Unicode quote', 'x „:smile y\n', 'x „\\:smile y\n'],
    ['a colon word after a straight quote', '"key":value\n', '"key"\\:value\n'],
  ])('re-spells %s, its text unchanged', async (_, stored, respelled) => {
    expect(await renderStoredBody(stored)).toBe(respelled)
    expect(await renderStoredBody(respelled)).toBe(respelled)
    expect(await textChanged(stored, respelled)).toBe(false)
  })
})

describe('renderStoredBody of a user list', () => {
  it('writes the old form "Name (uid)" as uids, whatever the name, and the text stays the same', async () => {
    const stored = '::decision{title="Ship" owner="Mallory (2), editor1 (3)" #b-1}\nA.\n::\n'
    const rendered = await renderStoredBody(stored)
    expect(rendered).toContain('owner="2, 3"')
    expect(rendered).not.toContain('Mallory')
    expect(await textChanged(rendered, stored)).toBe(false)
  })
})

describe('textChanged', () => {
  it('ignores markup, spacing, entities, defaults and the block id', async () => {
    expect(await textChanged('Two\\\nlines **bold**', 'Two  \nlines __bold__ {#b-1}')).toBe(false)
    expect(await textChanged('<strong>x</strong>', '**x**')).toBe(false)
    expect(await textChanged('[d](u "T")', '[d](u){title="T"}')).toBe(false)
    expect(await textChanged('::infobox{title="He said \\"hi\\""}\nTip\n::', '::infobox{title=\'He said "hi"\'}\nTip\n::')).toBe(false)
    expect(await textChanged('::callout\nTip\n::', '::callout{type="info"}\nTip\n::')).toBe(false)
    expect(await textChanged('A & B &amp; C', 'A & B & C')).toBe(false)
    expect(await textChanged('1. a\n1. b', '1. a\n2. b')).toBe(false)
    expect(await textChanged('`a {b}` c', '`a {b}` c')).toBe(false)
    expect(await textChanged('Numbers like [1] are', 'Numbers like \\[1\\] are')).toBe(false)
  })

  it('ignores what an OpenKB Markdown export writes beside an id', async () => {
    const file = '0f8c4c2e-1111-4111-8111-111111111111'
    expect(await textChanged('See :doc[Intro]{nid="1" href="/g/intro" title="Intro"}.', 'See :doc{nid="1"}.')).toBe(false)
    expect(await textChanged('A claim.:citation{nid="1" block="b-1" href="/g/intro#b-1" title="Intro"}', 'A claim.:citation{nid="1" block="b-1"}')).toBe(false)
    expect(await textChanged(`::image{file="${file}" src="https://cms.example/pic.png" name="pic.png"}\n::`, `::image{file="${file}"}\n::`)).toBe(false)
  })

  it('names a doc label that differs from the title, and a changed image file', async () => {
    expect(await textChanged('See :doc[Other]{nid="1" title="Intro"}.', 'See :doc{nid="1"}.')).toBe(true)
    expect(await textChanged('::image{file="a" src="https://cms.example/pic.png"}\n::', '::image{file="b" src="https://cms.example/pic.png"}\n::')).toBe(true)
  })

  it('names text that is lost or moved', async () => {
    expect(await textChanged('one two', 'one two two')).toBe(true)
    expect(await textChanged('one two', 'two one')).toBe(true)
    expect(await textChanged('Numbers like [1] are', 'Numbers like 1 are')).toBe(true)
    expect(await textChanged('::image{src="x.png"}\nMore text after.', '![](x.png)')).toBe(true)
  })

  it('names an attribute list after text, which comark drops while parsing (L31)', async () => {
    expect(await textChanged('Price {"a": 1}', 'Price {#b-1}')).toBe(true)
    expect(await textChanged('Data {"a": 1} here', 'Data  here')).toBe(true)
    expect(await textChanged('Price {#b-1}', 'Price {#b-1}')).toBe(false)
    expect(await textChanged('**b**{.x} y', '**b** y')).toBe(false)
    expect(await textChanged('see :doc[Intro]{nid="1"}', 'see :doc[Intro]{nid="1"}')).toBe(false)
  })

  it('names a footnote definition, which comark drops while parsing (L34)', async () => {
    expect(await textChanged('Text[^1] here.\n\n[^1]: source', 'Text\\[^1\\] here.')).toBe(true)
    expect(await textChanged('Text\\[^1\\] here.\n\n\\[^1\\]: source', 'Text\\[^1\\] here.\n\n\\[^1\\]: source')).toBe(false)
  })

  it('names a mark tag its paragraph does not pair (L33)', async () => {
    expect(await textChanged('Use the <em> tag.', 'Use the  *tag.*')).toBe(true)
    expect(await textChanged('Close </strong> here.', 'Close  here.')).toBe(true)
    expect(await textChanged('x <u>u</u> <del>d</del>', 'x <u>u</u> ~~d~~')).toBe(false)
  })

  it('counts images and link targets beside the text', async () => {
    expect(await textChanged('::block\n<img src="https://x/a.webp" alt="A">\n::', '::block\n::')).toBe(true)
    expect(await textChanged('[![Video](i.png)](https://yt/x)', '![Video](i.png)')).toBe(true)
    expect(await textChanged('a <img src="x.png"> b', 'a\n\n![](x.png)\n\nb')).toBe(false)
    expect(await textChanged('::image{src="x.png"}\n::', '![](x.png)')).toBe(false)
  })

  it('compares a 500k-character block', async () => {
    const code = '```\n' + 'x = 1\n'.repeat(100_000) + '```'
    expect(await textChanged(code, code)).toBe(false)
    expect(await textChanged(code, code.replace('x = 1', 'x = 2'))).toBe(true)
  })
})
