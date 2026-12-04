#!/usr/bin/env node
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const errors = []
const fail = message => errors.push(message)

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
if (pkg.private === true) fail('package.json 不能声明 private: true')
if (!pkg.name) fail('缺少 package.name')
if (!pkg.version) fail('缺少 package.version')
if (!pkg.license) fail('缺少 package.license')
if (!pkg.engines?.dsh) fail('缺少 engines.dsh')
if (!pkg.dsh?.bundle?.patch) fail('缺少 dsh.bundle.patch')
if (pkg.dsh?.client?.platform !== 'web') fail('当前只支持 web client')
if (!pkg.dsh?.client?.inject?.includes('@deepseek-ai/dsh-client-ui-settings')) {
  fail('client inject 缺少 settings 包')
}

const required = ['README.md', 'LICENSE', 'CHANGELOG.md', 'cordis.patch.yml', 'index.js', 'client.js', 'icon.svg', 'docs/presets.example.yml', 'docs/RELEASE.md', 'config.js', 'storage.js', 'identity.js', 'gates.js', 'jurisdiction.js', 'tools.js', 'life.js', 'runtime.js', 'runtime-manager.js', 'reme.js', 'prompts.js', 'im/bindings.js', 'im/say.js', 'settings/defaults.js', 'settings/errors.js', 'settings/home.js', 'settings/persona.js', 'settings/status.js', 'settings/im.js', 'settings/routes.js', 'settings/lifecycle.js', 'settings/schedule.js', 'settings/migration.js', 'records.js', 'maintenance/state.js', 'maintenance/lock.js', 'maintenance/runs.js', 'maintenance/consumption.js', 'maintenance/cursors.js', 'maintenance/collect.js', 'maintenance/llm.js', 'maintenance/engine.js', 'maintenance/prompts.js']
for (const file of required) {
  if (!existsSync(join(root, file))) fail(`缺少发布文件: ${file}`)
}

const publicFiles = ['README.md', 'CHANGELOG.md', 'cordis.patch.yml', 'index.js', 'client.js', 'docs/presets.example.yml', 'settings/defaults.js', 'settings/errors.js', 'settings/home.js', 'settings/persona.js', 'settings/status.js', 'settings/im.js', 'settings/routes.js', 'settings/lifecycle.js', 'settings/schedule.js', 'settings/migration.js', 'runtime-manager.js', 'records.js', 'maintenance/engine.js', 'maintenance/prompts.js']
for (const file of publicFiles) {
  const text = readFileSync(join(root, file), 'utf8')
  for (const needle of ['/home/lihuax', '/Users/', 'lihuax']) {
    if (text.includes(needle)) fail(`${file} 含本机绝对信息: ${needle}`)
  }
}

const files = pkg.files ?? []
for (const forbidden of ['test', 'scripts', 'node_modules', '.git']) {
  if (files.some(item => item === forbidden || item.startsWith(`${forbidden}/`))) {
    fail(`files 不应包含 ${forbidden}`)
  }
}

for (const file of required) {
  const listed = files.some(item => item === file || (item.endsWith('/') ? file.startsWith(item) : file.startsWith(`${item}/`)))
  if (!listed) fail(`package.files 未列出发布文件: ${file}`)
}

if (errors.length > 0) {
  console.error('发布检查失败：')
  for (const error of errors) console.error(`- ${error}`)
  process.exit(1)
}
console.log(`发布检查通过：${pkg.name}@${pkg.version}`)
