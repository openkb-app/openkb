// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest'
import { saveFormOfChangedChoice } from './skill-trust'

/**
 * The Trust & Agent skills table as Drupal renders it: per row the space and the
 * three choices, and one Save button for the form.
 */
const ROWS = `
<form>
  <table><tbody>
    <tr>
      <td><a href="/demo-wiki">Demo wiki</a></td>
      <td><label for="edit-spaces-6-skills">Agent skills of Demo wiki</label>
        <select id="edit-spaces-6-skills" name="spaces[6][skills]">
          <option value="use" selected="selected">Use</option>
          <option value="ask_first">Ask first</option>
          <option value="ignore">Ignore</option>
        </select></td>
    </tr>
    <tr>
      <td><a href="/lobby">Lobby</a></td>
      <td><select name="spaces[7][skills]">
          <option value="use">Use</option>
          <option value="ask_first" selected="selected">Ask first</option>
          <option value="ignore">Ignore</option>
        </select></td>
    </tr>
  </tbody></table>
  <div class="form-actions"><input type="submit" name="op" value="Save" class="button--primary"></div>
</form>`

/**
 * Renders the rows into the document.
 */
function renderRows(): HTMLFormElement {
  document.body.innerHTML = ROWS
  return document.querySelector('form')!
}

describe('saveFormOfChangedChoice', () => {
  it('saves the form through its Save button', () => {
    const form = renderRows()
    const requestSubmit = vi.spyOn(form, 'requestSubmit').mockImplementation(() => {})
    const select = document.querySelector<HTMLSelectElement>('select[name="spaces[7][skills]"]')!
    select.value = 'ignore'

    expect(saveFormOfChangedChoice(select)).toBe(true)
    expect(requestSubmit).toHaveBeenCalledWith(document.querySelector('[name="op"]'))
  })

  it('saves nothing for a change outside a choice', () => {
    const form = renderRows()
    const requestSubmit = vi.spyOn(form, 'requestSubmit').mockImplementation(() => {})

    expect(saveFormOfChangedChoice(document.querySelector('a'))).toBe(false)
    expect(saveFormOfChangedChoice(null)).toBe(false)
    expect(requestSubmit).not.toHaveBeenCalled()
  })
})
