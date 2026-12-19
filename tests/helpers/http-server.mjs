import { spawn } from 'node:child_process'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SERVER_ENTRY = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '.output', 'server', 'index.mjs')

function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(err => (err ? reject(err) : resolvePort(port)))
    })
  })
}

async function waitForReady(baseUrl, child, getLogs) {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Server exited early with code ${child.exitCode}\n${getLogs()}`)
    }
    try {
      const res = await fetch(`${baseUrl}/api/trips`)
      if (res.ok) return
    } catch {
      // keep polling until server binds
    }
    await new Promise(r => setTimeout(r, 200))
  }
  throw new Error(`Timed out waiting for ${baseUrl}\n${getLogs()}`)
}

/** 在暫存資料夾啟動建置好的網站（自帶種子資料），用完呼叫 stop() 會一起清掉 */
export async function startSite() {
  assert.ok(existsSync(SERVER_ENTRY), `Built server entry not found at ${SERVER_ENTRY}. Run "npm run build" first.`)
  const dir = mkdtempSync(join(tmpdir(), 'travel-http-test-'))
  const port = await getFreePort()
  const baseUrl = `http://127.0.0.1:${port}`
  let logs = ''
  const child = spawn(process.execPath, [SERVER_ENTRY], {
    cwd: dir,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), NITRO_HOST: '127.0.0.1', NITRO_PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  child.stdout.on('data', (chunk) => { logs += chunk })
  child.stderr.on('data', (chunk) => { logs += chunk })
  const stop = async () => {
    if (child.exitCode === null) {
      const exited = new Promise(done => child.once('exit', done))
      child.kill()
      await exited
    }
    rmSync(dir, { recursive: true, force: true })
  }
  try {
    await waitForReady(baseUrl, child, () => logs)
  } catch (e) {
    await stop()
    throw e
  }
  return { baseUrl, dir, logs: () => logs, stop }
}
