import { captureMessage, messagesDay, remeSessionId } from './messages.js'

/** Collect completed turns and move sealed batches to ReMe. */
export class Capture {
  constructor({ config, outbox, send, shouldCapture, onSession }) {
    this.config = config
    this.outbox = outbox
    this.send = send
    this.shouldCapture = shouldCapture
    this.onSession = onSession
    this.states = new Map()
    this.draining = false
    this.retryTimer = undefined
    this.closed = false
  }

  start() {
    void this.drain()
  }

  dispose() {
    this.closed = true
    if (this.retryTimer !== undefined) {
      clearTimeout(this.retryTimer)
      this.retryTimer = undefined
    }
  }

  handle(session, event) {
    if (this.closed || !this.shouldCapture(session)) return
    if (event.type === 'session/disposed') {
      this.states.delete(session.id)
      try { this.outbox.flush(session.id) } catch { /* leave for retry */ }
      void this.drain()
      return
    }
    if (event.type === 'turn/start') {
      this.states.set(session.id, {
        turn: event.data?.turn,
        messages: [],
        untrusted: false,
        skipCapture: false,
      })
      return
    }
    const state = this.states.get(session.id)
    if (!state) return
    if (event.type === 'tool/call') {
      const name = event.data?.name
      if (this.config.untrustedTools?.includes(name)) state.untrusted = true
      if (this.config.captureExcludedTools?.includes(name)) state.skipCapture = true
      return
    }
    const message = captureMessage(event, session.id)
    if (message) state.messages.push(message)
    if (event.type !== 'turn/end') return
    const reason = event.data?.reason?.kind
    const hasUser = state.messages.some(message => message.role === 'user')
    const hasAssistant = state.messages.some(message => message.role === 'assistant')
    this.states.delete(session.id)
    if (state.skipCapture) return
    if ((reason === 'completed' || reason === 'max-tokens') && hasUser && hasAssistant) {
      try {
        this.onSession?.(session.id, remeSessionId(session.id))
        const trust = state.untrusted ? 'untrusted' : 'trusted'
        const messages = state.messages.map(message => ({ ...message, metadata: { trust } }))
        this.outbox.append(
          this.config.remeEndpoint,
          remeSessionId(session.id),
          messagesDay(messages, this.config.timezone),
          messages,
          this.config.captureInterval,
        )
      } catch {
        /* keep the existing partial; a later turn or restart retries */
      }
    }
    void this.drain()
  }

  async drain() {
    if (this.closed || this.draining) return
    this.draining = true
    try {
      while (true) {
        let next
        try {
          next = this.outbox.next()
        } catch {
          return
        }
        if (!next) return
        try {
          await this.send(next.batch)
          this.outbox.acknowledge(next.name)
        } catch {
          this.scheduleRetry()
          return
        }
      }
    } finally {
      this.draining = false
    }
  }

  scheduleRetry() {
    if (this.retryTimer !== undefined) return
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined
      void this.drain()
    }, 5000)
  }
}
