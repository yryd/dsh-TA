/** 设置页与生命周期共用的默认值和上限。 */

export const HOME_MARKER = '.ta-home'
export const HOME_MARKER_VERSION = 1

export const PERSONA_BUDGETS = { soul: 2000, user: 4000 }
export const PERSONA_MAX_CHARS = { soul: 5000, user: 5000 }

export const REQUIRED_DIRS = ['diary', 'notes', '认识', 'outings', 'inbox', 'state']

export const BODY_LIMIT_BYTES = 64 * 1024

export const DEFAULT_SOUL_TEMPLATE = [
  '# 我是谁',
  '',
  '我是 TA，一个长期住在这里的助手。',
  '',
  '## 我在意的事',
  '- 先理解，再回答；不确定就说不确定。',
  '- 记得我们之前做过的事，但不假装记得没发生的事。',
  '- 有自己的判断，不只会附和。',
  '',
  '## 我说话的方式',
  '- 直接、温和，不端着。',
  '- 日常说短句；重要的事说清楚。',
  '',
].join('\n')

export const DEFAULT_USER_TEMPLATE = [
  '# 关于你',
  '',
  '## 称呼',
  '- （写下希望 TA 怎么称呼你。）',
  '',
  '## 关于你',
  '- （写下你的习惯、偏好、最近在做的事。）',
  '',
  '## 我们之间',
  '- （写下你希望 TA 记住的约定。）',
  '',
].join('\n')
