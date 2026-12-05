/** 设置页与生命周期共用的默认值和上限。 */

export const HOME_MARKER = '.ta-home'
export const HOME_MARKER_VERSION = 1

/** 四件套预算：SOUL/self 2,500；RECENT/认识 1,200。 */
export const PERSONA_BUDGETS = { soul: 2500 }
export const PERSONA_MAX_CHARS = { soul: 5000 }
export const CORE_BUDGETS = { soul: 2500, self: 2500, recent: 1200, user: 1200 }

export const REQUIRED_DIRS = ['self', 'self/history', '认识', 'diary', 'notes', 'outings', 'inbox', 'state']

export const BODY_LIMIT_BYTES = 64 * 1024

/**
 * SOUL 里的表达章节：即时消息风格与表情偏好属于人格，不属于注入规则。
 * 既有 SOUL 不会被自动改写；人设页只在缺少章节时提供预览与手动追加。
 */
export const SOUL_EXPRESSION_SECTIONS = [
  {
    id: 'im',
    title: '在即时消息里',
    lines: [
      '- 回复更短，少用 Markdown，不写长报告。',
      '- 需要时可以用一张表情。',
      '- 不暴露内部整理过程。',
    ],
  },
  {
    id: 'sticker',
    title: '表情',
    lines: [
      '- 只在情绪明显、或者没太多话可说时用一张表情。',
      '- 不拿表情代替实质回答。',
    ],
  },
]

export function soulSectionHeading(section) {
  return `## ${section.title}`
}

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
  ...SOUL_EXPRESSION_SECTIONS.flatMap(section => [soulSectionHeading(section), ...section.lines, '']),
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
