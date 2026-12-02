import { createHash } from 'node:crypto'

export function remeSessionId(sessionId) {
  const digest = createHash('sha256').update(String(sessionId)).digest('hex').slice(0, 24)
  return `dsh-${digest}`
}

export function messageText(message) {
  if (typeof message?.content === 'string') return message.content.trim()
  if (!Array.isArray(message?.content)) return ''
  return message.content
    .filter(part => part && part.type === 'text' && typeof part.text === 'string')
    .map(part => part.text.trim())
    .filter(Boolean)
    .join('\n\n')
    .trim()
}

function record(value) {
  return typeof value === 'object' && value !== null
}

function eventTime(event) {
  if (!Number.isFinite(event?.time) || event.time < 0) return undefined
  return new Date(event.time).toISOString()
}

export function captureMessage(event, sessionId) {
  let message
  let role
  if (event?.type === 'user/message') {
    message = event.data
    role = 'user'
  } else if (event?.type === 'assistant/message') {
    message = event.data?.message
    role = 'assistant'
  } else {
    return undefined
  }
  if (!record(message)) return undefined
  const source = record(message.source) ? message.source : undefined
  if (source?.kind === 'plugin') return undefined
  if (role === 'user' && source?.kind !== 'user') return undefined
  const text = messageText(message)
  if (!text) return undefined
  const suffix = Number.isSafeInteger(event.seq)
    ? String(event.seq)
    : createHash('sha256').update(`${message.id ?? ''}\n${text}`).digest('hex').slice(0, 12)
  return {
    id: `dsh-${createHash('sha256').update(String(sessionId)).digest('hex').slice(0, 12)}-${suffix}`,
    name: role,
    role,
    content: [{ type: 'text', text }],
    ...eventTime(event) !== undefined ? { created_at: eventTime(event) } : {},
  }
}

export function messagesDay(messages, timeZone = 'Asia/Shanghai') {
  const latest = messages
    .map(message => message.created_at)
    .filter(value => typeof value === 'string' && value.length > 0)
    .map(value => new Date(value).getTime())
    .filter(value => Number.isFinite(value))
    .at(-1)
  const date = latest === undefined ? new Date() : new Date(latest)
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date)
  } catch {
    return date.toISOString().slice(0, 10)
  }
}
