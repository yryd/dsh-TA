import { createHash } from 'node:crypto'

export function sha256Revision(text) {
  return `sha256:${createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex')}`
}
