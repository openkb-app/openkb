// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import HorizontalRule from '@tiptap/extension-horizontal-rule'
import { BulletList, ListItem } from '@tiptap/extension-list'
import { AllSelection, EditorState, NodeSelection, TextSelection } from '@tiptap/pm/state'
import type { Node as PMNode } from '@tiptap/pm/model'
import type { DecorationSet } from '@tiptap/pm/view'
import { editorSchema } from '#shared/editor/schema'
import type { ActorNames, PageBlock, BlockMetaMap, ReviewStep } from '#shared/page-blocks'
import { mayApprove } from '#shared/page-blocks'
import {
  activeBlockDecoration,
  createActiveBlockPlugin,
  blockAtSelection,
  createReviewMarksPlugin,
  reviewDecorations,
  reviewMarksKey,
  ReviewMarks,
  topLevelBlockPos,
} from './review-marks'
import {
  addressableBlocks,
  approveActionLabel,
  blockLabel,
  bulkSignOffToast,
  itemName,
  reviewAnswerFor,
  signableRows,
  reviewMarkOf,
  reviewQueue,
  reviewToggleLabel,
  signOffRefusal,
  reviewPills,
  sidecarLookup,
  stepMarkLabel,
  unidentifiedBlocks,
  reviewLabels,
  type ReviewLookup,
  type WaitingState,
} from './review-model'
import { createTestI18n } from '~~/test/i18n'

const { t } = createTestI18n().global
const LABELS = reviewLabels(t)

function para(text: string, id: string | null): PMNode {
  return editorSchema.node('paragraph', { id }, text ? [editorSchema.text(text)] : [])
}
function bullets(...items: string[]): PMNode {
  return editorSchema.node('bulletList', null, items.map(text =>
    editorSchema.node('listItem', null, [editorSchema.node('paragraph', null, [editorSchema.text(text)])]),
  ))
}
function doc(...blocks: PMNode[]): PMNode {
  return editorSchema.node('doc', null, blocks)
}

/** A block Drupal signed off, by account 3. */
function signedOff(): PageBlock {
  return { contributors: [], 'review:peer': { uid: 3, at: 1000, vid: 7 } }
}

/** The names Drupal ships beside the sidecar: account 3 is fago. */
const NAMES: ActorNames = { users: { 3: 'fago' }, agents: {} }

/** A block Drupal flagged as owing a peer review, waiting on `by`. */
function awaiting(by: number[] = [3]): PageBlock {
  return { contributors: [], 'pending:peer': { by, ok: [] } }
}

/** A peer flag waiting on `by`, with `approver`'s approval already recorded. */
function coApproved(by: number[], approver: number): PageBlock {
  return { contributors: [], 'pending:peer': { by, ok: [{ uid: approver, at: 1000, vid: 7 }] } }
}

/** The same flag, mirrored by the collab server ahead of its checkpoint. */
function estimated(by: number[] = [3]): PageBlock {
  return { contributors: [], 'pending:peer': { by, ok: [], estimated: true } }
}

/** A block owing the agent step — a human has to read what a machine wrote. */
function awaitingAgent(by: number[] = [3]): PageBlock {
  return { contributors: [], 'pending:agent': { by, ok: [] } }
}

/** A block owing both steps: an agent wrote it, so a peer still owes a look. */
function awaitingBoth(by: number[] = [3]): PageBlock {
  return { contributors: [], 'pending:peer': { by, ok: [] }, 'pending:agent': { by, ok: [] } }
}

/**
 * The sentence the control says no with, pinned here as words: it is
 * `BlockReview::refusalReason()`'s own, and a reader acts on the sentence.
 */
const FOUR_EYES = 'This block needs a second pair of eyes: its only contributor is the account approving it.'
const ALREADY_APPROVED_SENTENCE = 'This block is waiting for another writer: this account has already approved it.'

/**
 * The refusal a step in this state carries for a signed-in reader. `refused`
 * overrides it, for a reader with no account or a block with no entry.
 */
function refusalOf(state: WaitingState, refused = state === 'awaiting-others') {
  return refused ? FOUR_EYES : null
}

/** The mark a set of owed steps produces — the shape every case below asserts. */
function owes(...steps: Array<[ReviewStep, WaitingState, boolean?]>) {
  return {
    state: steps[0]![1],
    steps: steps.map(([step, state, refused]) => ({ step, state, refusal: refusalOf(state, refused) })),
  }
}

/** The checkmark a pending pill carries, as every case below asserts it. */
function approves(step: ReviewStep, state: WaitingState, refused?: boolean) {
  return { step, label: approveActionLabel(LABELS, step), refusal: refusalOf(state, refused) }
}

/** The accounts the fixtures speak of: 3 wrote, 7 did not, 9 may moderate. */
const WRITER = { uid: 3, isAdmin: false }
const OTHER = { uid: 7, isAdmin: false }
const MODERATOR = { uid: 9, isAdmin: true }
const NOBODY = { uid: null, isAdmin: false }

/** Decoration specs in document order, for asserting the projection. */
function specs(doc: PMNode, lookup: ReviewLookup): Array<Record<string, unknown>> {
  return reviewDecorations(doc, lookup, LABELS)
    .find()
    .map(d => (d as unknown as { type: { attrs?: Record<string, unknown> } }).type.attrs)
    .filter((attrs): attrs is Record<string, unknown> => !!attrs)
}

/** The pills each marked block's widget draws, in document order. */
function drawnPills(doc: PMNode, lookup: ReviewLookup): Array<Array<[string, string]>> {
  return reviewDecorations(doc, lookup, LABELS)
    .find()
    .map(d => (d as unknown as { spec?: { pills?: Array<{ tone: string, label: string }> } }).spec?.pills)
    .filter(pills => !!pills)
    .map(pills => pills.map(pill => [pill.tone, pill.label] as [string, string]))
}

describe('addressableBlocks', () => {
  it('lists the top-level id-bearing blocks with their nodes', () => {
    const d = doc(para('first', 'b-1'), para('second', 'b-2'))
    expect(addressableBlocks(d).map(b => [b.id, b.node.textContent])).toEqual([['b-1', 'first'], ['b-2', 'second']])
  })

  it('lists the blocks without reading their text, which every keystroke would pay for', () => {
    const d = doc(para('first', 'b-1'), bullets('x', 'y'))
    const textRead = vi.spyOn(Object.getPrototypeOf(d), 'textContent', 'get')
    addressableBlocks(d)
    expect(textRead).not.toHaveBeenCalled()
    textRead.mockRestore()
  })

  it('reports an id-less block with a null id rather than skipping it', () => {
    const d = doc(para('no id yet', null))
    expect(addressableBlocks(d).map(b => b.id)).toEqual([null])
  })

  it('includes container blocks — their id rides the ::block wrapper fence', () => {
    const d = doc(para('a', 'b-1'), bullets('x', 'y'))
    expect(addressableBlocks(d).map(b => b.id)).toEqual(['b-1', null])
  })
})

describe('unidentifiedBlocks', () => {
  it('names the id-less blocks that carry something', () => {
    const d = doc(para('has one', 'b-1'), para('has none', null), bullets('x'))
    expect(unidentifiedBlocks(d).map(b => b.node.textContent)).toEqual(['has none', 'x'])
  })

  it('ignores an empty paragraph — it serializes to nothing, so it holds nothing', () => {
    // Drupal's segmentation drops empty chunks, and this has to agree with it
    // or the trailing blank line every document ends on would read as a hold.
    expect(unidentifiedBlocks(doc(para('kept', 'b-1'), para('', null)))).toEqual([])
  })
})

describe('blockAtSelection', () => {
  function stateWithCursorIn(blocks: PMNode[], index: number): EditorState {
    const d = doc(...blocks)
    let pos = 0
    for (let i = 0; i < index; i++) pos += d.child(i).nodeSize
    return EditorState.create({
      schema: editorSchema,
      doc: d,
      // `near` searching forward lands inside the block's own inline content
      // for a paragraph, and inside the first list item for a bulletList —
      // a real cursor position in both, which `create` is not for a container.
      selection: TextSelection.near(d.resolve(pos + 1), 1),
    })
  }

  it('finds the id-bearing block holding the cursor', () => {
    const state = stateWithCursorIn([para('first', 'b-1'), para('second', 'b-2')], 1)
    expect(blockAtSelection(state)).toMatchObject({ id: 'b-2', pos: 7 })
  })

  it('resolves the container block itself for a cursor inside it', () => {
    const state = stateWithCursorIn([para('a', 'b-1'), bullets('x')], 1)
    expect(blockAtSelection(state)).toMatchObject({ id: null })
  })

  // What the drag handle sets when its block menu opens: a NodeSelection on a
  // top-level block, whose head resolves to depth 0 and names no textblock.
  it('resolves a top-level NodeSelection as the block it selects', () => {
    const d = doc(para('first', 'b-1'), para('second', 'b-2'))
    const state = EditorState.create({
      schema: editorSchema,
      doc: d,
      selection: NodeSelection.create(d, d.child(0).nodeSize),
    })
    expect(blockAtSelection(state)).toMatchObject({ id: 'b-2', pos: 7 })
  })

  // Select-all names the document, not a block — what the block menu falls
  // back on when it has nothing to act on.
  it('names no block for a selection over the whole document', () => {
    const d = doc(para('first', 'b-1'), para('second', 'b-2'))
    const state = EditorState.create({ schema: editorSchema, doc: d, selection: new AllSelection(d) })
    expect(topLevelBlockPos(state)).toBeNull()
    expect(blockAtSelection(state)).toBeNull()
  })
})

