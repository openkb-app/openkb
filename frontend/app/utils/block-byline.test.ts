import { describe, it, expect } from 'vitest'
import { blockByline as storedByline, type ActorNames, type PageBlock } from '#shared/page-blocks'
import { spaceReviewSteps, type KbSpaceCeProp } from '#shared/utils/kb-spaces'
import { reviewLabels, reviewMarkOf } from '../editor/review-model'
import { bylineTriggerLabel, bylineView, contributorName, signedOn } from './block-byline'
import { createTestI18n } from '~~/test/i18n'

const { t } = createTestI18n().global
const LABELS = reviewLabels(t)

const CLAUDE_AGENT = 'c1a0de00-0000-4000-8000-000000000001'

/** The current names Drupal ships beside the sidecar. */
const NAMES: ActorNames = {
  users: { 3: 'fago', 9: 'signer' },
  agents: { [CLAUDE_AGENT]: 'Claude' },
}

/** A block's byline, named from {@link NAMES}. */
function blockByline(entry: PageBlock) {
  return storedByline(entry, NAMES)
}

/** A block as Drupal's presave would have left it. */
function block(entry: Partial<PageBlock>): PageBlock {
  return { contributors: [], ...entry }
}

const WRITTEN = block({
  contributors: [
    { uid: 3, agent: null, lastEdit: 1000 },
    { uid: 3, agent: CLAUDE_AGENT, lastEdit: 2000 },
  ],
})

describe('contributorName', () => {
  it('names a direct human edit', () => {
    expect(contributorName({ uid: 3, agent: null, via: null, name: 'fago', lastEdit: 1 })).toBe('fago')
  })

  it('names an agent by its owner, and the viewer\'s own as theirs', () => {
    expect(contributorName({ uid: 3, agent: CLAUDE_AGENT, via: 'Claude', name: 'fago', lastEdit: 1 }))
      .toBe('fago via Claude')
    expect(contributorName({ uid: 3, agent: CLAUDE_AGENT, via: 'Claude', name: 'fago', lastEdit: 1 }, 3))
      .toBe('Claude')
  })

  it('falls back to Unknown rather than rendering half a sentence', () => {
    expect(contributorName({ uid: null, agent: null, via: null, name: null, lastEdit: 1 })).toBe('Unknown')
    expect(contributorName({ uid: 3, agent: CLAUDE_AGENT, via: 'Claude', name: '  ', lastEdit: 1 }))
      .toBe('Unknown via Claude')
  })
})

describe('bylineView', () => {
  it('names every contributor, agent included, latest edit first', () => {
    expect(bylineView(t, blockByline(WRITTEN)).contributors)
      .toEqual(['fago via Claude', 'fago'])
  })

  it('names nobody for a block that attributes nobody', () => {
    expect(bylineView(t, blockByline(block({}))).contributors).toEqual([])
  })

  it('marks a block an agent had a hand in', () => {
    expect(bylineView(t, blockByline(WRITTEN)).agentAuthored).toBe(true)
  })

  it('leaves a block only people wrote unmarked', () => {
    const human = block({ contributors: [{ uid: 3, agent: null, lastEdit: 1000 }] })
    expect(bylineView(t, blockByline(human)).agentAuthored).toBe(false)
    expect(bylineView(t, blockByline(block({}))).agentAuthored).toBe(false)
  })

  it('says a pending step is awaiting, and names what it waits for', () => {
    const view = bylineView(t, blockByline(block({
      'pending:peer': { by: [3], ok: [] },
      'pending:agent': { by: [3], ok: [] },
    })))

    expect(view.steps.map(s => [s.step, s.state])).toEqual([['agent', 'awaiting'], ['peer', 'awaiting']])
    expect(view.steps[0]!.label).toContain('human')
  })

  it('reads a completed step as signed, naming who signed it and when', () => {
    const view = bylineView(t, blockByline(block({
      'review:peer': { uid: 9, at: 0, vid: 4 },
    })))

    expect(view.steps).toHaveLength(1)
    expect(view.steps[0]).toMatchObject({ step: 'peer', state: 'signed' })
    expect(view.steps[0]!.label).toContain('Reviewed by signer')
  })

  it('reports the flag, not the sign-off, once the block is pending again', () => {
    const view = bylineView(t, blockByline(block({
      'pending:peer': { by: [3], ok: [] },
      'review:peer': { uid: 9, at: 0, vid: 4 },
    })))

    expect(view.steps).toEqual([{ step: 'peer', state: 'awaiting', label: 'Awaiting review' }])
  })

  it('says nothing at all about a step the block has no record for', () => {
    expect(bylineView(t, blockByline(WRITTEN)).steps).toEqual([])
  })
})

