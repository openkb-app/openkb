import { describe, expect, it, vi } from 'vitest'
import { componentPropErrorsOfMarkdown } from './component-props'
import type { UserRefLookup } from './component-props'

/** The users the site shows the writer. */
const SITE_USERS: Record<number, string> = { 7: 'Avery Quinn', 12: 'Sam Lee' }

/** A lookup over {@link SITE_USERS}, with `stored` as the page's stored markdown. */
function lookupOf(stored = ''): UserRefLookup & { findUsers: ReturnType<typeof vi.fn> } {
  const findUsers = async (uids: number[]) => {
    const known = uids.filter(uid => SITE_USERS[uid])
    return known.map(uid => ({ uid, name: SITE_USERS[uid]! }))
  }
  return {
    findUsers: vi.fn(findUsers),
    storedMarkdown: vi.fn(async () => stored),
  }
}

describe('componentPropErrorsOfMarkdown', () => {
  it('lets valid typed props and untyped ones through', async () => {
    expect(await componentPropErrorsOfMarkdown('::decision{title="Ship" date="2026-11-17" owner="Avery Quinn (7), Sam Lee (12)"}\nWeekly.\n::', lookupOf())).toEqual([])
    expect(await componentPropErrorsOfMarkdown('Plain text: no component.', lookupOf())).toEqual([])
  })

  it('names each refused prop of each component, nested ones included', async () => {
    const markdown = '::callout{type="info"}\n::decision{date="31.12.2012" owner="adfasdf"}\nWeekly.\n::\n::'
    expect(await componentPropErrorsOfMarkdown(markdown, lookupOf())).toEqual([
      'Decision: date "31.12.2012" is not a date as YYYY-MM-DD; owner "adfasdf" is not a list of users as "Name (uid), Name (uid)"',
    ])
  })

  it('refuses a date outside 1900 to 2999, as the editor does', async () => {
    expect(await componentPropErrorsOfMarkdown('::decision{date="0006-02-03"}\nA.\n::', lookupOf())).toEqual([
      'Decision: date "0006-02-03" is not a date between 1900 and 2999',
    ])
  })

  it('refuses a value outside an enum, of every component', async () => {
    expect(await componentPropErrorsOfMarkdown('::decision{status="bogus"}\nWeekly.\n::', lookupOf())).toEqual(['Decision: status "bogus" is not one of accepted, proposed, superseded'])
    expect(await componentPropErrorsOfMarkdown('::callout{type="loud"}\nHi.\n::', lookupOf())).toHaveLength(1)
    expect(await componentPropErrorsOfMarkdown('::decision{status="superseded"}\nWeekly.\n::', lookupOf())).toEqual([])
  })

  it('refuses an owner who is no site user, asking once for all uids', async () => {
    const lookup = lookupOf()
    const markdown = '::decision{owner="Avery Quinn (7), Ghost (99)"}\nA.\n::\n\n::decision{owner="Sam Lee (12)"}\nB.\n::'
    expect(await componentPropErrorsOfMarkdown(markdown, lookup)).toEqual(['Decision: owner names no site user as "Ghost (99)"'])
    expect(lookup.findUsers).toHaveBeenCalledExactlyOnceWith([7, 99, 12])
  })

  it('refuses a uid under another user\'s name as it refuses an unknown uid, naming no user', async () => {
    const misnamed = await componentPropErrorsOfMarkdown('::decision{owner="Mallory (7)"}\nA.\n::', lookupOf())
    const unknown = await componentPropErrorsOfMarkdown('::decision{owner="Mallory (99)"}\nA.\n::', lookupOf())
    expect(misnamed).toEqual(['Decision: owner names no site user as "Mallory (7)"'])
    expect(unknown).toEqual(['Decision: owner names no site user as "Mallory (99)"'])
    expect(misnamed.join()).not.toContain('Avery')
  })

  it('lets a stored owner through unchanged, even one the site no longer shows', async () => {
    const stored = '::decision{owner="Gone User (99), Avery Quinn (7)"}\nA.\n::'
    const lookup = lookupOf(stored)
    expect(await componentPropErrorsOfMarkdown('::decision{title="Renamed" owner="Gone User (99), Avery Quinn (7)"}\nA, edited.\n::', lookup)).toEqual([])
    expect(lookup.findUsers).not.toHaveBeenCalled()
  })

  it('looks up only the references the page does not store yet', async () => {
    const lookup = lookupOf('::decision{owner="Gone User (99), Old Name (98)"}\nA.\n::')
    expect(await componentPropErrorsOfMarkdown('::decision{owner="Gone User (99), Sam Lee (12), New Name (98)"}\nA.\n::', lookup)).toEqual([
      'Decision: owner names no site user as "New Name (98)"',
    ])
    expect(lookup.findUsers).toHaveBeenCalledExactlyOnceWith([12, 98])
  })

  it('refuses more new users than one lookup takes', async () => {
    const owners = Array.from({ length: 51 }, (_, i) => `User ${i + 1} (${i + 1})`).join(', ')
    const lookup = lookupOf()
    expect(await componentPropErrorsOfMarkdown(`::decision{owner="${owners}"}\nA.\n::`, lookup)).toEqual(['Decision: more than 50 users that the page does not name yet'])
    expect(lookup.findUsers).not.toHaveBeenCalled()
  })

  it('keeps the schema errors of another component beside the too-many message', async () => {
    const owners = Array.from({ length: 51 }, (_, i) => `User ${i + 1} (${i + 1})`).join(', ')
    const markdown = `::decision{date="tomorrow"}\nA.\n::\n\n::decision{owner="${owners}"}\nB.\n::`
    expect(await componentPropErrorsOfMarkdown(markdown, lookupOf())).toEqual([
      'Decision: date "tomorrow" is not a date as YYYY-MM-DD',
      'Decision: more than 50 users that the page does not name yet',
    ])
  })

  it('reads neither the page nor the users when no owner is written', async () => {
    const lookup = lookupOf()
    await componentPropErrorsOfMarkdown('::decision{title="Ship"}\nWeekly.\n::', lookup)
    expect(lookup.findUsers).not.toHaveBeenCalled()
    expect(lookup.storedMarkdown).not.toHaveBeenCalled()
  })
})