/**
 * The rule the whole affordance rests on (OKB-190).
 *
 * `reviewMarkOf` is the client's reading of
 * `\Drupal\openkb_workflow\BlockReview::mayApprove()` as a question about
 * the account in front of the block: may I clear this, or is it waiting on
 * somebody else? These cases are that rule, pinned — four states, both steps,
 * and the admin exception — so a projection that drifts from Drupal's answer
 * fails here rather than as a refusal after the round trip.
 */
describe('reviewMarkOf', () => {
  it('says nothing about a block the sidecar does not mention', () => {
    expect(reviewMarkOf(LABELS, undefined, undefined, OTHER)).toBeNull()
    expect(reviewMarkOf(LABELS, { contributors: [] }, undefined, OTHER)).toBeNull()
  })

  // --- The peer step: four eyes ------------------------------------------

  it('offers the block to an account that wrote none of it', () => {
    expect(reviewMarkOf(LABELS, awaiting([3]), ['peer'], OTHER)).toEqual(owes(['peer', 'reviewable']))
  })

  it('offers it to a co-author — somebody else wrote part of it too', () => {
    expect(reviewMarkOf(LABELS, awaiting([3, 7]), ['peer'], WRITER)).toEqual(owes(['peer', 'reviewable']))
  })

  it('stops offering it to a co-author who already approved, and leaves it to the other', () => {
    const approvedByWriter = coApproved([3, 7], 3)
    expect(mayApprove(approvedByWriter, 'peer', WRITER)).toBe(false)
    expect(reviewMarkOf(LABELS, approvedByWriter, ['peer'], WRITER)).toEqual({
      state: 'awaiting-others',
      steps: [{ step: 'peer', state: 'awaiting-others', refusal: ALREADY_APPROVED_SENTENCE }],
    })
    expect(mayApprove(approvedByWriter, 'peer', OTHER)).toBe(true)
    expect(reviewMarkOf(LABELS, approvedByWriter, ['peer'], OTHER)).toEqual(owes(['peer', 'reviewable']))
  })

  // What fago asked to see: my own writing is not mine to sign off.
  it('tells the sole author of the change that it needs other eyes', () => {
    expect(reviewMarkOf(LABELS, awaiting([3]), ['peer'], WRITER)).toEqual(owes(['peer', 'awaiting-others']))
  })

  // The state stampSession() produces for a change no server could attribute.
  // It names no author to exclude, so anybody may sign it off (ADR 0004).
  it('marks an episode naming nobody as unattributed, and anybody\'s to sign off', () => {
    expect(reviewMarkOf(LABELS, awaiting([]), ['peer'], WRITER)).toEqual(owes(['peer', 'unattributed']))
    expect(reviewMarkOf(LABELS, awaiting([]), ['peer'], OTHER)).toEqual(owes(['peer', 'unattributed']))
  })

  it('marks an episode naming nobody where the space does not enforce its step', () => {
    expect(reviewMarkOf(LABELS, awaiting([]), ['agent'], OTHER)).toEqual(owes(['peer', 'unattributed']))
    expect(reviewMarkOf(LABELS, awaiting([3]), ['agent'], OTHER)).toBeNull()
  })

  it('offers nothing to a session with no account behind it', () => {
    expect(reviewMarkOf(LABELS, awaiting([3]), ['peer'], NOBODY)).toEqual(owes(['peer', 'awaiting-others']))
    expect(reviewMarkOf(LABELS, awaiting([]), ['peer'], NOBODY)).toEqual(owes(['peer', 'unattributed', true]))
  })

  // The mirrored estimate reads exactly as the flag it will become: the peer it
  // is drawn for is offered it, and its writer still owes other eyes. A pill
  // that changed words at the checkpoint would be worse than a slow one.
  it('reads a mirrored estimate as the flag it will become', () => {
    expect(reviewMarkOf(LABELS, estimated([3]), ['peer'], OTHER)).toEqual(owes(['peer', 'reviewable']))
    expect(reviewMarkOf(LABELS, estimated([3]), ['peer'], WRITER)).toEqual(owes(['peer', 'awaiting-others']))
    expect(reviewMarkOf(LABELS, estimated([]), ['peer'], OTHER)).toEqual(owes(['peer', 'unattributed']))
  })

  it('labels a mirrored estimate the reader\'s own move, and offers the sign-off on it', () => {
    const mark = reviewMarkOf(LABELS, estimated([3]), ['peer'], OTHER)!
    expect(reviewPills(LABELS, mark)).toEqual([{
      tone: 'reviewable',
      label: 'Pending peer review',
      approve: approves('peer', 'reviewable'),
    }])
  })

  // --- The agent step: a human, not a second one -------------------------

  it('offers an agent-step block to anybody, its own writer included', () => {
    expect(reviewMarkOf(LABELS, awaitingAgent([3]), ['agent'], WRITER)).toEqual(owes(['agent', 'reviewable']))
    expect(reviewMarkOf(LABELS, awaitingAgent([3]), ['agent'], OTHER)).toEqual(owes(['agent', 'reviewable']))
  })

  it('still refuses an agent-step block to a session with no account', () => {
    expect(reviewMarkOf(LABELS, awaitingAgent([3]), ['agent'], NOBODY)).toEqual(owes(['agent', 'awaiting-others']))
  })

  // One approvable step is enough to make the block worth going to, whatever
  // the other one is waiting on.
  it('reads as reviewable when any enforced pending step is', () => {
    const block = awaitingBoth([3])
    expect(reviewMarkOf(LABELS, block, ['peer', 'agent'], WRITER))
      .toEqual(owes(['agent', 'reviewable'], ['peer', 'awaiting-others']))
    expect(reviewMarkOf(LABELS, block, ['peer'], WRITER)).toEqual(owes(['peer', 'awaiting-others']))
  })

  // --- The admin exception (ADR 0002) ------------------------------------

  it('offers a moderator anything pending, their own writing included', () => {
    expect(reviewMarkOf(LABELS, awaiting([9]), ['peer'], MODERATOR)).toEqual(owes(['peer', 'reviewable']))
    expect(reviewMarkOf(LABELS, awaiting([]), ['peer'], MODERATOR)).toEqual(owes(['peer', 'unattributed']))
  })

  it('does not let the admin flag stand in for an account', () => {
    expect(reviewMarkOf(LABELS, awaiting([]), ['peer'], { uid: null, isAdmin: true }))
      .toEqual(owes(['peer', 'unattributed', true]))
  })

  // --- The policy filter, and completed sign-offs ------------------------

  // The wiki-space case: every edit stamps `pending:peer`, the space only ever
  // asks for `agent`, and the drawer's queue is empty. A chip here would send
  // an editor looking for work nothing is waiting on.
  it('says nothing about a step the space does not enforce', () => {
    expect(reviewMarkOf(LABELS, awaiting(), ['agent'], OTHER)).toBeNull()
  })

  it('still reports a sign-off given on an unenforced step', () => {
    expect(reviewMarkOf(LABELS, signedOff(), ['agent'], OTHER, NAMES))
      .toEqual({ state: 'reviewed', steps: [], name: 'fago' })
  })

  it('lets an enforced pending step outrank a completed one', () => {
    const block: PageBlock = { ...signedOff(), ...awaitingAgent([3]) }
    expect(reviewMarkOf(LABELS, block, ['agent'], WRITER)).toEqual(owes(['agent', 'reviewable']))
    expect(reviewMarkOf(LABELS, block, ['peer'], WRITER, NAMES)).toEqual({ state: 'reviewed', steps: [], name: 'fago' })
  })

  // A recorded sign-off is a fact about the block, not a question about who is
  // reading it.
  it('reads a signed-off block the same way for everybody', () => {
    for (const reviewer of [WRITER, OTHER, MODERATOR, NOBODY]) {
      expect(reviewMarkOf(LABELS, signedOff(), ['peer'], reviewer, NAMES))
        .toEqual({ state: 'reviewed', steps: [], name: 'fago' })
    }
  })

  it('reads a sign-off by an account it has no name for unnamed', () => {
    expect(reviewMarkOf(LABELS, signedOff(), ['peer'], OTHER))
      .toEqual({ state: 'reviewed', steps: [], name: null })
  })

  it('enforces both steps when handed no policy', () => {
    expect(reviewMarkOf(LABELS, awaiting([3]), undefined, OTHER)).toEqual(owes(['peer', 'reviewable']))
  })

  // --- Both steps, agent first -------------------------------------------

  /**
   * What fago asked for: "if a step needs both, show both. primary is the
   * agent approval. secondary, next item is the peer approval." The order is
   * the review order — a human reads what the agent wrote, and the block then
   * stands as that human's writing, still owing an independent peer.
   */
  it('reports both owed steps, agent first, whatever order the policy names them in', () => {
    for (const policy of [['agent', 'peer'], ['peer', 'agent']] as ReviewStep[][]) {
      expect(reviewMarkOf(LABELS, awaitingBoth([3]), policy, OTHER))
        .toEqual(owes(['agent', 'reviewable'], ['peer', 'reviewable']))
    }
  })

  /** Each step answers for itself: the agent step is anybody's to clear, the
   *  peer step is not its own writer's. */
  it('states each owed step separately for the account that wrote the block', () => {
    expect(reviewMarkOf(LABELS, awaitingBoth([3]), undefined, WRITER))
      .toEqual(owes(['agent', 'reviewable'], ['peer', 'awaiting-others']))
    expect(reviewMarkOf(LABELS, awaitingBoth([]), undefined, NOBODY))
      .toEqual(owes(['agent', 'unattributed', true], ['peer', 'unattributed', true]))
  })

  it('leads with the peer step where the space asks for that one alone', () => {
    expect(reviewMarkOf(LABELS, awaitingBoth([3]), ['peer'], OTHER)).toEqual(owes(['peer', 'reviewable']))
    expect(reviewMarkOf(LABELS, awaitingBoth([3]), ['agent'], OTHER)).toEqual(owes(['agent', 'reviewable']))
  })
})

