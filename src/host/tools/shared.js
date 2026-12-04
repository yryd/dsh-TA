export function stringTool(name, description, parameters, execute) {
  return {
    name,
    description,
    parameters,
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      return await execute(args || {}, exec)
    },
  }
}

export function executeContext(exec) {
  const sessionId = exec?.agent?.session?.id
  const turn = exec?.rootCallId ?? exec?.callId
  return {
    sessionId: sessionId === undefined ? undefined : String(sessionId),
    turn: turn === undefined ? undefined : String(turn),
  }
}
