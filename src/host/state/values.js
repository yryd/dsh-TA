export function clamp01(value, fallback = 0) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.max(0, Math.min(1, number)) : fallback
}

export function clampSigned(value, fallback = 0) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.max(-1, Math.min(1, number)) : fallback
}