describe('reviewPills', () => {
  it('names the reviewer when the record captured one', () => {
    expect(reviewPills(LABELS, { state: 'reviewed', steps: [], name: 'fago' }))
      .toEqual([{ tone: 'reviewed', label: 'Reviewed by fago' }])
  })

  it('degrades to an unnamed label', () => {
    expect(reviewPills(LABELS, { state: 'reviewed', steps: [], name: null }))
      .toEqual([{ tone: 'reviewed', label: 'Reviewed' }])
  })

  // The waiting labels have to differ: one label for all of them is the state
  // this ticket exists to end, where a reader finds out a block is not theirs
  // by being refused. "Pending" is the reader's own move, "Waiting for"
  // somebody else's, and each names the review that is owed rather than a
  // person who is not there.
  it('says which review is owed, and whose move it is', () => {
    expect(reviewPills(LABELS, owes(['peer', 'reviewable']))).toEqual([
      { tone: 'reviewable', label: 'Pending peer review', approve: approves('peer', 'reviewable') },
    ])
    expect(reviewPills(LABELS, owes(['peer', 'awaiting-others']))).toEqual([
      { tone: 'awaiting-others', label: 'Waiting for peer review', approve: approves('peer', 'awaiting-others') },
    ])
    expect(reviewPills(LABELS, owes(['peer', 'unattributed']))).toEqual([
      { tone: 'unattributed', label: 'Pending review, no writer on record', approve: approves('peer', 'unattributed') },
    ])
  })

  it('names nobody on a block that is still waiting', () => {
    expect(reviewPills(LABELS, { ...owes(['peer', 'awaiting-others']), name: 'fago' }))
      .toEqual([{
        tone: 'awaiting-others',
        label: 'Waiting for peer review',
        approve: approves('peer', 'awaiting-others'),
      }])
  })

  /**
   * The constraint the palette must not spend: violet and blue are a
   * distinction a fair number of readers cannot see, so the words carry it.
   * The agent step is anybody's to clear, so it reads the same in every state.
   */
  it('names the agent step in words, never in colour alone', () => {
    expect(reviewPills(LABELS, owes(['agent', 'reviewable']))).toEqual([
      { tone: 'agent', label: 'Pending agent review', approve: approves('agent', 'reviewable') },
    ])
    expect(reviewPills(LABELS, owes(['agent', 'unattributed']))).toEqual([
      { tone: 'agent', label: 'Pending agent review', approve: approves('agent', 'unattributed') },
    ])
    expect(stepMarkLabel(LABELS, { step: 'agent', state: 'reviewable' }))
      .not.toBe(stepMarkLabel(LABELS, { step: 'peer', state: 'reviewable' }))
  })

  /**
   * Two approvals by two people are two pills, in two colours — one sentence
   * saying both would read as a single verdict.
   */
  it('draws a block owing both steps as two pills, the agent approval first', () => {
    expect(reviewPills(LABELS, owes(['agent', 'reviewable'], ['peer', 'awaiting-others']))).toEqual([
      { tone: 'agent', label: 'Pending agent review', approve: approves('agent', 'reviewable') },
      { tone: 'awaiting-others', label: 'Waiting for peer review', approve: approves('peer', 'awaiting-others') },
    ])
  })

  it('labels one step the same whether it stands alone or beside the other', () => {
    const step = { step: 'peer' as const, state: 'reviewable' as const }
    expect(stepMarkLabel(LABELS, step)).toBe('Pending peer review')
    expect(reviewPills(LABELS, owes(['agent', 'reviewable'], ['peer', 'reviewable']))[1])
      .toEqual({ tone: 'reviewable', label: stepMarkLabel(LABELS, step), approve: approves('peer', 'reviewable') })
  })
})

describe('signOffRefusal', () => {
  /**
   * The sentence says what would unblock the block: a colleague's eyes.
   */
  it('names the four-eyes rule where the reader is the only contributor', () => {
    expect(signOffRefusal(LABELS, awaiting([3]), 'peer', WRITER)).toBe(FOUR_EYES)
    expect(signOffRefusal(LABELS, awaiting([3]), 'peer', OTHER)).toBeNull()
  })

  it('refuses nobody where nobody is on record', () => {
    expect(signOffRefusal(LABELS, awaiting([]), 'peer', WRITER)).toBeNull()
    expect(signOffRefusal(LABELS, awaiting([]), 'peer', OTHER)).toBeNull()
  })

  // ADR 0002: an account that may moderate clears anything, its own writing
  // and a block naming nobody included.
  it('refuses a moderator nothing', () => {
    expect(signOffRefusal(LABELS, awaiting([9]), 'peer', MODERATOR)).toBeNull()
    expect(signOffRefusal(LABELS, awaiting([]), 'peer', MODERATOR)).toBeNull()
  })

  // The agent step asks for a human, not a second one.
  it('refuses nobody the agent step', () => {
    for (const reviewer of [WRITER, OTHER, MODERATOR]) {
      expect(signOffRefusal(LABELS, awaitingAgent([3]), 'agent', reviewer)).toBeNull()
      expect(signOffRefusal(LABELS, awaitingAgent([]), 'agent', reviewer)).toBeNull()
    }
  })

  /** One rule, two readings: the sentence and the state cannot disagree. */
  it('says no exactly where Drupal\u2019s rule does', () => {
    const blocks = [awaiting([3]), awaiting([]), awaitingAgent([3]), awaitingBoth([3]), coApproved([3, 7], 3)]
    for (const block of blocks) {
      for (const step of ['peer', 'agent'] as const) {
        for (const reviewer of [WRITER, OTHER, MODERATOR]) {
          expect(signOffRefusal(LABELS, block, step, reviewer) === null, `${step} for uid ${reviewer.uid}`)
            .toBe(mayApprove(block, step, reviewer))
        }
      }
    }
  })
})