describe('bylineTriggerLabel', () => {
  const written = block({
    contributors: [{ uid: 3, agent: null, lastEdit: 1000 }],
    'pending:peer': { by: [3], ok: [] },
  })

  it('bylineTriggerLabel says Review when the view has a step row', () => {
    expect(bylineTriggerLabel(t, bylineView(t, blockByline(written), ['peer'])))
      .toBe('Review and authorship of the block by fago')
  })

  it('bylineTriggerLabel omits Review when the view has no step row', () => {
    expect(bylineTriggerLabel(t, bylineView(t, blockByline(written), ['agent'])))
      .toBe('About this block — edited by fago')
  })

  it('bylineTriggerLabel falls back to a generic name with no contributors', () => {
    expect(bylineTriggerLabel(t, bylineView(t, blockByline(block({})), []))).toBe('About this block')
  })
})

/**
 * OKB-198: the read page and the editor answer the same question one way.
 *
 * The sidecar records a step's flag whether or not the space asks for it —
 * turning the policy on later has to find the history there — so both surfaces
 * filter by what the space enforces. A wiki space runs no peer review, and a
 * page saved there is live the moment it is saved: a byline reading "Awaiting
 * review" on it names a queue that is empty and a publication nothing is
 * holding up.
 */
describe('the read-page byline and the editor mark, under one policy', () => {
  const space = (moderation: boolean): KbSpaceCeProp => ({
    uuid: 'u', id: 1, name: 'Space', path: '/space', readAccess: 'all_users', moderation, agentReview: true,
  })
  /** What presave leaves on a block one person just wrote. */
  const written = block({
    contributors: [{ uid: 3, agent: null, lastEdit: 1000 }],
    'pending:peer': { by: [3], ok: [] },
  })
  const reader = { uid: 9, isAdmin: false }

  it('says a peer review is owed in a space that runs one', () => {
    const steps = spaceReviewSteps(space(true))
    expect(steps).toEqual(['agent', 'peer'])
    expect(reviewMarkOf(LABELS, written, steps, reader))
      .toEqual({ state: 'reviewable', steps: [{ step: 'peer', state: 'reviewable', refusal: null }] })
    expect(bylineView(t, blockByline(written), steps).steps)
      .toEqual([{ step: 'peer', state: 'awaiting', label: 'Awaiting review' }])
  })

  it('says nothing is owed in a wiki space, on both surfaces', () => {
    const steps = spaceReviewSteps(space(false))
    expect(steps).toEqual(['agent'])
    expect(reviewMarkOf(LABELS, written, steps, reader)).toBeNull()
    expect(bylineView(t, blockByline(written), steps).steps).toEqual([])
    // The contributor is still named — who wrote it is not a review claim.
    expect(bylineView(t, blockByline(written), steps).contributors).toEqual(['fago'])
  })

  it('keeps a sign-off that was actually given, whatever the space enforces', () => {
    const signed = block({
      contributors: [{ uid: 3, agent: null, lastEdit: 1000 }],
      'review:peer': { uid: 9, at: 1700000000, vid: 4 },
    })
    for (const steps of [spaceReviewSteps(space(true)), spaceReviewSteps(space(false))]) {
      expect(bylineView(t, blockByline(signed), steps).steps[0])
        .toMatchObject({ step: 'peer', state: 'signed' })
    }
  })

  // `at` is Drupal's request time in seconds. Read as milliseconds it lands in
  // January 1970 for every sign-off ever recorded.
  it('reads the sign-off time as seconds', () => {
    expect(signedOn(1700000000)).toContain('2023')
  })

  it('falls closed when the policy did not reach the page', () => {
    const steps = spaceReviewSteps(undefined)
    expect(steps).toEqual(['agent', 'peer'])
    expect(bylineView(t, blockByline(written)).steps)
      .toEqual(bylineView(t, blockByline(written), steps).steps)
  })
})
