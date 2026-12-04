/**
 * dsh-TA 插件入口薄壳：实现都在 src/host。
 * 保留这个文件是为了让包入口、profile patch 与旧引用路径保持稳定。
 */
export * from './src/host/index.js'
