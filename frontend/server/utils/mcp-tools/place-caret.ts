import { joinWriteSession, resolveWriteSubject } from '../agent-write'
import { placedCursor } from '../agent-peer'
import { TARGET_PROPERTIES } from './schemas'
import { sessionRefusal, writeRefusal } from './write'
import { answered, type KbTool } from './types'

/**
 * Shows the agent's caret on a block, or a selection on a quote in it, to the
 * people in the page. Writes no content.
 *
 * Admitted by the same gate as a write. The caret goes 20 s after the last
 * placement or write (`CARET_HOLD_MS` in agent-peer.ts).
 */
export function placeCaretTool(): KbTool {
  return {
    name: 'placeCaret',
    manifestName: 'place_caret',
    inputSchema: {
      type: 'object',
      properties: {
        ...TARGET_PROPERTIES,
        block: { type: 'string' },
        quote: { type: 'string' },
        occurrence: { type: 'integer', minimum: 1 },
      },
      required: ['block'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean', description: 'Whether the caret is shown.' },
        nid: { type: 'integer' },
        block: { type: 'string' },
        quote: { type: 'string' },
        message: { type: 'string', description: 'Why the caret was refused. Nothing is shown.' },
      },
      required: ['ok'],
      additionalProperties: false,
    },
    async run(args, { event }) {
      const { block, quote, occurrence } = args
      if (typeof block !== 'string' || block === '') {
        return writeRefusal('placeCaret requires a "block" string.')
      }
      if (quote !== undefined && (typeof quote !== 'string' || quote === '')) {
        return writeRefusal('"quote" must be a non-empty string.')
      }
      const count = occurrence ?? 1
      if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) {
        return writeRefusal('"occurrence" must be an integer from 1.')
      }
      if (occurrence !== undefined && quote === undefined) {
        return writeRefusal('"occurrence" counts occurrences of "quote"; pass the quote too.')
      }
      let release = () => {}
      try {
        const subject = await resolveWriteSubject(event, {
          nid: args.nid as number | undefined,
          path: args.path as string | undefined,
        })
        const { session, keepAlive } = await joinWriteSession(event, subject)
        release = keepAlive()
        const cursor = placedCursor(session.doc, block, quote as string | undefined, count)
        session.placeCaret(cursor)
        const where = quote === undefined ? `block ${block}` : `"${quote}" in block ${block}`
        return answered(`Caret placed on ${where}.`, {
          ok: true,
          nid: subject.nid,
          block,
          ...(quote === undefined ? {} : { quote }),
        })
      }
      catch (err) {
        return sessionRefusal(err)
      }
      finally {
        release()
      }
    },
  }
}