describe('reviewDecorations', () => {
  it('decorates only the blocks the sidecar says something about', () => {
    const map: BlockMetaMap = { 'b-1': signedOff(), 'b-2': { contributors: [] } }
    const d = doc(para('first', 'b-1'), para('second', 'b-2'))
    expect(specs(d, sidecarLookup(LABELS, map, undefined, OTHER))).toEqual([
      { 'class': 'okb-review okb-review--reviewed' },
    ])
  })

  it('renders a flagged block as waiting, whatever it was signed off as before', () => {
    const map: BlockMetaMap = { 'b-1': { ...signedOff(), ...awaiting([3]) } }
    const d = doc(para('rewritten', 'b-1'))
    expect(specs(d, sidecarLookup(LABELS, map, undefined, OTHER)))
      .toEqual([{ 'class': 'okb-review okb-review--reviewable okb-review--peer' }])
  })

  // The same block, the same sidecar, two readers — the class and the label
  // are what tell them apart, and CSS draws each in its own colour.
  it('draws one block differently for the account that wrote it', () => {
    const map: BlockMetaMap = { 'b-1': awaiting([3]) }
    const d = doc(para('mine', 'b-1'))
    expect(specs(d, sidecarLookup(LABELS, map, undefined, WRITER)))
      .toEqual([{ 'class': 'okb-review okb-review--awaiting-others okb-review--peer' }])
    expect(drawnPills(d, sidecarLookup(LABELS, map, undefined, WRITER)))
      .toEqual([[['awaiting-others', 'Waiting for peer review']]])
    expect(specs(d, sidecarLookup(LABELS, map, undefined, MODERATOR)))
      .toEqual([{ 'class': 'okb-review okb-review--reviewable okb-review--peer' }])
    expect(drawnPills(d, sidecarLookup(LABELS, map, undefined, MODERATOR)))
      .toEqual([[['reviewable', 'Pending peer review']]])
  })

  it('draws an episode naming nobody as its own state', () => {
    const map: BlockMetaMap = { 'b-1': awaiting([]) }
    expect(specs(doc(para('orphaned', 'b-1')), sidecarLookup(LABELS, map, undefined, OTHER)))
      .toEqual([{ 'class': 'okb-review okb-review--unattributed okb-review--peer' }])
    expect(drawnPills(doc(para('orphaned', 'b-1')), sidecarLookup(LABELS, map, undefined, OTHER)))
      .toEqual([[['unattributed', 'Pending review, no writer on record']]])
  })

  /**
   * The distinction the gutter exists to draw (OKB-195): a block waiting on a
   * peer and one waiting on a human to read what an agent wrote are two
   * different jobs, and until the step reaches the class list they render
   * identically.
   */
  it('draws the agent step apart from the peer step', () => {
    const map: BlockMetaMap = { 'b-1': awaiting([3]), 'b-2': awaitingAgent([3]) }
    const d = doc(para('a peer wrote this', 'b-1'), para('an agent wrote this', 'b-2'))
    const [peerBlock, agentBlock] = specs(d, sidecarLookup(LABELS, map, undefined, OTHER))
    expect(peerBlock).toEqual({ 'class': 'okb-review okb-review--reviewable okb-review--peer' })
    expect(agentBlock).toEqual({ 'class': 'okb-review okb-review--reviewable okb-review--agent' })
    expect(drawnPills(d, sidecarLookup(LABELS, map, undefined, OTHER))).toEqual([
      [['reviewable', 'Pending peer review']],
      [['agent', 'Pending agent review']],
    ])
  })

  /**
   * Two pills rather than one joined label: two approvals by two people, each
   * in its own colour. The block carries both step classes; its state is the
   * first pill's.
   */
  it('draws a block owing both steps as two pills, the agent step first', () => {
    const map: BlockMetaMap = { 'b-1': awaitingBoth([3]) }
    const d = doc(para('an agent wrote this too', 'b-1'))
    expect(specs(d, sidecarLookup(LABELS, map, undefined, WRITER)))
      .toEqual([{ 'class': 'okb-review okb-review--reviewable okb-review--agent okb-review--peer' }])
    expect(drawnPills(d, sidecarLookup(LABELS, map, undefined, WRITER))).toEqual([[
      ['agent', 'Pending agent review'],
      ['awaiting-others', 'Waiting for peer review'],
    ]])
  })

  // The widget hangs inside the block it is about, so it moves with it.
  it('anchors the pills inside the block they describe', () => {
    const map: BlockMetaMap = { 'b-2': awaiting() }
    const d = doc(para('first', 'b-1'), para('second', 'b-2'))
    const widget = reviewDecorations(d, sidecarLookup(LABELS, map, undefined, OTHER), LABELS)
      .find()
      .find(deco => deco.from === deco.to)
    expect(widget!.from).toBe(d.child(0).nodeSize + 1)
  })

  // A leaf block has no inside, so its pills ride the gap after it.
  it('hangs a leaf block\u2019s pills in the gap after it', () => {
    const rule = editorSchema.node('horizontalRule', { id: 'b-1' })
    const d = doc(rule, para('after', 'b-2'))
    const map: BlockMetaMap = { 'b-1': awaiting() }
    const widget = reviewDecorations(d, sidecarLookup(LABELS, map, undefined, OTHER), LABELS)
      .find()
      .find(deco => deco.from === deco.to)
    expect(rule.isLeaf).toBe(true)
    expect(widget!.from).toBe(rule.nodeSize)
  })

  // Its text is re-drawn on every key, and a widget beside it with it.
  it('hangs a code block\u2019s pills in the gap after it', () => {
    const code = editorSchema.node('codeBlock', { id: 'b-1', language: 'js' }, editorSchema.text('const x = 1'))
    const d = doc(code, para('after', 'b-2'))
    const map: BlockMetaMap = { 'b-1': awaiting() }
    const widget = reviewDecorations(d, sidecarLookup(LABELS, map, undefined, OTHER), LABELS)
      .find()
      .find(deco => deco.from === deco.to)
    expect(widget!.from).toBe(code.nodeSize)
  })

  it('draws no chip in a space that does not enforce the pending step', () => {
    const map: BlockMetaMap = { 'b-1': awaiting() }
    const d = doc(para('untouched by any policy', 'b-1'))
    expect(specs(d, sidecarLookup(LABELS, map, ['peer'], OTHER))).toHaveLength(1)
    expect(specs(d, sidecarLookup(LABELS, map, ['agent'], OTHER))).toEqual([])
    expect(drawnPills(d, sidecarLookup(LABELS, map, ['agent'], OTHER))).toEqual([])
  })

  it('anchors the decoration to the reviewed block, not the first one', () => {
    const map: BlockMetaMap = { 'b-2': signedOff() }
    const d = doc(para('first', 'b-1'), para('second', 'b-2'))
    const [decoration] = reviewDecorations(d, sidecarLookup(LABELS, map, undefined, OTHER), LABELS).find()
    expect(decoration!.from).toBe(d.child(0).nodeSize)
  })

  it('ignores a sidecar entry whose block is gone', () => {
    const map: BlockMetaMap = { 'b-orphan': signedOff() }
    expect(specs(doc(para('here', 'b-1')), sidecarLookup(LABELS, map, undefined, OTHER))).toEqual([])
  })

  it('skips an id-less block — a review has nothing to key on', () => {
    const map: BlockMetaMap = { 'b-1': signedOff() }
    expect(specs(doc(para('text', null)), sidecarLookup(LABELS, map, undefined, OTHER))).toEqual([])
  })
})

/**
 * The one-click sign-off (OKB-195).
 *
 * A block owing both steps owes two approvals by two people, so the margin
 * offers one control per step and one click names one step. A control the rule
 * would refuse takes no click and says why; the endpoint still answers the
 * sign-offs it does get.
 */
describe('the checkmark', () => {
  /**
   * Refused where {@link mayApprove} says no, and by the same call, so the
   * control's answer and the server's cannot drift.
   */
  it('offers the sign-off exactly where Drupal\u2019s rule says it may be taken', () => {
    const cases = [[awaiting([3]), 'peer'], [awaitingAgent([3]), 'agent']] as const
    for (const [block, step] of cases) {
      for (const reviewer of [WRITER, OTHER, MODERATOR, NOBODY]) {
        const pill = reviewPills(LABELS, reviewMarkOf(LABELS, block, [step], reviewer)!)[0]!
        expect(pill.approve!.label).toBe(approveActionLabel(LABELS, step))
        expect(pill.approve!.refusal === null, `${step} for uid ${reviewer.uid}`)
          .toBe(mayApprove(block, step, reviewer))
      }
    }
  })

  it('offers nothing on the pill that records a sign-off', () => {
    expect(reviewPills(LABELS, { state: 'reviewed', steps: [], name: 'fago' })[0]!.approve).toBeUndefined()
  })

  /**
   * Both steps, all four states. What the control is called says which step it
   * clears and nothing about who is looking — the state is in the pill it sits
   * on, and in whether the control takes a click.
   */
  it('names the control after the step it clears, in every state', () => {
    const waiting = ['reviewable', 'awaiting-others', 'unattributed'] as const
    for (const state of waiting) {
      expect(reviewPills(LABELS, owes(['agent', state]))[0]!.approve).toEqual(approves('agent', state))
      expect(reviewPills(LABELS, owes(['peer', state]))[0]!.approve).toEqual(approves('peer', state))
    }
    expect(approveActionLabel(LABELS, 'agent')).not.toBe(approveActionLabel(LABELS, 'peer'))
    expect(reviewPills(LABELS, { state: 'reviewed', steps: [] })).toEqual([{ tone: 'reviewed', label: 'Reviewed' }])
  })

  it('gives a block owing both steps one control per step, the agent\u2019s first', () => {
    const pills = reviewPills(LABELS, reviewMarkOf(LABELS, awaitingBoth([3]), undefined, WRITER)!)
    expect(pills.map(pill => pill.approve!.step)).toEqual(['agent', 'peer'])
    // The writer may clear what an agent wrote for them, and may not stand in
    // for the peer their own writing still owes.
    expect(pills.map(pill => pill.approve!.refusal)).toEqual([null, FOUR_EYES])
  })

  // The widget's events are the widget's own: a click must not move the caret
  // or reach the document under it.
  it('keeps its events out of the document', () => {
    const widget = reviewDecorations(doc(para('text', 'b-1')), sidecarLookup(LABELS, { 'b-1': awaiting() }, undefined, OTHER), LABELS)
      .find()
      .find(deco => deco.from === deco.to)!
    expect((widget as unknown as { spec: { stopEvent: () => boolean } }).spec.stopEvent()).toBe(true)
  })
})

