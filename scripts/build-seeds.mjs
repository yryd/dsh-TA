#!/usr/bin/env node
/**
 * Build the compact offline corpus used by the outing random-seed layer.
 *
 * Sources:
 *   - jieba/dict.txt (MIT)            https://github.com/fxsjy/jieba
 *   - THUOCL_*.txt (free, cite)       https://github.com/thunlp/THUOCL
 *
 * The generated file is `src/host/outing/seeds/seeds.json`:
 *
 *   {
 *     "version": 1,
 *     "categories": ["general", "it", ...],          // fixed order, indexes below
 *     "words": [["城市", 0, 34488], ...]              // [word, categoryIndex, frequency]
 *   }
 *
 * Words are 2-6 Han characters, unique across the whole file, and ordered by
 * category then frequency (descending), so rerunning the script on the same
 * inputs produces byte-identical output except where upstream data changes.
 *
 * Usage:
 *   node scripts/build-seeds.mjs                       # read /tmp sources, write seeds.json
 *   node scripts/build-seeds.mjs --source-dir /tmp     # explicit local source directory
 *   node scripts/build-seeds.mjs --download            # fetch missing sources into the cache
 *   node scripts/build-seeds.mjs --count 15000 --out path/to/seeds.json
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_OUT = join(ROOT, 'src/host/outing/seeds/seeds.json')
const DEFAULT_CACHE = join(ROOT, 'node_modules/.cache/ta-seeds')
const DEFAULT_COUNT = 15000
const DEFAULT_LOCAL_DIR = '/tmp'

const JIEBA_URL = 'https://raw.githubusercontent.com/fxsjy/jieba/master/jieba/dict.txt'
const THUOCL_BASE = 'https://raw.githubusercontent.com/thunlp/THUOCL/master/data/'

// Quotas keep the corpus broad: general vocabulary plus concrete categories.
// Categories that cannot meet their quota are topped up from `general`.
const CATEGORIES = [
  { id: 'general', file: null, quota: 6500 },
  { id: 'it', file: 'THUOCL_IT.txt', quota: 1200 },
  { id: 'finance', file: 'THUOCL_caijing.txt', quota: 700 },
  { id: 'idiom', file: 'THUOCL_chengyu.txt', quota: 1000 },
  { id: 'place', file: 'THUOCL_diming.txt', quota: 1200 },
  { id: 'history', file: 'THUOCL_lishimingren.txt', quota: 600 },
  { id: 'poem', file: 'THUOCL_poem.txt', quota: 800 },
  { id: 'medical', file: 'THUOCL_medical.txt', quota: 800 },
  { id: 'food', file: 'THUOCL_food.txt', quota: 800 },
  { id: 'law', file: 'THUOCL_law.txt', quota: 500 },
  { id: 'car', file: 'THUOCL_car.txt', quota: 350 },
  { id: 'animal', file: 'THUOCL_animal.txt', quota: 550 },
]

const JIEBA_FILE = 'jieba-dict.txt'

// Noun/verb/adjective-ish POS tags. Function words (pronoun, particle,
// numeral, adverb, preposition, ...) make poor exploration seeds.
const CONTENT_POS = new Set([
  'n', 'nr', 'ns', 'nt', 'nz', 'nrt', 'nrfg', 'ng',
  'v', 'vn', 'a', 'an', 'i', 'j', 'l', 's', 'g', 'b',
])

const WORD_RE = /^[\u4e00-\u9fff]{2,6}$/u
const BOM_RE = /^\uFEFF/

function parseArgs(argv) {
  const options = {
    count: DEFAULT_COUNT,
    out: DEFAULT_OUT,
    sourceDir: null,
    cacheDir: DEFAULT_CACHE,
    download: false,
    quiet: false,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--count') options.count = Number(argv[++index])
    else if (arg === '--out') options.out = resolve(argv[++index])
    else if (arg === '--source-dir') options.sourceDir = resolve(argv[++index])
    else if (arg === '--cache') options.cacheDir = resolve(argv[++index])
    else if (arg === '--download') options.download = true
    else if (arg === '--quiet') options.quiet = true
    else if (arg === '--help' || arg === '-h') {
      console.log('usage: node scripts/build-seeds.mjs [--count N] [--out FILE] [--source-dir DIR] [--cache DIR] [--download] [--quiet]')
      process.exit(0)
    } else {
      throw new Error(`unknown argument: ${arg}`)
    }
  }
  if (!Number.isSafeInteger(options.count) || options.count < 100) {
    throw new Error('--count must be an integer >= 100')
  }
  return options
}

function readSourceFile(name, options) {
  if (options.sourceDir) {
    const path = join(options.sourceDir, name)
    if (!existsSync(path)) throw new Error(`source file not found: ${path}`)
    return readFileSync(path, 'utf8')
  }
  const local = join(DEFAULT_LOCAL_DIR, name)
  if (existsSync(local)) return readFileSync(local, 'utf8')
  return readCachedSource(name, options)
}

async function readCachedSource(name, options) {
  const cached = join(options.cacheDir, name)
  if (!existsSync(cached)) {
    if (!options.download) {
      throw new Error(
        `source file not found: ${cached}\n`
        + `  run with --download to fetch it, or pass --source-dir with local copies`,
      )
    }
    const url = name === JIEBA_FILE ? JIEBA_URL : `${THUOCL_BASE}${name}`
    if (!options.quiet) console.log(`downloading ${url}`)
    const response = await fetch(url)
    if (!response.ok) throw new Error(`download failed: ${url} HTTP ${response.status}`)
    mkdirSync(options.cacheDir, { recursive: true })
    writeFileSync(cached, Buffer.from(await response.arrayBuffer()))
  }
  return readFileSync(cached, 'utf8')
}

function parseLines(text) {
  // THUOCL_diming.txt is CR-only; other tables are LF. Always accept both.
  return text.replace(BOM_RE, '').split(/\r\n|\r|\n/)
}

function parseTable(text) {
  const words = new Map()
  for (const line of parseLines(text)) {
    const [word, frequency] = line.trim().split(/\s+/)
    if (!word || !WORD_RE.test(word)) continue
    const freq = Number(frequency)
    const value = Number.isFinite(freq) && freq > 0 ? freq : 0
    if (!words.has(word) || words.get(word) < value) words.set(word, value)
  }
  return words
}

function sortedWords(words) {
  return [...words].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-Hans-CN'))
}

function parseJieba(text) {
  const words = new Map()
  for (const line of parseLines(text)) {
    const [word, frequency, pos] = line.trim().split(/\s+/)
    if (!word || !WORD_RE.test(word)) continue
    if (!CONTENT_POS.has(pos)) continue
    const freq = Number(frequency)
    const value = Number.isFinite(freq) && freq > 0 ? freq : 0
    if (!words.has(word) || words.get(word) < value) words.set(word, value)
  }
  return words
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const jiebaText = readSourceFile(JIEBA_FILE, options)
  const selected = new Map() // word -> { categoryIndex, frequency }
  const categoryIndex = new Map(CATEGORIES.map((category, index) => [category.id, index]))
  const perCategory = []

  for (const [index, category] of CATEGORIES.entries()) {
    if (!category.file) {
      perCategory.push(0)
      continue
    }
    let text
    try {
      text = await readSourceFile(category.file, options)
    } catch (error) {
      if (!options.quiet) console.warn(`skip ${category.id}: ${error.message.split('\n')[0]}`)
      perCategory.push(0)
      continue
    }
    let taken = 0
    for (const [word, frequency] of sortedWords(parseTable(text))) {
      if (taken >= category.quota) break
      if (selected.has(word)) continue
      selected.set(word, { categoryIndex: index, frequency })
      taken += 1
    }
    perCategory.push(taken)
  }

  const generalIndex = categoryIndex.get('general')
  for (const [word, frequency] of sortedWords(parseJieba(jiebaText))) {
    if (selected.size >= options.count) break
    if (selected.has(word)) continue
    selected.set(word, { categoryIndex: generalIndex, frequency })
  }

  const categories = CATEGORIES.map(category => category.id)
  const words = [...selected]
    .sort((a, b) => a[1].categoryIndex - b[1].categoryIndex || b[1].frequency - a[1].frequency || a[0].localeCompare(b[0], 'zh-Hans-CN'))
    .map(([word, meta]) => [word, meta.categoryIndex, meta.frequency])

  if (words.length !== options.count) {
    throw new Error(`only ${words.length} words available, ${options.count} requested`)
  }

  const payload = { version: 1, categories, words }
  const text = JSON.stringify(payload)
  mkdirSync(dirname(options.out), { recursive: true })
  writeFileSync(options.out, text)

  const size = statSync(options.out).size
  if (!options.quiet) {
    const generalTaken = selected.size - perCategory.slice(1).reduce((sum, value) => sum + value, 0)
    console.log(`wrote ${options.out}`)
    console.log(`words=${words.length} bytes=${size} (${(size / 1024).toFixed(1)} KB) categories=${categories.length}`)
    for (const [index, category] of CATEGORIES.entries()) {
      const count = index === generalIndex ? generalTaken : perCategory[index]
      console.log(`  ${category.id.padEnd(8)} ${count}`)
    }
  }
}

main().catch((error) => {
  console.error(error.message)
  process.exit(1)
})
