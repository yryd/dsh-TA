export async function sendAutoMemory(config, batch) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), config.autoMemoryTimeoutMs)
  try {
    // 批次属于入队时的 ReMe 地址：改地址后，旧批次仍应回到旧服务。
    const endpoint = String(batch?.endpoint || config.remeEndpoint || '').replace(/\/+$/, '')
    const response = await fetch(`${endpoint}/auto_memory`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        messages: batch.turns.flat(),
        session_id: batch.sessionId,
        date: batch.date,
        request_id: batch.id,
      }),
      signal: controller.signal,
    })
    if (!response.ok) throw new Error(`ReMe auto_memory failed: HTTP ${response.status}`)
    const data = await response.json()
    if (data?.success !== true) throw new Error(`ReMe auto_memory failed: ${data?.error || 'unknown error'}`)
  } finally {
    clearTimeout(timer)
  }
}

