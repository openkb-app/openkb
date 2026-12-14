/**
 * Saves the Trust & Agent skills form when one of its choices changed.
 *
 * Submits through the form's Save button, which stores the rows that changed.
 * Returns whether the form was submitted.
 */
export function saveFormOfChangedChoice(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLSelectElement) || !target.form) return false
  const button = target.form.querySelector<HTMLButtonElement | HTMLInputElement>('[type="submit"]')
  if (!button) return false
  target.form.requestSubmit(button)
  return true
}