/**
 * The control as a mounted editor draws it, and what one click asks for.
 *
 * A real view, because everything under test here is what the widget builds:
 * the accessible name, the tab order across blocks, and the position a click
 * resolves back to.
 */
describe('the checkmark, mounted', () => {
  const editors: Editor[] = []
  afterEach(() => { editors.splice(0).forEach(editor => editor.destroy()) })

  /** Paragraphs carry the block id the whole review model keys on. */
  const IdParagraph = Paragraph.extend({
    addAttributes() {
      return { id: { default: null } }
    },
  })

  /** A paragraph carrying `id` — the shape most of these cases need. */
  function paraNode(id: string) {
    return { type: 'paragraph', attrs: { id }, content: [{ type: 'text', text: id }] }
  }

  function mount(map: BlockMetaMap, nodes: object[], reviewer = OTHER) {
    const asked: Array<[string, ReviewStep | undefined]> = []
    const editor = new Editor({
      element: document.createElement('div'),
      extensions: [
        Document,
        IdParagraph,
        Text,
        // A container and a leaf beside the paragraphs: the three shapes an
        // id-bearing block comes in, and three different selections.
        BulletList.extend({ addAttributes: () => ({ id: { default: null } }) }),
        ListItem,
        HorizontalRule.extend({ addAttributes: () => ({ id: { default: null } }) }),
        ReviewMarks.configure({
          lookup: sidecarLookup(LABELS, map, undefined, reviewer),
          labels: LABELS,
          approve: (id, step) => { asked.push([id, step]) },
        }),
      ],
      content: { type: 'doc', content: nodes },
    })
    editors.push(editor)
    const controls = () => [...editor.view.dom.querySelectorAll<HTMLButtonElement>('.okb-review-approve')]
    return { editor, asked, controls }
  }

  it('draws a real button, named after the action and described by the pill', () => {
    const { editor, controls } = mount({ 'b-1': awaitingAgent([3]) }, [paraNode('b-1')])
    const [button] = controls()
    expect(button!.tagName).toBe('BUTTON')
    expect(button!.getAttribute('type')).toBe('button')
    expect(button!.getAttribute('aria-label')).toBe('Sign off the agent write')
    const pill = editor.view.dom.querySelector(`#${button!.getAttribute('aria-describedby')}`)
    expect(pill!.getAttribute('aria-label')).toBe('Pending agent review')
  })

  /**
   * Beside its pill, not inside it: the pill clips to its own box for the
   * ellipsis, and the control is bigger than the pill on purpose. The pill is
   * still what describes it, by id rather than by nesting.
   */
  it('draws the control beside its pill, still described by it', () => {
    const { editor, controls } = mount({ 'b-1': awaitingAgent([3]) }, [paraNode('b-1')])
    const [button] = controls()
    const pill = editor.view.dom.querySelector(`#${button!.getAttribute('aria-describedby')}`)
    expect(pill!.contains(button!)).toBe(false)
    expect(button!.parentElement).toBe(pill!.parentElement)
    expect(button!.previousElementSibling).toBe(pill)
  })

  // Its pill's colour, which the palette keys on a class rather than on nesting.
  it('carries its pill\u2019s tone', () => {
    const { controls } = mount({ 'b-1': awaitingBoth([3]) }, [paraNode('b-1')], WRITER)
    expect(controls().map(button => button.className)).toEqual([
      'okb-review-approve okb-review-approve--agent',
      'okb-review-approve okb-review-approve--awaiting-others',
    ])
  })

  /**
   * `aria-disabled` rather than `disabled` for two reasons that point the same
   * way: a disabled button draws no tooltip, and it leaves the tab order,
   * taking its own announcement with it.
   */
  it('takes no click where the rule refuses one, and says why', () => {
    const { asked, controls } = mount({ 'b-1': awaiting([7]) }, [paraNode('b-1')], OTHER)
    const [button] = controls()
    expect(button!.getAttribute('aria-disabled')).toBe('true')
    expect(button!.hasAttribute('disabled')).toBe(false)
    expect(button!.title).toBe(FOUR_EYES)
    button!.click()
    expect(asked, 'a refused control asks nothing').toEqual([])
  })

  /**
   * A `title` is dropped wherever `aria-describedby` answers, so the reason
   * has to be among the things it points at.
   */
  it('describes the refused control with the reason, not only its pill', () => {
    const { editor, controls } = mount({ 'b-1': awaiting([7]) }, [paraNode('b-1')], OTHER)
    const described = controls()[0]!.getAttribute('aria-describedby')!.split(' ')
      .map(id => editor.view.dom.querySelector(`#${id}`))
      .map(el => el!.textContent || el!.getAttribute('aria-label'))
    expect(described).toContain(FOUR_EYES)
  })

  it('signs off where the rule takes it, and says nothing extra', () => {
    const { asked, controls } = mount({ 'b-1': awaiting([3]) }, [paraNode('b-1')], OTHER)
    const [button] = controls()
    expect(button!.hasAttribute('aria-disabled')).toBe(false)
    expect(button!.title).toBe('')
    button!.click()
    expect(asked).toEqual([['b-1', 'peer']])
  })

  /**
   * The browser's own typing reaches ProseMirror as a DOM change beside the
   * widget, which is when it redraws one.
   */
  it('keeps the pills\u2019 DOM through a typed character, and the click still finds its block', () => {
    const { editor, asked, controls } = mount({ 'b-1': awaiting([3]) }, [paraNode('b-1')], OTHER)
    document.body.append(editor.view.dom.parentElement!)
    const pills = editor.view.dom.querySelector('.okb-review-pills')
    const written: MutationRecord[] = []
    const writes = new MutationObserver(records => written.push(...records))
    writes.observe(editor.view.dom, { subtree: true, childList: true })

    const text = [...editor.view.dom.querySelector('p')!.childNodes].find(node => node.nodeType === Node.TEXT_NODE)!
    text.nodeValue += '!'
    document.getSelection()!.collapse(text, text.nodeValue!.length)
    ;(editor.view as unknown as { domObserver: { flush(): void } }).domObserver.flush()

    expect(editor.state.doc.textContent).toBe('b-1!')
    expect(editor.view.dom.querySelector('.okb-review-pills')).toBe(pills)
    expect(written.concat(writes.takeRecords()), 'the keystroke adds and removes no node').toEqual([])
    controls()[0]!.click()
    expect(asked).toEqual([['b-1', 'peer']])
    writes.disconnect()
    editor.view.dom.parentElement!.remove()
  })

  it('marks a sign-off the rule allows as available', () => {
    const [button] = mount({ 'b-1': awaiting([3]) }, [paraNode('b-1')]).controls()
    expect(button!.hasAttribute('aria-disabled')).toBe(false)
  })

  /**
   * One tab stop for the whole document. Every block a moderated space has
   * been edited in carries a flag, so a control per flagged block would put a
   * tab stop between the reader and the end of the page.
   */
  it('puts only the block in hand in the tab order, and moves it with the caret', () => {
    const map: BlockMetaMap = { 'b-1': awaiting([3]), 'b-2': awaiting([3]) }
    const { editor, controls } = mount(map, [paraNode('b-1'), paraNode('b-2')])
    expect(controls().map(button => button.tabIndex)).toEqual([0, -1])

    editor.commands.setTextSelection(editor.state.doc.child(0).nodeSize + 1)
    expect(controls().map(button => button.tabIndex)).toEqual([-1, 0])
  })

  /**
   * One click, one step — the statement the agent sign-off makes is not the
   * one the peer approval makes, and they are made by two people.
   */
  it('clears the agent step alone on a block owing both', () => {
    const writing = mount({ 'b-1': awaitingBoth([3]) }, [paraNode('b-1')], WRITER)
    const mine = writing.controls()
    expect(mine).toHaveLength(2)
    mine[0]!.click()
    expect(writing.asked).toEqual([['b-1', 'agent']])

    // The peer step is the writer's own writing, so it is not theirs to clear.
    mine[1]!.click()
    expect(writing.asked).toEqual([['b-1', 'agent']])

    // It is the second sign-off, by somebody else.
    const reading = mount({ 'b-1': awaitingBoth([3]) }, [paraNode('b-1')], OTHER)
    reading.controls()[1]!.click()
    expect(reading.asked).toEqual([['b-1', 'peer']])
  })

  // A block is not always a paragraph: the click has to reach a list, whose
  // own first position holds no text, and a leaf, which holds none at all.
  it('signs off a container block and a leaf block', () => {
    const map: BlockMetaMap = { 'b-list': awaiting([3]), 'b-rule': awaiting([3]) }
    const { asked, controls } = mount(map, [
      { type: 'bulletList', attrs: { id: 'b-list' }, content: [
        { type: 'listItem', content: [paraNode('item')] },
      ] },
      { type: 'horizontalRule', attrs: { id: 'b-rule' } },
    ])
    controls()[0]!.click()
    controls()[1]!.click()
    expect(asked).toEqual([['b-list', 'peer'], ['b-rule', 'peer']])
  })

  it('signs off the block its pill hangs on, not the block holding the caret', () => {
    const map: BlockMetaMap = { 'b-1': awaiting([3]), 'b-2': awaitingAgent([3]) }
    const { editor, asked, controls } = mount(map, [paraNode('b-1'), paraNode('b-2')])
    controls()[1]!.click()
    expect(asked).toEqual([['b-2', 'agent']])
    // The caret follows the click: the control is rebuilt out from under it,
    // and the block just signed off is where the reader is.
    expect(topLevelBlockPos(editor.state)).toBe(editor.state.doc.child(0).nodeSize)
  })

  // Firefox's Home puts the caret inside a non-editable element at the line start.
  it('reads a caret placed inside the pills as the block start', () => {
    const { editor } = mount({ 'b-1': awaiting([3]), 'b-2': awaiting([3]) }, [paraNode('b-1'), paraNode('b-2')])
    const element = editor.view.dom.parentElement!
    document.body.append(element)
    editor.view.focus()
    // Mid second paragraph: 0 <p> 1 b-1 4 </p> 5 <p> 6 b-2 9 </p>
    editor.commands.setTextSelection(8)

    document.getSelection()!.collapse(editor.view.dom.querySelectorAll('.okb-review-pills')[1]!, 0)
    ;(editor.view as unknown as { domObserver: { flush(): void } }).domObserver.flush()

    expect(editor.state.selection.from).toBe(6)
    element.remove()
  })
})

