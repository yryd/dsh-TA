import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { generateSeedCandidates } from '../src/host/outing/seeds/index.js'
import {
  corpusFromStrings, fallbackCorpus, loadCorpus, resetCorpusCache, sampleCorpusWords,
} from '../src/host/outing/seeds/corpus.js'
import { clearTrendCache, collectTrendCandidates, normalizeTrendSources } from '../src/host/outing/seeds/trend.js'
import { parseCustomHeaders, readJsonPath } from '../src/host/outing/seeds/custom.js'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const SEEDS_PATH = join(ROOT, 'src/host/outing/seeds/seeds.json')
const HAN_WORD = /^[\u4e00-\u9fff]{2,6}$/u

function jsonResponse(body) {
  return { ok: true, status: 200, json: async () => body }
}

function categoryOf(corpus, word) {
  return corpus.wordsByCategory.findIndex(group => group.some(entry => entry.word === word))
}

test('packaged corpus loads with 15000 unique Han words and categories', () => {
  resetCorpusCache()
  const corpus = loadCorpus()
  assert.equal(corpus.version, 1)
  assert.equal(corpus.count, 15000)
  assert.equal(corpus.categories[0], 'general')
  assert.ok(corpus.categories.length >= 10)
  const all = corpus.wordsByCategory.flat()
  assert.equal(new Set(all.map(entry => entry.word)).size, all.length)
  for (const entry of all) assert.match(entry.word, HAN_WORD)
  for (const category of corpus.categories) {
    const index = corpus.categories.indexOf(category)
    assert.ok(corpus.wordsByCategory[index].length > 0, `${category} should not be empty`)
  }
  const bytes = readFileSync(SEEDS_PATH).length
  assert.ok(bytes > 100000 && bytes < 1024 * 1024, `unexpected seeds.json size: ${bytes}`)
})

test('corpus sampling prefers distinct categories and avoids excluded words', () => {
  const corpus = loadCorpus()
  const picks = sampleCorpusWords(corpus, { count: 3, random: () => 0.5 })
  assert.equal(picks.length, 3)
  assert.equal(new Set(picks).size, 3)
  assert.notEqual(categoryOf(corpus, picks[0]), categoryOf(corpus, picks[1]))

  const first = sampleCorpusWords(corpus, { count: 1, random: () => 0 })[0]
  const second = sampleCorpusWords(corpus, { count: 1, exclude: [first], random: () => 0 })[0]
  assert.notEqual(second, first)

  const tiny = corpusFromStrings(['甲词', '乙词', '丙词'])
  assert.deepEqual(sampleCorpusWords(tiny, { count: 3, random: () => 0 }).length, 3)
  assert.ok(fallbackCorpus().count >= 20)
})

test('hybrid returns 2 corpus + 1 trend with browser headers and code check', async () => {
  clearTrendCache()
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    if (url.includes('bilibili')) {
      return jsonResponse({ code: 0, data: { list: [{ title: '视频标题甲' }, { title: '视频标题乙' }] } })
    }
    if (url.includes('moegirl')) {
      return jsonResponse({ query: { random: [{ title: '萌娘条目' }] } })
    }
    throw new Error(`unexpected url: ${url}`)
  }
  const result = await generateSeedCandidates(
    { outingTrendSources: ['bilibili', 'moegirl'] },
    { fetchImpl, now: 1000, random: () => 0.5 },
  )
  assert.equal(result.candidates.length, 3)
  assert.equal(new Set(result.candidates).size, 3)
  assert.equal(result.seedSource, 'mixed')
  assert.equal(result.fallback, null)
  const trendWords = ['视频标题甲', '视频标题乙', '萌娘条目']
  assert.equal(result.candidates.filter(candidate => trendWords.includes(candidate)).length, 1)

  const bilibili = calls.find(call => call.url.includes('bilibili'))
  assert.match(bilibili.init.headers['user-agent'], /Mozilla/)
  assert.equal(bilibili.init.headers.referer, 'https://www.bilibili.com/')
})

test('bilibili -352 and empty moegirl are failures, so hybrid falls back to corpus', async () => {
  clearTrendCache()
  const fetchImpl = async (url) => {
    if (url.includes('bilibili')) return jsonResponse({ code: -352, message: 'risk control' })
    return jsonResponse({ query: { random: [] } })
  }
  const result = await generateSeedCandidates(
    { outingTrendSources: ['bilibili', 'moegirl'] },
    { fetchImpl, now: 2000, random: () => 0.3 },
  )
  assert.equal(result.candidates.length, 3)
  assert.equal(new Set(result.candidates).size, 3)
  assert.equal(result.seedSource, 'corpus')
  assert.match(result.fallback, /当下层不可用/)
})

test('trend cache is reused for 30 minutes and refreshed afterwards', async () => {
  clearTrendCache()
  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    return jsonResponse({ code: 0, data: { list: [{ title: '缓存标题' }] } })
  }
  const config = { outingTrendSources: ['bilibili'] }
  const first = await generateSeedCandidates(config, { fetchImpl, now: 10_000, random: () => 0.5 })
  const second = await generateSeedCandidates(config, { fetchImpl, now: 20_000, random: () => 0.5 })
  assert.equal(calls, 1)
  assert.equal(first.seedSource, 'mixed')
  assert.equal(second.seedSource, 'mixed')
  await generateSeedCandidates(config, { fetchImpl, now: 10_000 + 30 * 60 * 1000 + 1, random: () => 0.5 })
  assert.equal(calls, 2)
})

