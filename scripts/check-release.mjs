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

const required = [
  'README.md', 'LICENSE', 'CHANGELOG.md', 'cordis.patch.yml', 'index.js', 'src/client/client.js', 'icon.svg',
  'docs/presets.example.yml', 'docs/RELEASE.md', 'docs/ATTRIBUTION.md',
  'src/host/index.js', 'src/host/config.js', 'src/host/constants.js', 'src/host/storage/index.js', 'src/host/identity.js',
  'src/host/gates.js', 'src/host/jurisdiction.js', 'src/host/tools/index.js', 'src/host/state/index.js',
  'src/host/runtime.js', 'src/host/runtime-manager.js', 'src/host/reme.js',
  'src/host/records.js', 'src/host/im/bindings.js', 'src/host/im/say.js',
  'src/host/state/index.js', 'src/host/state/mood.js', 'src/host/state/appraisals.js', 'src/host/state/feel.js', 'src/host/state/notes.js',
  'src/host/tools/index.js', 'src/host/tools/read.js', 'src/host/tools/write.js', 'src/host/tools/outing.js', 'src/host/tools/shared.js', 'src/host/tools/wiki.js',
  'src/host/outing/index.js', 'src/host/outing/state.js', 'src/host/outing/plan.js', 'src/host/outing/history.js',
  'src/host/outing/record.js', 'src/host/outing/cleanup.js', 'src/host/outing/budget.js', 'src/host/outing/runner.js',
  'src/host/outing/usage.js', 'src/host/outing/prompts.js',
  'src/host/outing/seeds/index.js', 'src/host/outing/seeds/corpus.js', 'src/host/outing/seeds/trend.js',
  'src/host/outing/seeds/custom.js', 'src/host/outing/seeds/seeds.json',
  'src/host/outing/providers/index.js', 'src/host/outing/providers/web.js',
  'src/host/settings/defaults.js', 'src/host/settings/errors.js', 'src/host/settings/home.js',
  'src/host/settings/persona.js', 'src/host/settings/status.js', 'src/host/settings/im.js',
  'src/host/settings/routes.js', 'src/host/settings/http.js', 'src/host/settings/lifecycle.js',
  'src/host/maintenance/state.js', 'src/host/maintenance/lock.js', 'src/host/maintenance/runs.js',
  'src/host/maintenance/consumption.js', 'src/host/maintenance/cursors.js', 'src/host/maintenance/collect.js',
  'src/host/maintenance/llm.js', 'src/host/maintenance/engine.js', 'src/host/maintenance/stages.js',
  'src/host/maintenance/prompts.js', 'src/host/maintenance/review-prompts.js',
  'src/host/maintenance/completions.js', 'src/host/maintenance/schedule.js',
  'src/host/maintenance/session-cleanup.js', 'src/host/maintenance/session-watcher.js',
  'src/host/tasks/registry.js', 'src/host/tasks/profiles.js', 'src/host/tasks/view.js', 'src/host/tasks/preview.js', 'src/host/tasks/rules.js',
  'src/host/tasks/composition.js', 'src/host/tasks/context.js', 'src/host/tasks/review-compose.js',
  'src/host/scenes.js',
]
for (const file of required) {
  if (!existsSync(join(root, file))) fail(`缺少发布文件: ${file}`)
}

function walkText(dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkText(path))
    else if (/\.(js|mjs|md|yml|yaml|json)$/.test(entry.name)) out.push(path)
  }
  return out
}

const publicFiles = [
  'README.md', 'CHANGELOG.md', 'cordis.patch.yml', 'docs/presets.example.yml', 'docs/ATTRIBUTION.md', 'src/client/client.js',
  ...walkText(join(root, 'src')).map(file => file.slice(root.length + 1)),
]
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
