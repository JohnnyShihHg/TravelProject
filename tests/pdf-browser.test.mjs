import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { importServerModule } from './helpers/server-loader.mjs'

const { launchWhenAllowed } = await importServerModule('server/utils/pdf-browser.ts')

/** 假的瀏覽器服務：前 failures 次丟出 message，時間由 sleep 推進，不用真的等 */
function setup(failures, message) {
  let clock = 0
  const state = { launches: 0, slept: 0 }
  const puppeteer = {
    launch: async () => {
      state.launches++
      if (state.launches <= failures) throw new Error(message)
      return 'browser'
    },
    limits: async () => ({ timeUntilNextAllowedBrowserAcquisition: 12_000 })
  }
  const opts = { now: () => clock, sleep: async (ms) => { clock += ms; state.slept += ms } }
  return { state, run: () => launchWhenAllowed(puppeteer, {}, opts) }
}

const RATE_LIMITED = 'Unable to create new browser: code: 429: message: Rate limit exceeded'

describe('launchWhenAllowed', () => {
  it('waits until Cloudflare allows another browser, then succeeds', async () => {
    const { state, run } = setup(1, RATE_LIMITED)
    assert.equal(await run(), 'browser')
    assert.equal(state.launches, 2)
    assert.ok(state.slept >= 12_000)
  })

  it('gives up before the time limit instead of waiting forever', async () => {
    const { state, run } = setup(Infinity, RATE_LIMITED)
    await assert.rejects(run(), /429/)
    assert.ok(state.slept <= 50_000)
  })

  it('does not wait when the daily quota is used up or on other errors', async () => {
    for (const message of [
      'Unable to create new browser: code: 429: message: Browser time limit exceeded for today',
      'Unable to create new browser: code: 500: message: boom'
    ]) {
      const { state, run } = setup(Infinity, message)
      await assert.rejects(run())
      assert.equal(state.launches, 1)
      assert.equal(state.slept, 0)
    }
  })
})
