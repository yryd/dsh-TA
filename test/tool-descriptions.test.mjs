import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeConfig } from '../src/host/config.js'
import { ensureHome } from '../src/host/settings/home.js'
import { describeTaTools } from '../src/host/tools/index.js'

function world() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ta-tool-desc-'))
  const home = join(root, 'home')
  ensureHome(home)
  return { root, config: normalizeConfig({ taHome: home, timezone: 'Asia/Shanghai' }), cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test('工具描述承载检索/权限/记录机制，而不是只列名字', () => {
  const app = world()
  try {
    const tools = Object.fromEntries(describeTaTools(app.config).map(tool => [tool.name, tool]))
    assert.match(tools.ta_search.description, /not injected automatically/)
    assert.match(tools.ta_search.description, /do not search every turn/)
    assert.match(tools.ta_search.description, /inventing a memory/)
    assert.match(tools.ta_capabilities.description, /including inherited read-only tools/)
    assert.match(tools.ta_outing_finish.description, /seen/)
    assert.match(tools.ta_outing_finish.description, /judgment/)
    assert.match(tools.ta_outing_finish.description, /untrusted/)
    assert.match(tools.ta_say.description, /one short proactive message/)
  } finally {
    app.cleanup()
  }
})
