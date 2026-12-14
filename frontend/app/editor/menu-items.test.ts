// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import type { Node as ProseNode } from '@tiptap/pm/model'
import { createHandlers } from '@nuxt/ui/utils/editor'
import { buildCommitSchemaExtensions, editorSchema } from '#shared/editor/schema'
import { comarkHandlers, insertToolbarItem, slashItems, slashItemsAtCaret, tableBubbleItems, tableOpItems, tableToolbarItem } from './menu-items'
import { takeLinkSelection } from './doc-link-selection'
import { insertedComponentMeta } from '#shared/utils/comark-components'
import { createTestI18n } from '~~/test/i18n'

const { t } = createTestI18n().global

/** An editor whose chain records the calls a handler makes on it. */
function recordingEditor(selection: { from: number, to: number }, text = '') {
  const calls: Array<[string, unknown]> = []
  const chain: Record<string, (arg?: unknown) => unknown> = {}
  for (const name of ['focus', 'setTextSelection', 'insertContent']) {
    chain[name] = (arg?: unknown) => {
      calls.push([name, arg])
      return chain
    }
  }
  const editor = {
    chain: () => chain,
    state: { selection, doc: { textBetween: () => text } },
  } as unknown as Editor
  return { editor, calls }
}

describe('the document-link opener', () => {
  it('puts the trigger at the caret when there is no selection', () => {
    const { editor, calls } = recordingEditor({ from: 17, to: 17 })

    comarkHandlers.docLink!.execute(editor)

    expect(calls).toEqual([
      ['focus', undefined],
      ['setTextSelection', 17],
      ['insertContent', '[['],
    ])
  })

  it('puts the trigger after a selection, whose words it records as the label', () => {
    const { editor, calls } = recordingEditor({ from: 12, to: 31 }, 'the escalation path')

    comarkHandlers.docLink!.execute(editor)

    // The `[[` goes after the words, so they stay on screen while the picker
    // is open; the pick replaces both with the link.
    expect(calls).toEqual([
      ['focus', undefined],
      ['setTextSelection', 31],
      ['insertContent', '[['],
    ])
    expect(takeLinkSelection(31)).toEqual({
      text: 'the escalation path',
      range: { from: 12, to: 31 },
    })
  })

  it('is offered by the slash menu', () => {
    const item = slashItems(t).flat().find(entry => 'kind' in entry && entry.kind === 'docLink')
    expect(item).toMatchObject({ label: 'Link to a page' })
  })
})

describe('the citation opener', () => {
  it('puts its own trigger after the selection, whose words it keeps', () => {
    const { editor, calls } = recordingEditor({ from: 12, to: 31 }, 'the escalation path')

    comarkHandlers.cite!.execute(editor)

    expect(calls).toEqual([
      ['focus', undefined],
      ['setTextSelection', 31],
      ['insertContent', '[^'],
    ])
  })

  it('is offered by the slash menu beside the link', () => {
    const kinds = slashItems(t).flat().map(entry => ('kind' in entry ? entry.kind : null))
    expect(kinds.indexOf('cite')).toBe(kinds.indexOf('docLink') + 1)
    expect(slashItems(t).flat().find(entry => 'kind' in entry && entry.kind === 'cite'))
      .toMatchObject({ label: 'Cite a source' })
  })
})

describe('the callout insert', () => {
  it('is one row; the type is switched inside the editor', () => {
    const callouts = slashItems(t).flat().filter(item => 'component' in item && item.component === 'callout')
    expect(callouts).toHaveLength(1)
    expect(callouts[0]).toMatchObject({ kind: 'comarkComponent', label: 'Callout', icon: 'i-lucide-info' })
  })

  it('inserts an info callout with its starting words, the caret in its body, the transaction marked as a menu insert', () => {
    const editor = new Editor({ extensions: buildCommitSchemaExtensions(), content: '<p></p>' })
    const metas: unknown[] = []
    editor.on('transaction', ({ transaction }) => metas.push(transaction.getMeta(insertedComponentMeta)))
    comarkHandlers.comarkComponent!.execute(editor, { component: 'callout' })
    expect(editor.getJSON().content![0]).toMatchObject({
      type: 'callout',
      attrs: { type: 'info' },
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'New callout — type here.' }] }],
    })
    expect(editor.state.selection.$from.node(-1).type.name).toBe('callout')
    expect(metas).toContain('callout')
    editor.destroy()
  })
})

