/**
 * Drupal's local tasks, as the CE-API response carries them: each one Drupal's
 * access answer for that operation.
 *
 * Tasks are told apart by their URL path, never by label: labels follow the
 * request's UI language.
 */

/** A local task as the CE-API response carries it. */
export interface LocalTask {
  label?: string
  url?: string
}

/** The node operations the frontend asks the tasks about. */
export type NodeTaskOperation = 'edit' | 'delete' | 'revisions' | 'latest'

const NODE_TASK_PATH = /^\/node\/\d+\/(edit|delete|revisions|latest)$/

/**
 * The node operation a task links to, or `null` for any other task.
 *
 * Takes the path only, so a page alias ending in `/edit` stays `null`.
 */
export function nodeTaskOperation(task: LocalTask | null | undefined): NodeTaskOperation | null {
  if (typeof task?.url !== 'string') {
    return null
  }
  const path = new URL(task.url, 'http://localhost').pathname
  const match = NODE_TASK_PATH.exec(path)
  return match ? match[1] as NodeTaskOperation : null
}

/** The task for one node operation, or `null` when the session may not use it. */
export function findNodeTask(tasks: readonly LocalTask[], operation: NodeTaskOperation): LocalTask | null {
  return tasks.find(task => nodeTaskOperation(task) === operation) ?? null
}
