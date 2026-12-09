import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureHome } from '../src/host/settings/home.js'

const script = join(process.cwd(), 'scripts/debug-task.mjs')

function world() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ta-debug-'))
  const home = join(root, 'home')
  ensureHome(home)
  writeFileSync(join(home, 'notes/note.md'), '调试便笺：海边植物。\n')
  return { root, home, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

function tree(root) {
  const result = {}
  const walk = (dir, prefix) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path, rel)
      else {
        const stat = statSync(path)
        result[rel] = `${stat.mtimeMs}:${stat.size}`
      }
    }
  }
  walk(root, '')
  return result
}

function run(args, env = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: { ...process.env, DSH_DEBUG_API_KEY: '', ...env },
  })
}

test('debug --preview 导出生产拼装，不修改快照', () => {
  const app = world()
  try {
    const out = join(app.root, 'debug-out')
    const before = tree(app.home)
    const result = run(['--task', 'diary', '--snapshot', app.home, '--preview', '--out', out])
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(tree(app.home), before)
    const request = readFileSync(join(out, 'request.md'), 'utf8')
    assert.match(request, /调试便笺：海边植物/)
    assert.match(request, /只读导出/)
    const usage = JSON.parse(readFileSync(join(out, 'usage.json'), 'utf8'))
    assert.equal(usage.calls.length, 0)
    assert.equal(usage.totalCostCny, 0)
    assert.ok(existsSync(join(out, 'tools.json')))
    assert.ok(existsSync(join(out, 'errors.log')))
    assert.ok(existsSync(join(out, 'meta.json')))
  } finally {
    app.cleanup()
  }
})

test('debug --run 没有调试凭据时不调用模型；外出不准 run', () => {
  const app = world()
  try {
    const runOut = join(app.root, 'run-out')
    const result = run(['--task', 'diary', '--snapshot', app.home, '--run', '--out', runOut])
    assert.equal(result.status, 1)
    assert.match(result.stderr, /DSH_DEBUG_API_KEY/)

    const outingOut = join(app.root, 'outing-out')
    const outing = run([
      '--task', 'outing', '--step', 'given', '--snapshot', app.home, '--run', '--out', outingOut,
    ])
    assert.equal(outing.status, 1)
    assert.match(outing.stderr, /只支持 review \/ diary/)
    assert.equal(existsSync(join(outingOut, 'response.md')), false)
  } finally {
    app.cleanup()
  }
})

test('debug --out 不能写进只读快照', () => {
  const app = world()
  try {
    const inside = join(app.home, 'debug')
    const result = run(['--task', 'diary', '--snapshot', app.home, '--preview', '--out', inside])
    assert.equal(result.status, 1)
    assert.match(result.stderr, /不能位于 snapshot 内/)
    assert.equal(existsSync(inside), false)
  } finally {
    app.cleanup()
  }
})

test('debug --run 用调试端点完成回顾判断与写作，输出不写正式状态', async () => {
  const { createServer } = await import('node:http')
  const { spawn } = await import('node:child_process')
  const app = world()
  writeFileSync(join(app.home, 'notes/note.md'), '回顾素材：海边植物。\n')
  let calls = 0
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', chunk => { body += chunk })
    request.on('end', () => {
      calls += 1
      const writing = [
        '# 最近记着的事',
        '> 截至 2026-12-07。',
        '',
        '## 还热着',
        '- 海边植物',
        '',
        '## 还没放下',
        '- 无',
        '',
        '## 当前在意',
        '- 无',
        '',
        '## 最近改变我的',
        '- 无',
        '',
        '## 还带着的上下文',
        '- 无',
      ].join('\n')
      const content = calls === 1
        ? '{"decision":"UPDATE","reason":"有新素材","changes":["海边植物"],"decay":[]}'
        : writing
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({
        choices: [{ message: { content } }],
        usage: { prompt_tokens: 100, completion_tokens: 30 },
      }))
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const out = join(app.root, 'run-out')
  try {
    const before = tree(app.home)
    const result = await new Promise(resolve => {
      const child = spawn(process.execPath, [
        script, '--task', 'review', '--step', 'recent', '--snapshot', app.home, '--run', '--out', out,
      ], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          DSH_DEBUG_API_KEY: 'test-key',
          DSH_DEBUG_BASE_URL: `http://127.0.0.1:${port}`,
          DSH_DEBUG_MODEL: 'debug-model',
        },
      })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', chunk => { stdout += chunk })
      child.stderr.on('data', chunk => { stderr += chunk })
      child.on('close', status => resolve({ status, stdout, stderr }))
    })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(calls, 2)
    assert.deepEqual(tree(app.home), before)
    const response = readFileSync(join(out, 'response.md'), 'utf8')
    assert.match(response, /最近记着的事/)
    assert.match(response, /海边植物/)
    const usage = JSON.parse(readFileSync(join(out, 'usage.json'), 'utf8'))
    assert.equal(usage.calls.length, 2)
    assert.equal(usage.calls[0].stage, 'recent:judgment')
    assert.equal(usage.calls[1].stage, 'recent:writing')
    assert.ok(usage.totalCostCny >= 0)
    assert.equal(existsSync(join(app.home, 'RECENT-MEMORY.md')), false)
  } finally {
    await new Promise(resolve => server.close(resolve))
    app.cleanup()
  }
})
