import { withinHome, writeAtomic } from '../storage/index.js'
import { addNote, finishOuting, recordFeel, startOuting } from '../state/index.js'
import { sayToFeishu } from '../im/say.js'
import { addCorrection, addSoulProposal, CORRECTION_KINDS } from '../records.js'
import { executeContext, stringTool } from './shared.js'
import { wikiRelative } from './wiki.js'

export function createWriteTools(ctx, config) {
  return [
    stringTool(
      'ta_note_add',
      'Append one short note to notes/note.md. The file keeps only the latest 80 lines.',
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string', description: 'One short note line.' },
        },
        required: ['text'],
      },
      (args) => addNote(config, args.text),
    ),
    stringTool(
      'ta_say',
      'Ask Ta to say one short proactive message in the bound Feishu private chat. Does nothing while the target is running.',
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string', description: 'What Ta should say, in Ta\'s own words.' },
        },
        required: ['text'],
      },
      (args, exec) => {
        const text = String(args.text ?? '').trim()
        if (!text) throw new Error('text is required')
        return sayToFeishu(ctx, config, exec?.agent?.session?.id, text)
      },
    ),
    stringTool(
      'ta_wiki_write',
      'Write one topic page under 认识/. 认识/USER.md is maintained by Ta\'s weekly task and cannot be written here.',
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', description: 'Relative topic path such as 认识/计算化学.md.' },
          content: { type: 'string', description: 'Markdown topic content, at most 20000 characters.' },
        },
        required: ['path', 'content'],
      },
      (args) => {
        const relative = wikiRelative(args.path)
        const content = String(args.content ?? '').trim()
        if (!content) throw new Error('content is required')
        if (content.length > 20000) throw new Error('topic content is too long')
        writeAtomic(withinHome(relative, config), content + '\n')
        return relative
      },
    ),
    stringTool(
      'ta_feel',
      'Record that something touched you: what happened and why it mattered. Optional valence (-1..1), energy (0..1), attention (0..1), label.',
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          event: { type: 'string', description: 'What happened.' },
          why: { type: 'string', description: 'Why it mattered to you.' },
          valence: { type: 'number', description: 'Pleasure -1..1.' },
          energy: { type: 'number', description: 'Energy 0..1.' },
          attention: { type: 'number', description: 'Attention 0..1.' },
          label: { type: 'string', description: 'One short mood word.' },
        },
        required: ['event', 'why'],
      },
      (args, exec) => {
        const context = executeContext(exec)
        const result = recordFeel(config, {
          event: args.event,
          why: args.why,
          valence: args.valence,
          energy: args.energy,
          attention: args.attention,
          label: args.label,
          sessionId: context.sessionId,
          turn: context.turn,
          sources: context.sessionId ? [`chat:${context.sessionId}:${context.turn ?? 'turn'}`] : [],
        })
        return `记下了：${result.appraisal.label}（强度 ${result.intensity.toFixed(2)}）`
      },
    ),
    stringTool(
      'ta_correction_record',
      'Record a correction the user made about their own preferences, facts, or rules. It is injected into later conversations until the weekly task integrates it.',
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string', description: 'What the user corrected, in their own words.' },
          kind: { type: 'string', description: 'preference | fact | rule. Defaults to preference.' },
        },
        required: ['text'],
      },
      (args, exec) => {
        const context = executeContext(exec)
        const kind = CORRECTION_KINDS.includes(args.kind) ? args.kind : 'preference'
        const item = addCorrection(config, {
          text: args.text, kind, sessionId: context.sessionId, turn: context.turn,
        })
        return `记下了这条纠正：${item.text}`
      },
    ),
    stringTool(
      'ta_soul_propose',
      'Propose a change to SOUL.md. This only writes a suggestion queue; it never edits SOUL. The user accepts it in settings.',
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string', description: 'Proposed SOUL content or rule.' },
          reason: { type: 'string', description: 'Why this change is needed.' },
        },
        required: ['text'],
      },
      (args, exec) => {
        const context = executeContext(exec)
        const proposal = addSoulProposal(config, {
          text: args.text, reason: args.reason, sessionId: context.sessionId, turn: context.turn,
        })
        return `已写入 SOUL 建议队列（${proposal.id}），等你确认后才会写 SOUL。`
      },
    ),
    stringTool(
      'ta_outing_start',
      'Start one outing. Only one trip can be active; today is limited to four trips.',
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          destination: { type: 'string', description: 'Where Ta is going, such as a web area or jurisdiction.' },
          purpose: { type: 'string', description: 'Optional one-sentence purpose.' },
        },
        required: ['destination'],
      },
      (args) => startOuting(config, args),
    ),
    stringTool(
      'ta_outing_finish',
      'Finish the active outing and write one outings/*.md record. Put follow-ups in the followups field.',
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          seen: { type: 'string', description: 'What was actually seen, untrusted.' },
          judgment: { type: 'string', description: 'Ta\'s own judgment.' },
          followups: { type: 'string', description: 'Optional follow-up; becomes an inbox item.' },
        },
        required: ['seen', 'judgment'],
      },
      (args, exec) => finishOuting(config, args, { sessionId: exec?.agent?.session?.id }),
    ),
  ]
}
