/**
 * 出门 search provider 注册。第一版只有 web；以后新 provider 在这里加分支，
 * 工具 schema 和 scene 不需要改。
 */

import { webProvider } from './web.js'

export function resolveProvider(config) {
  const id = typeof config?.outingSearchProvider === 'string' && config.outingSearchProvider
    ? config.outingSearchProvider
    : 'web'
  if (id !== 'web') throw new Error(`未知的出门 search provider：${id}`)
  return webProvider
}

export async function outingSearch(ctx, config, keyword, options = {}) {
  return resolveProvider(config).search(ctx, keyword, options)
}

export async function outingRead(ctx, config, url, options = {}) {
  return resolveProvider(config).read(ctx, url, options)
}
