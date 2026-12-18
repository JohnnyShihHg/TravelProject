interface ErrorLike {
  data?: {
    statusMessage?: unknown
    message?: unknown
  }
  statusMessage?: unknown
  message?: unknown
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

/**
 * 從 `$fetch` / `Error` / 未知例外中安全萃取出適合顯示給使用者的錯誤訊息。
 */
export function getErrorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === 'object') {
    const e = err as ErrorLike
    return nonEmptyString(e.data?.statusMessage)
      ?? nonEmptyString(e.data?.message)
      ?? nonEmptyString(e.statusMessage)
      ?? nonEmptyString(e.message)
      ?? fallback
  }
  return nonEmptyString(err) ?? fallback
}