describe('the plugin', () => {
  const map: BlockMetaMap = { 'b-1': signedOff() }

  function stateWith(text: string): EditorState {
    return EditorState.create({
      schema: editorSchema,
      doc: doc(para(text, 'b-1')),
      plugins: [createReviewMarksPlugin(sidecarLookup(LABELS, map, undefined, OTHER), LABELS)],
    })
  }

  // One marked block draws two decorations: the state on the block, the pills
  // in a widget inside it.
  it('projects the sidecar at init', () => {
    expect(reviewMarksKey.getState(stateWith('original'))!.find()).toHaveLength(2)
  })

  describe('across a local edit', () => {
    const marks: BlockMetaMap = { 'b-1': awaiting(), 'b-2': awaiting(), 'b-3': signedOff() }
    const lookup = sidecarLookup(LABELS, marks, undefined, OTHER)

    function caretIn(block: number, ...blocks: PMNode[]): EditorState {
      const d = doc(...blocks)
      let at = 1
      for (let i = 0; i < block; i++) at += d.child(i).nodeSize
      return EditorState.create({
        schema: editorSchema,
        doc: d,
        selection: TextSelection.create(d, at),
        plugins: [createReviewMarksPlugin(lookup, LABELS)],
      })
    }

    const marked = (state: EditorState) => reviewMarksKey.getState(state)!.find()
    /** What each decoration draws, and where. */
    const drawn = (decorations: ReturnType<typeof marked>) => decorations.map(d => [
      d.from,
      d.to,
      (d.spec as { key?: string }).key ?? (d as unknown as { type: { attrs: object } }).type.attrs,
    ])
    const rebuilt = (state: EditorState) =>
      reviewDecorations(state.doc, lookup, LABELS, { activePos: topLevelBlockPos(state) }).find()

    it('maps to what a rebuild draws when typing inside a marked block', () => {
      let state = caretIn(1, para('one', 'b-1'), para('two', 'b-2'), para('three', 'b-3'))
      const before = marked(state)
      for (let i = 0; i < 3; i++) state = state.apply(state.tr.insertText('x'))

      expect(drawn(marked(state))).toEqual(drawn(rebuilt(state)))
      // Mapped: the widgets are the ones drawn before the edit.
      expect(marked(state).map(d => (d as unknown as { type: object }).type))
        .toEqual(before.map(d => (d as unknown as { type: object }).type))
    })

    // What toggleHeading({ level: 2 }) dispatches: same type and id, new attrs.
    it('rebuilds when a marked block changes its markup', () => {
      const heading = editorSchema.node('heading', { id: 'b-2', level: 1 }, [editorSchema.text('two')])
      let state = caretIn(1, para('one', 'b-1'), heading, para('three', 'b-3'))
      const at = state.doc.child(0).nodeSize
      state = state.apply(state.tr.setNodeMarkup(at, undefined, { ...heading.attrs, level: 2 }))
      expect(drawn(marked(state))).toEqual(drawn(rebuilt(state)))
    })

    // What a drag dropped back at its own place dispatches.
    it('rebuilds when a marked block is deleted and re-inserted at its place', () => {
      let state = caretIn(0, para('one', 'b-1'), para('two', 'b-2'), para('three', 'b-3'))
      const at = state.doc.child(0).nodeSize
      const block = state.doc.child(1)
      state = state.apply(state.tr.delete(at, at + block.nodeSize).insert(at, block))
      expect(drawn(marked(state))).toEqual(drawn(rebuilt(state)))
    })

    it('rebuilds on a block split', () => {
      let state = caretIn(1, para('one', 'b-1'), para('two', 'b-2'), para('three', 'b-3'))
      state = state.apply(state.tr.split(state.selection.from + 1))
      expect(state.doc.childCount).toBe(4)
      expect(drawn(marked(state))).toEqual(drawn(rebuilt(state)))
    })

    it('rebuilds when the caret leaves its block', () => {
      let state = caretIn(1, para('one', 'b-1'), para('two', 'b-2'), para('three', 'b-3'))
      const at = state.doc.child(0).nodeSize + state.doc.child(1).nodeSize + 1
      const tr = state.tr.insertText('x', at)
      state = state.apply(tr.setSelection(TextSelection.create(tr.doc, 1)))
      expect(drawn(marked(state))).toEqual(drawn(rebuilt(state)))
    })
  })

  it('keeps the same decoration set across a transaction that changed nothing', () => {
    const state = stateWith('original')
    const next = state.apply(state.tr)
    expect(reviewMarksKey.getState(next)).toBe(reviewMarksKey.getState(state))
  })

  // The block the caret is in carries the boundary class the board is drawn
  // from — the only signal a touch device has, since it cannot hover.
  it('marks the block the caret is in, and moves the mark with the caret', () => {
    const d = doc(para('first', 'b-1'), para('second', 'b-2'))
    const state = EditorState.create({
      schema: editorSchema,
      doc: d,
      selection: TextSelection.near(d.resolve(1), 1),
    })
    expect(activeBlockDecoration(state)!.from).toBe(0)

    const moved = state.apply(state.tr.setSelection(
      TextSelection.near(d.resolve(d.child(0).nodeSize + 1), 1),
    ))
    expect(activeBlockDecoration(moved)!.from).toBe(d.child(0).nodeSize)
  })

  it('names no block when the selection names none', () => {
    const d = doc(para('first', 'b-1'))
    expect(activeBlockDecoration(
      EditorState.create({ schema: editorSchema, doc: d, selection: new AllSelection(d) }),
    )).toBeNull()
  })

  // Its own plugin, so the review marks' decoration set stays exactly the
  // sidecar's projection and the two never have to be told apart.
  it('draws the caret\u2019s block from a plugin of its own', () => {
    const d = doc(para('first', 'b-1'), para('second', 'b-2'))
    const plugin = createActiveBlockPlugin()
    const drawn = (s2: EditorState) => plugin.props.decorations!.call(plugin, s2) as DecorationSet | null
    const caretAt = (pos: number) => EditorState.create({
      schema: editorSchema,
      doc: d,
      selection: TextSelection.near(d.resolve(pos), 1),
      plugins: [createReviewMarksPlugin(sidecarLookup(LABELS, map, undefined, OTHER), LABELS), plugin],
    })

    const first = caretAt(1)
    expect(reviewMarksKey.getState(first)!.find().map(dec => dec.from)).toEqual([0, 1])
    expect(drawn(first)!.find().map(dec => dec.from)).toEqual([0])
    expect(drawn(caretAt(d.child(0).nodeSize + 1))!.find().map(dec => dec.from))
      .toEqual([d.child(0).nodeSize])
  })

  it('rebuilds on the refresh meta, so a peer sign-off shows without a doc update', () => {
    const sidecar: BlockMetaMap = {}
    const state = EditorState.create({
      schema: editorSchema,
      doc: doc(para('text', 'b-1')),
      plugins: [createReviewMarksPlugin(sidecarLookup(LABELS, sidecar, undefined, OTHER), LABELS)],
    })
    expect(reviewMarksKey.getState(state)!.find()).toHaveLength(0)

    // A peer's sign-off is mirrored in: the Y.Map changes, the document does not.
    sidecar['b-1'] = signedOff()
    const refreshed = state.apply(state.tr.setMeta('okb-review-refresh', true))
    expect(reviewMarksKey.getState(refreshed)!.find()).toHaveLength(2)
  })
})