describe('a component menu entry', () => {
  it('is disabled with the caret in a table cell, and enabled outside the table', () => {
    const cell = { type: 'tableCell', content: [{ type: 'paragraph' }] }
    const table = { type: 'table', content: [{ type: 'tableRow', content: [cell] }] }
    const editor = new Editor({ extensions: buildCommitSchemaExtensions(), content: { type: 'doc', content: [table, { type: 'paragraph' }] } })
    editor.commands.setTextSelection(4)
    expect(comarkHandlers.comarkComponent!.isDisabled!(editor, { component: 'callout' })).toBe(true)
    editor.commands.setTextSelection(editor.state.doc.content.size - 1)
    expect(comarkHandlers.comarkComponent!.isDisabled!(editor, { component: 'callout' })).toBe(false)
    editor.destroy()
  })

  it('is left out of the slash menu in a table cell, the other rows stay', () => {
    const cell = { type: 'tableCell', content: [{ type: 'paragraph' }] }
    const table = { type: 'table', content: [{ type: 'tableRow', content: [cell] }] }
    // The handlers answer through computeds, so each caret gets an editor of its own.
    const kindsAtCaret = (caret: (editor: Editor) => number) => {
      const editor = new Editor({ extensions: buildCommitSchemaExtensions(), content: { type: 'doc', content: [table, { type: 'paragraph' }] } })
      editor.commands.setTextSelection(caret(editor))
      const kinds = slashItemsAtCaret(editor, slashItems(t)).flat().map(item => 'kind' in item ? item.kind : item.label)
      editor.destroy()
      return kinds
    }
    const inCell = kindsAtCaret(() => 4)
    expect(inCell).not.toContain('comarkComponent')
    expect(inCell).toEqual(expect.arrayContaining(['heading', 'Comark', 'fence']))
    expect(kindsAtCaret(editor => editor.state.doc.content.size - 1)).toEqual(slashItems(t).flat().map(item => 'kind' in item ? item.kind : item.label))
  })
})

describe('the infobox insert', () => {
  it('takes its row and starting values from its defineComarkComponent() call, with no .editor.ts', () => {
    expect(slashItems(t).flat().find(item => 'component' in item && item.component === 'infobox'))
      .toMatchObject({ kind: 'comarkComponent', label: 'Infobox', icon: 'i-lucide-square', description: 'Titled bordered box' })
    const editor = new Editor({ extensions: buildCommitSchemaExtensions(), content: '<p></p>' })
    comarkHandlers.comarkComponent!.execute(editor, { component: 'infobox' })
    expect(editor.getJSON().content![0]).toMatchObject({
      type: 'infobox',
      attrs: { title: 'Info' },
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'New infobox — set a title above and edit text here.' }] }],
    })
    editor.destroy()
  })
})

/** A row as both menus dispatch it: its `kind` (a component row's component), or the group label it heads. */
function rowKinds(groups: ReadonlyArray<ReadonlyArray<Record<string, unknown>>>) {
  return groups.flat().map(row => ('kind' in row ? (row.kind === 'comarkComponent' ? row.component : row.kind) : `— ${row.label}`))
}

describe('the block inserts', () => {
  const expected = [
    '— Text',
    'heading', 'heading', 'bulletList', 'orderedList', 'taskList', 'table',
    'codeBlock', 'horizontalRule', 'image', 'attachment', 'docLink', 'cite',
    '— Comark',
    'callout', 'decision', 'details', 'infobox', 'fence', 'fence',
    '— Embed',
    'htmlEmbed', 'pdfEmbed',
  ]

  it('reach the slash menu and the (+) menu as the same rows in the same order', () => {
    const slash = slashItems(t)
    expect(rowKinds(slash)).toEqual(expected)
    expect(insertToolbarItem(t, slash).items).toBe(slash)
  })

  it('all have a command behind them', () => {
    const handlers = { ...createHandlers(), ...comarkHandlers }
    for (const row of slashItems(t).flat()) {
      if (!('kind' in row)) continue
      expect(handlers[row.kind], row.label).toBeTruthy()
    }
  })
})

