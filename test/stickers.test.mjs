import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { activePack, listPacks } from '../src/host/stickers/load.js'
import { selectSticker, stickerEmotions } from '../src/host/stickers/select.js'
import { stickerTool } from '../src/host/stickers/tool.js'
import { apply } from '../src/host/index.js'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-stickers-'))
  const pack = join(dir, 'stickers/packs/demo@1.0.0')
  mkdirSync(join(pack, 'images'), { recursive: true })
  writeFileSync(join(pack, 'images/happy.png'), PNG)
  writeFileSync(join(pack, 'pack.json'), JSON.stringify({
    schemaVersion: 1,
    id: 'demo',
    name: 'Demo',
    version: '1.0.0',
    defaultVariant: 'default',
    variants: { default: 'images/happy.png' },
    stickers: [{ id: 'happy', emotion: ['开心'], file: 'images/happy.png', text: '开心' }],
  }))
  return { dir, config: { taHome: dir, timezone: 'Asia/Shanghai' } }
}

test('loads an installed pack and selects by emotion', () => {
  const { config } = fixture()
  assert.equal(listPacks(config).length, 1)
  assert.equal(activePack(config)?.id, 'demo')
  assert.deepEqual(stickerEmotions(config), ['开心'])
  const selected = selectSticker(config, '开心')
  assert.equal(selected.text, '开心')
  assert.match(selected.file, /images\/happy\.png$/)
})

test('ta_sticker 描述承接表情机械规则，情绪偏好留给 SOUL', () => {
  const { config } = fixture()
  const tool = stickerTool({}, config)
  assert.match(tool.description, /at most one/i)
  assert.match(tool.description, /only when it naturally adds tone/i)
  assert.match(tool.description, /final reply/)
  assert.match(tool.description, /never end the turn with only a sticker/i)
  assert.match(tool.description, /Available emotions: 开心/)
})