describe('blockLabel', () => {
  it('names a block holding only an image or a file by its embed', () => {
    const file = '11111111-2222-4333-8444-555555555555'
    expect(blockLabel(LABELS, editorSchema.node('image', { file, alt: 'Floor plan' }))).toBe('Image: Floor plan')
    expect(blockLabel(LABELS, editorSchema.node('image', { file, alt: '' }))).toBe('Image')
    expect(blockLabel(LABELS, editorSchema.node('attachment', { file, description: 'Q3 numbers' }))).toBe('File: Q3 numbers')
    expect(blockLabel(LABELS, editorSchema.node('attachment', { file }))).toBe('File')
    expect(blockLabel(LABELS, para('text wins', 'b-1'))).toBe('text wins')
    expect(blockLabel(LABELS, para('', 'b-1'))).toBe('')
  })
})

/**
 * The review drawer's list (OKB-121).
 *
 * The queue exists to send an editor somewhere, so what it must get right is
 * the mapping from a flag to a place: document order, the right position, and
 * nothing pointing at a block that is not there any more.
 */
describe('reviewQueue', () => {
  it('lists the flagged blocks in document order, whatever order the sidecar names them in', () => {
    const document = doc(para('first', 'b-1'), para('second', 'b-2'), para('third', 'b-3'))
    const rows = reviewQueue(LABELS, document, { 'b-3': ['peer'], 'b-1': ['agent'] }, {}, OTHER)
    expect(rows.map(r => r.id)).toEqual(['b-1', 'b-3'])
  })

  it('carries each block text and the steps it owes', () => {
    const rows = reviewQueue(LABELS, doc(para('needs a look', 'b-1')), { 'b-1': ['agent', 'peer'] }, {}, OTHER)
    expect(rows).toEqual([{
      id: 'b-1',
      kind: 'block',
      pos: 0,
      text: 'needs a look',
      steps: ['agent', 'peer'],
      state: 'unattributed',
      approvals: [approves('agent', 'unattributed', true), approves('peer', 'unattributed', true)],
    }])
  })

  /**
   * The row says whose move it is, off the same rule the gutter mark uses —
   * so the drawer can lead with "you can sign off N of them" rather than
   * listing everything as equally actionable.
   */
  it('states, per row, whether this reader can clear it', () => {
    const document = doc(para('mine', 'b-1'), para('theirs', 'b-2'), para('orphan', 'b-3'))
    const meta: BlockMetaMap = { 'b-1': awaiting([3]), 'b-2': awaiting([7]), 'b-3': awaiting([]) }
    const owed = { 'b-1': ['peer' as const], 'b-2': ['peer' as const], 'b-3': ['peer' as const] }
    const rows = reviewQueue(LABELS, document, owed, meta, WRITER)
    expect(rows.map(r => r.state)).toEqual(['awaiting-others', 'reviewable', 'unattributed'])
    expect(signableRows(rows)).toHaveLength(2)
  })

  // The drawer counts an estimate for the peer it is drawn for, so its headline
  // agrees with the pills beside the blocks.
  it('counts a mirrored estimate as the reader\'s to sign off', () => {
    const document = doc(para('just typed', 'b-1'))
    const meta: BlockMetaMap = { 'b-1': estimated([3]) }
    const owed = { 'b-1': ['peer' as const] }

    expect(reviewQueue(LABELS, document, owed, meta, OTHER).map(r => r.state)).toEqual(['reviewable'])
    expect(signableRows(reviewQueue(LABELS, document, owed, meta, OTHER))).toHaveLength(1)
    expect(signableRows(reviewQueue(LABELS, document, owed, meta, WRITER))).toHaveLength(0)
  })

  it('offers the whole queue to a moderator', () => {
    const document = doc(para('mine', 'b-1'), para('orphan', 'b-2'))
    const meta: BlockMetaMap = { 'b-1': awaiting([9]), 'b-2': awaiting([]) }
    const owed = { 'b-1': ['peer' as const], 'b-2': ['peer' as const] }
    expect(signableRows(reviewQueue(LABELS, document, owed, meta, MODERATOR))).toHaveLength(2)
  })

  /**
   * A row folded in from the server's own refusal names a block the mirrored
   * sidecar has not caught up on yet. There is no episode to read, so it
   * reports as unattributed — the conservative answer, and the affordance
   * comes back the moment the sidecar lands.
   */
  it('reads a row with no sidecar entry conservatively', () => {
    const rows = reviewQueue(LABELS, doc(para('refused', 'b-1')), { 'b-1': ['peer'] }, {}, OTHER)
    expect(rows.map(r => r.state)).toEqual(['unattributed'])
  })

  it('gives a position the editor can select — one that resolves inside the block', () => {
    const document = doc(para('first', 'b-1'), para('second', 'b-2'))
    const [row] = reviewQueue(LABELS, document, { 'b-2': ['peer'] }, {}, OTHER)
    expect(document.resolve(row!.pos + 1).parent.attrs.id).toBe('b-2')
  })

  it('lists a review item the document holds no block for, after the blocks', () => {
    // A removed block and the title are changes with no text in the document.
    // Dropping them would hold the page back with nothing on screen saying so.
    const rows = reviewQueue(
      LABELS,
      doc(para('here', 'b-1')),
      { 'b-1': ['peer'], 'b-gone': ['peer'], 'field:title': ['peer'] },
      {},
      OTHER,
    )
    expect(rows.map(r => [r.id, r.kind, r.pos]))
      .toEqual([['b-1', 'block', 0], ['b-gone', 'removed', null], ['field:title', 'field', null]])
  })

  it('lists every frontmatter field as a field row, named by its key', () => {
    const rows = reviewQueue(
      LABELS,
      doc(para('here', 'b-1')),
      { 'field:description': ['agent'], 'field:type': ['peer'] },
      {},
      OTHER,
    )
    expect(rows.map(r => [r.id, r.kind])).toEqual([['field:description', 'field'], ['field:type', 'field']])
    expect(itemName(LABELS, 'field:description')).toBe('The description field')
    expect(itemName(LABELS, 'field:title')).toBe('The page title')
  })

  it('says which files a page file field row adds, removes, renames and hides, quoted', () => {
    const meta: BlockMetaMap = {
      'field:attachments': {
        ...awaiting([3]),
        files: {
          added: ['guide.pdf'],
          removed: ['old.pdf', 'notes.txt'],
          renamed: [{ from: 'a.pdf', to: 'b.pdf' }],
          hidden: ['b.pdf'],
        },
      },
    }
    const rows = reviewQueue(LABELS, doc(para('here', 'b-1')), { 'field:attachments': ['peer'] }, meta, OTHER)
    expect(rows.map(r => [r.id, r.kind, r.text])).toEqual([[
      'field:attachments',
      'field',
      'added “guide.pdf”; removed “old.pdf”, “notes.txt”; renamed “a.pdf” → “b.pdf”; hidden “b.pdf”',
    ]])
  })

  it('lists at most three file names per kind of change', () => {
    const meta: BlockMetaMap = {
      'field:images': { ...awaiting([3]), files: { added: ['1.png', '2.png', '3.png', '4.png', '5.png'] } },
    }
    const rows = reviewQueue(LABELS, doc(para('here', 'b-1')), { 'field:images': ['peer'] }, meta, OTHER)
    expect(rows[0]!.text).toBe('added “1.png”, “2.png”, “3.png” and 2 more')
  })

  it('turns quotes inside a file name into plain ones, so a name cannot fake the sentence', () => {
    const meta: BlockMetaMap = {
      'field:attachments': { ...awaiting([3]), files: { added: ['a.pdf”; removed “b.pdf'] } },
    }
    const rows = reviewQueue(LABELS, doc(para('here', 'b-1')), { 'field:attachments': ['peer'] }, meta, OTHER)
    expect(rows[0]!.text).toBe('added “a.pdf"; removed "b.pdf”')
  })

  it('names both files of a same-name swap', () => {
    const meta: BlockMetaMap = {
      'field:attachments': { ...awaiting([3]), files: { added: ['report.pdf'], removed: ['report.pdf'] } },
    }
    const rows = reviewQueue(LABELS, doc(para('here', 'b-1')), { 'field:attachments': ['peer'] }, meta, OTHER)
    expect(rows[0]!.text).toBe('added “report.pdf”; removed “report.pdf”')
  })

  it('offers the sign-off on a row with no block, since no pill can carry it', () => {
    const meta: BlockMetaMap = { 'field:title': awaiting([3]) }
    const [row] = reviewQueue(LABELS, doc(para('here', 'b-1')), { 'field:title': ['peer'] }, meta, WRITER)
    expect(row!.approvals).toEqual([{
      step: 'peer',
      label: approveActionLabel(LABELS, 'peer'),
      refusal: 'The page title needs a second pair of eyes: its only contributor is the account approving it.',
    }])
    expect(reviewQueue(LABELS, doc(para('here', 'b-1')), { 'field:title': ['peer'] }, meta, OTHER)[0]!.approvals[0]!.refusal)
      .toBeNull()
  })

  it('omits a block with no flag, and one with an empty step list', () => {
    const document = doc(para('clean', 'b-1'), para('also clean', 'b-2'))
    expect(reviewQueue(LABELS, document, { 'b-2': [] }, {}, OTHER)).toEqual([])
  })

  it('tells a block the draft only moved apart from one it changed', () => {
    // Same text, same place in the row — the only difference is where the
    // page says it, so nothing but the kind can say what is under review.
    const document = doc(para('same words', 'b-1'), para('edited', 'b-2'))
    const meta: BlockMetaMap = { 'b-1': { ...awaiting([3]), moved: true }, 'b-2': awaiting([3]) }
    const rows = reviewQueue(LABELS, document, { 'b-1': ['peer'], 'b-2': ['peer'] }, meta, OTHER)
    expect(rows.map(r => [r.id, r.kind, r.pos])).toEqual([['b-1', 'moved', 0], ['b-2', 'block', 12]])
  })

  it('lists a flag naming a block that bears no id in the document as removed', () => {
    // From the document's side the block is gone, and the gate is holding on
    // the record either way — so it is listed rather than hidden.
    const rows = reviewQueue(LABELS, doc(para('no id', null)), { 'b-1': ['peer'] }, {}, OTHER)
    expect(rows.map(r => [r.id, r.kind])).toEqual([['b-1', 'removed']])
  })
})