describe('a fence component insert', () => {
  it('is a code block in its language, started from its template', () => {
    const inserted: unknown[] = []
    const chain = {
      focus: () => chain,
      insertContent: (content: unknown) => {
        inserted.push(content)
        return chain
      },
    }
    const editor = { chain: () => chain } as unknown as Editor
    const row = slashItems(t).flat().find(entry => 'kind' in entry && entry.kind === 'fence' && entry.fence === 'stub')!
    expect(row).toMatchObject({ label: 'Sketch', icon: 'i-lucide-pencil', description: 'A test fence' })
    comarkHandlers.fence!.execute(editor, row)
    expect(inserted).toEqual([{
      type: 'codeBlock',
      attrs: { language: 'stub' },
      content: [{ type: 'text', text: 'one\ntwo' }],
    }])
  })
})

/**
 * A recording editor over a real document, for the handlers that read the
 * document to place the caret.
 */
function docEditor(doc: ProseNode) {
  const calls: Array<[string, unknown]> = []
  const chain: Record<string, (arg?: unknown) => unknown> = {}
  for (const name of ['focus', 'setTextSelection', 'addRowAfter', 'addColumnAfter']) {
    chain[name] = (arg?: unknown) => {
      calls.push([name, arg])
      return chain
    }
  }
  // `can().chain()` answers whether the chain would apply; `run` says it would.
  const canChain: Record<string, (arg?: unknown) => unknown> = { run: () => true }
  for (const name of ['setTextSelection', 'addRowAfter', 'addColumnAfter']) canChain[name] = () => canChain
  const editor = {
    chain: () => chain,
    can: () => ({ chain: () => canChain }),
    state: { doc },
  } as unknown as Editor
  return { editor, calls }
}

/** A 2×2 table at the top of the document, cells 'A' 'B' / '1' '2'. */
function tableDoc(): ProseNode {
  const cell = (text: string) =>
    editorSchema.node('tableCell', null, [editorSchema.node('paragraph', null, editorSchema.text(text))])
  const row = (...texts: string[]) => editorSchema.node('tableRow', null, texts.map(cell))
  return editorSchema.node('doc', null, [
    editorSchema.node('table', null, [row('A', 'B'), row('1', '2')]),
  ])
}

describe('the table controls', () => {
  it('offers every row and column operation, once, on every surface', () => {
    expect(tableOpItems(t).map(item => item.label)).toEqual([
      'Add row above', 'Add row below', 'Delete row',
      'Add column left', 'Add column right', 'Delete column',
    ])
    for (const item of tableOpItems(t)) expect(comarkHandlers[item.kind]).toBeTruthy()
  })

  it('frames the toolbar dropdown with insert and delete', () => {
    expect(tableToolbarItem(t).items.map(item => item.kind)).toEqual([
      'table', ...tableOpItems(t).map(item => item.kind), 'tableDeleteTable',
    ])
  })

  it('gives the bubble the same operations as icon buttons that name themselves', () => {
    expect(tableBubbleItems(t).map(item => item.kind)).toEqual(tableOpItems(t).map(item => item.kind))
    expect(tableBubbleItems(t).map(item => item['aria-label'])).toEqual(tableOpItems(t).map(item => item.label))
    for (const item of tableBubbleItems(t)) expect(item.tooltip.text).toBe(item['aria-label'])
  })

  // The block menu opens with the table node-selected, which prosemirror-tables
  // cannot read a row or column off.
  it('puts the caret in the table’s last cell before a block-menu operation', () => {
    const doc = tableDoc()
    const { editor, calls } = docEditor(doc)

    comarkHandlers.tableBlockOp!.execute(editor, { pos: 0, op: 'addRowAfter' })

    expect(calls.map(([name]) => name)).toEqual(['focus', 'setTextSelection', 'addRowAfter'])
    const caret = calls[1]![1] as number
    expect(doc.resolve(caret).parent.textContent).toBe('2')
  })

  it('does nothing when the position names no node', () => {
    const { editor, calls } = docEditor(tableDoc())

    comarkHandlers.tableBlockOp!.execute(editor, { pos: 999, op: 'addRowAfter' })

    expect(calls).toEqual([['focus', undefined]])
  })

  it('reads disabled when the position names no node', () => {
    const { editor } = docEditor(tableDoc())

    expect(comarkHandlers.tableBlockOp!.canExecute(editor, { pos: 0, op: 'addRowAfter' })).toBe(true)
    expect(comarkHandlers.tableBlockOp!.canExecute(editor, { pos: 999, op: 'addRowAfter' })).toBe(false)
  })
})