test('zhihu hot list decodes GBK and UTF-8 bodies without response.json()', async () => {
  clearTrendCache()
  const prefix = Buffer.from('{"data":[{"target":{"title":"')
  const title = Buffer.from([0xb2, 0xe2, 0xca, 0xd4]) // 测试 in GBK
  const suffix = Buffer.from('"}}]}')
  let jsonCalled = false
  const gbkFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => { jsonCalled = true; throw new Error('json() must not be used for zhihu') },
    arrayBuffer: async () => Buffer.concat([prefix, title, suffix]),
  })
  const gbk = await collectTrendCandidates({ sources: ['zhihu'], fetchImpl: gbkFetch, now: 3000, timeoutMs: 500 })
  assert.deepEqual(gbk.errors, [])
  assert.equal(gbk.items[0].title, '测试')
  assert.equal(jsonCalled, false)

  // The live endpoint returned UTF-8 on 2026-12-06 even though earlier
  // measurements saw GBK; both must decode correctly.
  clearTrendCache()
  const utf8Body = Buffer.from(JSON.stringify({ data: [{ target: { title: '南京面馆' } }] }), 'utf8')
  const utf8Fetch = async () => ({ ok: true, status: 200, arrayBuffer: async () => utf8Body })
  const utf8 = await collectTrendCandidates({ sources: ['zhihu'], fetchImpl: utf8Fetch, now: 3100, timeoutMs: 500 })
  assert.deepEqual(utf8.errors, [])
  assert.equal(utf8.items[0].title, '南京面馆')
})

test('custom provider expands URL, sends header, reads JSON path, and tops up from corpus', async () => {
  let received = null
  const fetchImpl = async (url, init) => {
    received = { url, init }
    return jsonResponse({ data: { items: [{ title: '自定义甲' }, { title: '自定义乙' }] } })
  }
  const config = {
    outingRandomSource: 'custom',
    outingCustomUrl: 'https://example.test/api?n={count}&r={random}',
    outingCustomJsonPath: 'data.items.title',
    outingCustomHeader: 'X-Api-Key: test-key',
  }
  const result = await generateSeedCandidates(config, { fetchImpl, now: 4000, random: () => 0.5 })
  assert.equal(result.candidates.length, 3)
  assert.equal(new Set(result.candidates).size, 3)
  assert.deepEqual(result.candidates.slice(0, 2).sort(), ['自定义乙', '自定义甲'].sort())
  assert.equal(result.seedSource, 'mixed')
  assert.match(received.url, /n=3&r=500000000$/)
  assert.equal(received.init.headers['X-Api-Key'], 'test-key')

  assert.deepEqual(readJsonPath({ data: { list: ['一', '二'] } }, 'data.list'), ['一', '二'])
  assert.deepEqual(parseCustomHeaders('A: b\nC: d'), { A: 'b', C: 'd' })
  assert.deepEqual(normalizeTrendSources(['zhihu', 'bogus', 'zhihu']), ['zhihu'])
  assert.deepEqual(normalizeTrendSources(undefined), ['bilibili', 'moegirl'])
})

test('custom provider failure falls back to corpus without throwing', async () => {
  const result = await generateSeedCandidates(
    { outingRandomSource: 'custom', outingCustomUrl: 'https://example.test/api' },
    { fetchImpl: async () => { throw new Error('boom') }, now: 5000, random: () => 0.5 },
  )
  assert.equal(result.candidates.length, 3)
  assert.equal(result.seedSource, 'corpus')
  assert.match(result.fallback, /自定义源不可用/)
})

test('trend mode returns trend words only when enough are available', async () => {
  clearTrendCache()
  const fetchImpl = async () => jsonResponse({
    code: 0,
    data: { list: [{ title: '甲标题' }, { title: '乙标题' }, { title: '丙标题' }, { title: '丁标题' }] },
  })
  const result = await generateSeedCandidates(
    { outingRandomSource: 'trend', outingTrendSources: ['bilibili'] },
    { fetchImpl, now: 6000, random: () => 0 },
  )
  assert.equal(result.candidates.length, 3)
  assert.equal(result.seedSource, 'trend')
  assert.equal(result.fallback, null)
})

test('a stuck trend source times out and is isolated as an error', async () => {
  clearTrendCache()
  const stuck = (url, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(new Error('aborted')))
  })
  const started = Date.now()
  const { items, errors } = await collectTrendCandidates({
    sources: ['bilibili'], fetchImpl: stuck, now: 7000, timeoutMs: 30,
  })
  assert.deepEqual(items, [])
  assert.equal(errors.length, 1)
  assert.match(errors[0], /aborted/)
  assert.ok(Date.now() - started < 2000)
})

test('corpus load failure uses the built-in fallback pool', async () => {
  const result = await generateSeedCandidates(
    { outingRandomSource: 'corpus' },
    { corpusWords: [], now: 8000, random: () => 0.5 },
  )
  assert.equal(result.candidates.length, 3)
  assert.equal(result.seedSource, 'corpus')
  assert.match(result.fallback, /内置小池/)
})

test('count option is honored for corpus mode', async () => {
  const result = await generateSeedCandidates(
    { outingRandomSource: 'corpus' },
    { count: 5, now: 9000, random: () => 0.5 },
  )
  assert.equal(result.candidates.length, 5)
  assert.equal(new Set(result.candidates).size, 5)
  assert.equal(result.seedSource, 'corpus')
})
