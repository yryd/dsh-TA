import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { withinHome } from '../storage/index.js'

export function wikiRelative(value) {
  const relative = String(value ?? '').trim()
  if (!relative.startsWith('认识/') || !relative.endsWith('.md') || relative.includes('..')) {
    throw new Error('path must be 认识/<topic>.md')
  }
  if (relative === '认识/USER.md') throw new Error('认识/USER.md 由维护任务维护，不能用 ta_wiki_write 改写')
  return relative
}

export function wikiList(config) {
  let names = []
  try {
    names = readdirSync(resolve(config.taHome, '认识'))
  } catch {
    return '（还没有主题认识）'
  }
  const topics = names
    .filter(name => name.endsWith('.md') && name !== 'USER.md')
    .sort()
  if (topics.length === 0) return '（还没有主题认识）'
  return topics.map(name => `- 认识/${name}`).join('\n')
}

export function wikiRead(config, args) {
  const relative = wikiRelative(args.path)
  try {
    return readFileSync(withinHome(relative, config), 'utf8').slice(0, 20000)
  } catch {
    return `没有 ${relative}。`
  }
}
