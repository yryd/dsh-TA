import { readFileSync } from 'node:fs'
import { withinHome, writeAtomic } from '../storage/index.js'

export function readNoteLines(config) {
  try {
    return readFileSync(withinHome('notes/note.md', config), 'utf8').split(/\r?\n/).filter(Boolean)
  } catch {
    return []
  }
}

export function addNote(config, text) {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!line) throw new Error('text is required')
  const lines = [...readNoteLines(config), line].slice(-80)
  writeAtomic(withinHome('notes/note.md', config), lines.join('\n') + '\n')
  return `notes/note.md (${lines.length}/80)`
}
