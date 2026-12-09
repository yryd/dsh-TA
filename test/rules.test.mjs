import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeConfig } from '../src/host/config.js'
import { ensureHome } from '../src/host/settings/home.js'
import {
  commonRulesText, getTaskRules, MAINTENANCE_TRIGGER_RULE, pathRuleSections, withDirectRules,
} from '../src/host/tasks/rules.js'

function world() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ta-rules-'))
  const home = join(root, 'home')
  ensureHome(home)
  return { root, home, config: normalizeConfig({ taHome: home, timezone: 'Asia/Shanghai' }), cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test('公共规则按 session/direct 过滤，不把工具规则注入直调', () => {
  const session = commonRulesText('session')
  const direct = commonRulesText('direct')
  assert.match(session, /# 任务规则/)
  assert.match(session, /## 能力与权限/)
  assert.match(session, /## 记忆规则/)
  assert.match(session, /ta_capabilities/)
  assert.doesNotMatch(session, /当前可用的 ta_\* 工具/)
  assert.match(direct, /## 完整性/)
  assert.doesNotMatch(direct, /ta_capabilities|能力与权限|工具/)
  const system = withDirectRules('原始系统提示')
  assert.match(system, /## 完整性/)
  assert.ok(system.endsWith('原始系统提示'))
})

test('任务规则按所选路径生成，回顾目标与外出模式不混排', () => {
  const app = world()
  try {
    const recent = getTaskRules(app.config, 'review', 'recent')
    const self = getTaskRules(app.config, 'review', 'self')
    assert.match(recent.text, /还热着/)
    assert.match(self.text, /一次事件不够/)
    assert.notEqual(recent.path[0].text, self.path[0].text)
    assert.ok(recent.path.every(item => item.editable))

    const given = getTaskRules(app.config, 'outing', 'given')
    const random = getTaskRules(app.config, 'outing', 'random')
    assert.match(given.text, /围绕这个主题/)
    assert.match(random.text, /随机种子候选/)
    assert.notEqual(given.path[0].text, random.path[0].text)

    const heartbeat = getTaskRules(app.config, 'chat', 'heartbeat')
    assert.match(heartbeat.text, /NO_REPLY/)
    assert.doesNotMatch(heartbeat.text, /主动消息规则/)
    assert.ok(heartbeat.path.every(item => item.editable === false))

    const diary = getTaskRules(app.config, 'diary', 'diary')
    assert.match(diary.text, /有当天素材才写/)
    assert.doesNotMatch(diary.text, /ta_capabilities|能力与权限/)
  } finally {
    app.cleanup()
  }
})

test('维护触发规则仍保持唯一动作', () => {
  const app = world()
  try {
    const rules = pathRuleSections(app.config, 'maintenance', 'trigger')
    assert.equal(rules.length, 1)
    assert.equal(rules[0].text, MAINTENANCE_TRIGGER_RULE)
    assert.match(rules[0].text, /只做一件事/)
    assert.match(rules[0].text, /ta_maintenance_run/)
  } finally {
    app.cleanup()
  }
})
