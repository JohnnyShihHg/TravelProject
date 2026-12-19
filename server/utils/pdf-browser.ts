/** 最多等多久。Cloudflare 大約每 20 秒放行一個新瀏覽器，前面有人在排時要能等到下一輪 */
const MAX_WAIT_MS = 50_000

interface BrowserLauncher<B, T> {
  launch(binding: B): Promise<T>
  limits(binding: B): Promise<{ timeUntilNextAllowedBrowserAcquisition: number }>
}

/**
 * Browser Rendering 限制開新瀏覽器的頻率，短時間內連續下載（同一個人接著下載完整版與精簡版，
 * 或兩位訪客同時下載）第二個會拿到 429。這不是真的失敗，等到放行時間再開就好。
 */
export async function launchWhenAllowed<B, T>(
  puppeteer: BrowserLauncher<B, T>,
  binding: B,
  { now = Date.now, sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)) } = {}
): Promise<T> {
  const deadline = now() + MAX_WAIT_MS
  for (;;) {
    try {
      return await puppeteer.launch(binding)
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      // 當日用量用完也是 429，等再久都不會放行
      const retryable = message.includes('code: 429') && !/time limit/i.test(message)
      if (!retryable) throw e
      const allowedIn = await puppeteer.limits(binding).then(l => l.timeUntilNextAllowedBrowserAcquisition, () => 0)
      // 多人同時在等時錯開一點，避免又一起撞上限制
      const wait = Math.max(allowedIn, 1500) + Math.round(Math.random() * 1000)
      if (now() + wait > deadline) throw e
      await sleep(wait)
    }
  }
}
