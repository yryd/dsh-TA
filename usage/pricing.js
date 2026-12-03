/**
 * Price table for DSH agent usage.
 *
 * Prices are CNY per one million tokens and are deliberately a local,
 * versioned table, not an authoritative billing source. A user override at
 * $TA_HOME/state/usage/pricing.json wins over these defaults.
 *
 * Defaults are based on DeepSeek's published Flash/Pro rates at the time of
 * implementation. Treat costCny as an estimate; token counts are exact.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export const DEFAULT_PRICING = {
  currency: 'CNY',
  version: '2026-12-flash-pro-flat',
  models: {
    'deepseek-flash': { input: 1, cacheRead: 0.02, cacheWrite: 1, output: 4 },
    'deepseek-v4-pro': { input: 4.5, cacheRead: 0.15, cacheWrite: 4.5, output: 13.5 },
    'deepseek-chat': { input: 1, cacheRead: 0.02, cacheWrite: 1, output: 4 },
  },
}

export function pricingPath(config) {
  return resolve(config.taHome, 'state/usage/pricing.json')
}

export function loadPricing(config) {
  try {
    const value = JSON.parse(readFileSync(pricingPath(config), 'utf8'))
    if (!value || typeof value !== 'object' || !value.models || typeof value.models !== 'object') {
      return DEFAULT_PRICING
    }
    return { ...DEFAULT_PRICING, ...value, models: { ...DEFAULT_PRICING.models, ...value.models } }
  } catch {
    return DEFAULT_PRICING
  }
}

export function calculateCost(tokens, model, pricing = DEFAULT_PRICING) {
  if (!tokens || typeof tokens !== 'object') return null
  const key = typeof model === 'string' ? model.toLowerCase() : ''
  const prices = pricing.models[key]
    ?? Object.entries(pricing.models).find(([id]) => key.includes(id.toLowerCase()))?.[1]
    ?? null
  if (!prices) return null
  const perMillion = (value, price) => (Number(value) || 0) * (Number(price) || 0) / 1_000_000
  return perMillion(tokens.uncachedInput, prices.input)
    + perMillion(tokens.cacheRead, prices.cacheRead)
    + perMillion(tokens.cacheWrite, prices.cacheWrite)
    + perMillion(tokens.output, prices.output)
}