describe('reviewToggleLabel', () => {
  const assigned = (mine: number, myAgents: number) => ({ mine, myAgents, total: mine + myAgents })

  it('names every hold the badges cannot, and says only "Review" with none', () => {
    expect(reviewToggleLabel(t, { unidentified: 0, awaiting: 0, reviewableNow: 0, assigned: assigned(0, 0) }))
      .toBe('Review')
    expect(reviewToggleLabel(t, { unidentified: 0, awaiting: 3, reviewableNow: 1, assigned: assigned(2, 0) }))
      .toBe('Review — 3 awaiting, 1 you can sign off, 2 comments assigned to you')
    expect(reviewToggleLabel(t, { unidentified: 0, awaiting: 3, reviewableNow: 0, assigned: assigned(0, 0) }))
      .toBe('Review — 3 awaiting, none of them yours to sign off')
  })

  it('splits the badge\'s one number back into whose move each part is', () => {
    expect(reviewToggleLabel(t, { unidentified: 0, awaiting: 0, reviewableNow: 0, assigned: assigned(2, 1) }))
      .toBe('Review — 2 comments assigned to you, 1 to your agents')
    expect(reviewToggleLabel(t, { unidentified: 0, awaiting: 0, reviewableNow: 0, assigned: assigned(0, 1) }))
      .toBe('Review — 1 comment assigned to your agents')
    expect(reviewToggleLabel(t, { unidentified: 0, awaiting: 0, reviewableNow: 0, assigned: assigned(1, 0) }))
      .toBe('Review — 1 comment assigned to you')
  })

  it('keeps the awaiting count when an id-less block holds the page too', () => {
    // Two different holds, cleared by two different moves — the badge shows
    // only the gate's count, so a reader on the label alone must get both.
    expect(reviewToggleLabel(t, { unidentified: 1, awaiting: 15, reviewableNow: 2, assigned: assigned(0, 0) }))
      .toBe('Review — 1 block without an id, 15 awaiting, 2 you can sign off')
  })
})

describe('bulkSignOffToast', () => {
  it('says what was signed off and what stays with others', () => {
    expect(bulkSignOffToast(t, 23, [], 4)).toMatchObject({
      title: 'Approved 23 changes.',
      description: '4 changes still need approval by somebody else.',
      color: 'success',
    })
    expect(bulkSignOffToast(t, 1, [], 0)).toMatchObject({ title: 'Approved 1 change.', description: undefined })
  })

  it('groups Drupal\'s refusals by reason', () => {
    expect(bulkSignOffToast(t, 21, [['A.'], ['A.'], ['B.']], 1)).toMatchObject({
      title: '21 approved, 3 refused',
      description: 'A. (2×) B. 1 change still needs approval by somebody else.',
      color: 'warning',
    })
    expect(bulkSignOffToast(t, 0, [['A.']], 0)).toMatchObject({ title: '0 approved, 1 refused', color: 'error' })
  })
})

describe('signableRows', () => {
  const row = (id: string, approvals: Array<[ReviewStep, string | null]>) => ({
    id,
    kind: 'block' as const,
    pos: 0,
    text: id,
    steps: approvals.map(([step]) => step),
    state: 'reviewable' as const,
    approvals: approvals.map(([step, refusal]) => ({ step, label: 'Mark reviewed', refusal })),
  })

  it('keeps the steps this reader may sign off, minus the refused keys', () => {
    const rows = [row('b-1', [['agent', null], ['peer', null]]), row('b-2', [['peer', 'Not yours.']]), row('b-3', [['peer', null]])]
    expect(signableRows(rows)).toEqual([{ item: 'b-1', steps: ['agent', 'peer'] }, { item: 'b-3', steps: ['peer'] }])
    expect(signableRows(rows, ['peer:b-1', 'peer:b-3'])).toEqual([{ item: 'b-1', steps: ['agent'] }])
  })
})

describe('reviewAnswerFor', () => {
  const ME = 7
  const bulk = { keys: ['peer:b-1', 'peer:b-2', 'agent:b-2'], waiting: 2 }

  it('turns a refusal of a single sign-off into its own toast and remembers the key', () => {
    const result = reviewAnswerFor(t, { refused: [{ item: 'b-9', step: 'peer', uid: ME, reason: 'Not yours.' }] }, ME, [], null)
    expect(result.refused).toEqual(['peer:b-9'])
    expect(result.toasts).toEqual([expect.objectContaining({ title: 'Sign-off refused', description: 'Not yours.' })])
    expect(result.bulk).toBeNull()
  })

  it('drops a refused key once a later sign-off of it is taken', () => {
    const result = reviewAnswerFor(t, { approved: [{ item: 'b-9', step: 'peer', uid: ME }] }, ME, ['peer:b-9', 'agent:b-8'], null)
    expect(result.refused).toEqual(['agent:b-8'])
    expect(result.toasts).toEqual([])
  })

  it('ignores the entries of other readers', () => {
    const answer = { refused: [{ item: 'b-1', step: 'peer', uid: 8, reason: 'Not yours.' }] }
    expect(reviewAnswerFor(t, answer, ME, ['agent:b-8'], bulk)).toEqual({ refused: ['agent:b-8'], toasts: [], bulk })
  })

  it('answers a bulk sign-off with one toast, counting changes', () => {
    const result = reviewAnswerFor(t, {
      approved: [{ item: 'b-2', step: 'peer', uid: ME }, { item: 'b-2', step: 'agent', uid: ME }],
      refused: [{ item: 'b-1', step: 'peer', uid: ME, reason: 'Edited since.' }],
    }, ME, [], bulk)
    expect(result.toasts).toEqual([expect.objectContaining({
      title: '1 approved, 1 refused',
      description: 'Edited since. 2 changes still need approval by somebody else.',
    })])
    expect(result.refused).toEqual(['peer:b-1'])
    expect(result.bulk).toBeNull()
  })

  it('counts a change refused on both steps once', () => {
    const result = reviewAnswerFor(t, {
      approved: [{ item: 'b-1', step: 'peer', uid: ME }],
      refused: [
        { item: 'b-2', step: 'peer', uid: ME, reason: 'Edited since.' },
        { item: 'b-2', step: 'agent', uid: ME, reason: 'Edited since.' },
      ],
    }, ME, [], bulk)
    expect(result.toasts).toEqual([expect.objectContaining({
      title: '1 approved, 1 refused',
      description: 'Edited since. 2 changes still need approval by somebody else.',
    })])
  })

  it('counts a change refused on one step and taken on the other as refused', () => {
    const result = reviewAnswerFor(t, {
      approved: [{ item: 'b-1', step: 'peer', uid: ME }, { item: 'b-2', step: 'peer', uid: ME }],
      refused: [{ item: 'b-2', step: 'agent', uid: ME, reason: 'Edited since.' }],
    }, ME, [], bulk)
    expect(result.toasts).toEqual([expect.objectContaining({ title: '1 approved, 1 refused' })])
  })

  it('answers with single toasts once the bulk sign-off is claimed', () => {
    const first = reviewAnswerFor(t, { approved: [{ item: 'b-1', step: 'peer', uid: ME }] }, ME, [], bulk)
    expect(first.bulk).toBeNull()
    const later = reviewAnswerFor(t, {
      refused: [{ item: 'b-2', step: 'peer', uid: ME, reason: 'Edited since.' }],
    }, ME, first.refused, first.bulk)
    expect(later.toasts).toEqual([expect.objectContaining({ title: 'Sign-off refused', description: 'Edited since.' })])
  })

  it('leaves a pending bulk sign-off alone when the answer is to another sign-off', () => {
    const result = reviewAnswerFor(t, { refused: [{ item: 'b-9', step: 'peer', uid: ME, reason: 'Not yours.' }] }, ME, [], bulk)
    expect(result.toasts).toEqual([expect.objectContaining({ title: 'Sign-off refused' })])
    expect(result.bulk).toBe(bulk)
  })
})
