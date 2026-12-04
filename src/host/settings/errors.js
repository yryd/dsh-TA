/** 设置页共用的可映射错误。路由只把 message 返回给前端。 */
export class SettingsError extends Error {
  constructor(status, code, message) {
    super(message)
    this.name = 'SettingsError'
    this.status = status
    this.code = code
  }
}

export function badRequest(code, message) {
  return new SettingsError(400, code, message)
}

export function conflict(code, message) {
  return new SettingsError(409, code, message)
}

export function unsupportedMedia() {
  return new SettingsError(415, 'UNSUPPORTED_MEDIA_TYPE', '请求体必须是 application/json')
}

export function tooLarge() {
  return new SettingsError(413, 'PAYLOAD_TOO_LARGE', '请求体超过 64 KiB')
}

export function internal() {
  return new SettingsError(500, 'INTERNAL', '操作失败，请查看 Host 日志')
}
