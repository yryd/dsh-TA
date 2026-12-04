#!/usr/bin/env node
/**
 * 一条命令查看 TA 家的可观测状态：四件套、最近维护运行、日记、情绪、纠正、建议。
 * 用法：node scripts/inspect-home.mjs [TA_HOME]   默认 ~/TATA/home
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const home = resolve(process.argv[2] ?? process.env.TA_HOME ?? join(homedir(), 'TATA/home'))
const read = path => {
  try { return readFileSync(path, 'utf8') } catch { return null }
}
const json = path => {
  const text = read(path)
  if (!text) return null
  try { return JSON.parse(text) } catch { return null }
}
const lines = (text, n) => (text ?? '').trim().split('\n').filter(Boolean).slice(-n)
const chars = text => (text ?? '').trim().length

console.log(`TA home: ${home}`)
if (!existsSync(home)) {
  console.log('（家不存在）')
  process.exit(0)
}

const core = [
  ['SOUL.md', 'SOUL', 2500],
  ['self/ME.md', 'self/ME', 2500],
  ['RECENT-MEMORY.md', 'RECENT', 1200],
  ['认识/USER.md', '认识/USER', 1200],
]
console.log('\n## 四件套')
for (const [file, label, cap] of core) {
  const text = read(join(home, file))
  if (text === null) { console.log(`- ${label}: 不存在`); continue }
  const n = chars(text)
  const mtime = statSync(join(home, file)).mtime.toISOString().replace('T', ' ').slice(0, 19)
  console.log(`- ${label}: ${n}/${cap} 字${n > cap ? '（注入会截断）' : ''}  更新于 ${mtime}`)
}

console.log('\n## 最近维护运行')
const runs = lines(read(join(home, 'state/runs.jsonl')), 3).map(line => { try { return JSON.parse(line) } catch { return null } }).filter(Boolean)
if (runs.length === 0) console.log('- 还没有运行记录')
for (const run of runs.reverse()) {
  const stages = (run.stages ?? []).map(s => `${s.stage}:${s.status}`).join(' ')
  console.log(`- ${run.runId} ${run.runDate} ${run.status}  费用 ${run.usage?.costCny ?? '?'}  ${stages}`)
  console.log(`  产物: ${(run.artifacts ?? []).join(', ') || '（无）'}`)
}
const state = json(join(home, 'state/maintenance-state.json'))
if (state) console.log(`  状态机: lastSuccessDate=${state.lastSuccessDate ?? 'null'} attemptsToday=${state.attemptsToday} nextRetryAt=${state.nextRetryAt ?? 'null'} consecutiveFailures=${state.consecutiveFailures}`)
if (state?.weekly) console.log(`  周更: lastSuccessAnchor=${state.weekly.lastSuccessAnchor ?? '还没整理过'} retryCount=${state.weekly.retryCount ?? 0}`)

console.log('\n## 日记')
const diaryDir = join(home, 'diary')
const diaries = existsSync(diaryDir) ? readdirSync(diaryDir).filter(name => /^\d{4}-\d{2}-\d{2}\.md$/.test(name)).sort() : []
console.log(diaries.length === 0 ? '- 还没有日记' : `- 共 ${diaries.length} 篇，最近：${diaries.slice(-5).join(', ')}`)

console.log('\n## 情绪')
const mood = json(join(home, 'state/mood.json'))
console.log(mood ? `- current: ${mood.current?.label ?? '?'} valence=${mood.current?.valence ?? '?'} energy=${mood.current?.energy ?? '?'} attention=${mood.current?.attention ?? '?'} updatedAt=${mood.current?.updatedAt ?? '?'}` : '- 还没有 mood.json（默认平静）')
const appraisals = lines(read(join(home, 'state/appraisals.jsonl')), 5)
console.log(`- appraisal: ${appraisals.length ? `${appraisals.length}+ 条，最近一条 ${JSON.parse(appraisals.at(-1)).event ?? ''}` : '（无）'}`)

console.log('\n## 纠正与 SOUL 建议')
const corrections = json(join(home, 'state/pending-corrections.json'))?.items ?? []
console.log(`- pending-corrections: ${corrections.length} 条${corrections.length ? `（最近：${corrections.slice(-2).map(item => item.text).join('；')}）` : ''}`)
const proposals = lines(read(join(home, 'state/soul-proposals.jsonl')), 100).map(line => { try { return JSON.parse(line) } catch { return null } }).filter(Boolean)
const pending = proposals.filter(item => item.status === 'pending')
console.log(`- soul-proposals: ${proposals.length} 条，pending ${pending.length}`)

console.log('\n## 今日 usage')
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const usageText = read(join(home, 'state/usage', `${today}.jsonl`))
if (!usageText) console.log('- 今天还没有 usage 记录')
else {
  const records = lines(usageText, 1000).map(line => { try { return JSON.parse(line) } catch { return null } }).filter(Boolean)
  const total = records.reduce((sum, item) => sum + (Number(item.costCny) || 0), 0)
  const byCategory = {}
  for (const item of records) byCategory[item.category] = (byCategory[item.category] ?? 0) + 1
  console.log(`- ${records.length} 条调用，合计 ¥${total.toFixed(4)}；分类：${Object.entries(byCategory).map(([k, v]) => `${k}:${v}`).join(' ') || '（无）'}`)
}