test('sticker tool returns a host image URL and enforces cooldown', async () => {
  const { config } = fixture()
  const tool = stickerTool({}, config)
  assert.ok(tool)
  assert.deepEqual(tool.output.schema.required, ['ok', 'emotion', 'text', 'image', 'imagePath', 'pack', 'version'])
  assert.equal('required' in tool.output.schema.properties.ok, false)
  const result = await tool.execute({ emotion: '开心' }, { agent: { session: { id: 'web-session' } } })
  assert.equal(result.ok, true)
  assert.match(result.image, /^\/api\/dsh-ta\/stickers\/demo\/1\.0\.0\/default\//)
  assert.match(result.markdown, /^!\[表情\]\(<\/.*outbox\/stickers\/.*\.png>\)$/)
  await assert.rejects(() => tool.execute({ emotion: '开心' }, { agent: { session: { id: 'web-session' } } }), /缓一缓/)
})

test('rejects a pack whose variant escapes the pack directory', () => {
  const { dir } = fixture()
  const pack = join(dir, 'stickers/packs/bad@1.0.0')
  mkdirSync(join(pack, 'images'), { recursive: true })
  writeFileSync(join(dir, 'outside.png'), PNG)
  writeFileSync(join(pack, 'pack.json'), JSON.stringify({
    schemaVersion: 1,
    id: 'bad',
    version: '1.0.0',
    variants: { default: '../outside.png' },
    stickers: [{ id: 'happy', emotion: ['开心'], file: 'images/happy.png' }],
  }))
  assert.equal(listPacks({ taHome: dir }).some(pack => pack.id === 'bad'), false)
})

test('sticker tool presents the image for an IM session', async () => {
  const { config } = fixture()
  const appended = []
  const session = {
    id: 'dsh-im-session-test',
    append: (...args) => appended.push(args),
  }
  let onResult
  const ctx = {
    agents: { turnBoundaryOf: () => ({ openTurnStartSeq: 10, lastTurn: 4 }) },
    on: (name, listener) => { if (name === 'tools/result') onResult = listener },
  }
  const tool = stickerTool(ctx, config)
  const exec = { agent: { session }, callId: 'call-sticker' }
  const result = await tool.execute({ emotion: '开心' }, exec)
  assert.equal(appended.length, 0)
  assert.equal(result.image.startsWith('/api/dsh-ta/stickers/'), true)
  assert.equal(result.markdown, undefined)
  const rendered = tool.output.render({}, result)[0].text
  assert.doesNotMatch(rendered, /imagePath|\/home\/|\/api\/dsh-ta\/stickers/)
  onResult(exec, { isError: false })
  assert.equal(appended.length, 1)
  assert.equal(appended[0][0], 'deliverables/presented')
  assert.equal(appended[0][1].turn, 4)
  assert.equal(appended[0][1].callId, 'call-sticker')
  assert.match(appended[0][1].files[0].path, /outbox\/stickers/)
})

test('apply registers ta_sticker when a pack is installed', () => {
  const { dir } = fixture()
  const registered = []
  const agent = {
    id: 'sticker-agent',
    session: { id: 'web-sticker', header: { cwd: dir } },
    ctx: { tools: { register: tool => { registered.push(tool.name); return () => {} }, restrict: () => () => {} } },
  }
  const ctx = {
    systemPrompt: { section: () => () => {} },
    agentPresets: { presetForSession: () => 'ta' },
    agents: { list: () => [agent], get: () => agent },
    get: () => undefined,
    on: () => () => {},
  }
  apply(ctx, { taHome: dir, presets: ['ta'], captureEnabled: false })
  assert.ok(registered.includes('ta_sticker'))
})

test('表达类提示词不再单独注入 system prompt', () => {
  const { dir } = fixture()
  const sections = []
  const ctx = {
    systemPrompt: { section: options => { sections.push(options.name); return () => {} } },
    agentPresets: { presetForSession: () => 'ta' },
    agents: { list: () => [], get: () => undefined },
    get: () => undefined,
    on: () => () => {},
  }
  apply(ctx, { taHome: dir, presets: ['ta'], captureEnabled: false })
  assert.ok(sections.includes('ta-persona'))
  assert.ok(sections.includes('ta-memory'))
  assert.equal(sections.includes('ta-im'), false)
  assert.equal(sections.includes('ta-sticker-guidance'), false)
})

test('sticker cooldown is isolated per session', async () => {
  const { config } = fixture()
  const tool = stickerTool({}, config)
  await tool.execute({ emotion: '开心' }, { agent: { session: { id: 'web-a' } } })
  await tool.execute({ emotion: '开心' }, { agent: { session: { id: 'web-b' } } })
  await assert.rejects(() => tool.execute({ emotion: '开心' }, { agent: { session: { id: 'web-a' } } }), /缓一缓/)
  const state = JSON.parse(readFileSync(join(config.taHome, 'state/stickers.json'), 'utf8'))
  assert.ok(state.sessions['web-a'])
  assert.ok(state.sessions['web-b'])
  assert.equal(state.lastAt, undefined)
})

test('sticker frequency config controls gap and daily cap', async () => {
  const first = fixture()
  const open = stickerTool({}, { ...first.config, stickerMinGapMinutes: 0, stickerMaxPerDay: 2 })
  await open.execute({ emotion: '开心' }, { agent: { session: { id: 'web-a' } } })
  await open.execute({ emotion: '开心' }, { agent: { session: { id: 'web-a' } } })

  const second = fixture()
  const capped = stickerTool({}, { ...second.config, stickerMinGapMinutes: 0, stickerMaxPerDay: 1 })
  await capped.execute({ emotion: '开心' }, { agent: { session: { id: 'web-b' } } })
  await assert.rejects(() => capped.execute({ emotion: '开心' }, { agent: { session: { id: 'web-b' } } }), /够多/)
})
