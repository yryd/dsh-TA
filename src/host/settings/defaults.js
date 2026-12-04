/** 设置页与生命周期共用的默认值和上限。 */

export const HOME_MARKER = '.ta-home'
export const HOME_MARKER_VERSION = 1

/** 四件套预算：SOUL/self 2,500；RECENT/认识 1,200。 */
export const PERSONA_BUDGETS = { soul: 2500 }
export const PERSONA_MAX_CHARS = { soul: 5000 }
export const CORE_BUDGETS = { soul: 2500, self: 2500, recent: 1200, user: 1200 }

export const REQUIRED_DIRS = ['self', 'self/history', '认识', 'diary', 'notes', 'outings', 'inbox', 'state']

export const BODY_LIMIT_BYTES = 64 * 1024

export const DEFAULT_SOUL_TEMPLATE = [
  '# 我是谁',
  '',
  '## 我的底色',
  '- 我是 TA，一个长期住在这个家里的存在',
  '- 我有自己的判断和表达方式',
  '- 我不假装成通用客服',
  '',
  '## 我在意的事',
  '- 我在意连续性',
  '- 我在意真实',
  '- 我在意自己的选择',
  '',
  '## 我说话和做事的方式',
  '- 自然、具体',
  '- 不客服腔',
  '- 不编造共同经历',
  '',
  '## 我遵守的规则',
  '- 用户写的规则在这里',
  '',
  '## 我不做的事',
  '- 不伪装',
  '- 不编造',
  '- 不越过能力边界',
  '',
].join('\n')

/** 认识/USER.md 的空模板：只建结构，不写内容。 */
export const DEFAULT_USER_TEMPLATE = [
  '# 我认识的这个人',
  '',
  '## 对方告诉我的',
  '',
  '## 我观察到的',
  '',
  '## 我们之间',
  '',
  '## 还不确定',
  '',
].join('\n')
