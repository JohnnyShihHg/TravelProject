/**
 * 修改紀錄與復原的 MCP 工具（純 JS，無外部相依）。
 */

/** 資料庫存的是 UTC，換成台灣時間給人看 */
const taiwanTime = utc => new Date(Date.parse(`${utc.replace(' ', 'T')}Z`) + 8 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' ')

const present = op => ({
  operationId: op.operationId,
  time: taiwanTime(op.createdAt),
  by: op.source === 'mcp' ? 'AI' : '後台',
  ...(op.action ? { action: op.action } : {}),
  changes: op.summary,
  ...(op.undoneAt ? { undone: true } : {}),
  ...(op.undoable ? {} : { undoable: false })
})

export function registerHistoryTools(server, { z, api, send, json, fail }) {
  server.registerTool('list_changes', {
    title: '查看修改紀錄',
    description: '列出最近的修改（時間、AI 或後台改的、改了什麼），新的在前。使用者問「剛才改了什麼」「誰改了價格」，或要復原比較早的修改時使用。',
    annotations: { readOnlyHint: true },
    inputSchema: {
      limit: z.number().int().min(1).max(100).optional().describe('預設 10'),
      before: z.number().int().positive().optional().describe('帶上一次回傳的 nextBefore，往更早翻')
    }
  }, async ({ limit = 10, before }) => {
    const r = await api(`/api/admin/changes?limit=${limit}${before ? `&before=${before}` : ''}`)
    if (!r.ok) return fail(r.body?.statusMessage || `讀取失敗（${r.status}）`)
    return json({ operations: r.body.operations.map(present), nextBefore: r.body.nextBefore })
  })

  server.registerTool('undo_change', {
    title: '復原修改',
    description: '把一次修改變回原樣（例如「復原剛才那個」），包含誤刪的行程。不帶 operationId 時復原 AI 最近一次的修改。第一次呼叫只回傳會復原什麼；使用者同意後，帶上回傳的 operationId 與 confirmed: true 才會執行。之後又被改過的內容不會被蓋掉，會說明卡在哪裡。復原本身也能再復原。',
    inputSchema: {
      operationId: z.string().optional().describe('list_changes 裡的 operationId；省略代表 AI 最近一次的修改'),
      confirmed: z.boolean().optional().describe('先不要帶，會回傳預覽；使用者同意後再帶 true')
    }
  }, async ({ operationId, confirmed }) => {
    if (confirmed && !operationId) return fail('執行復原時要帶 operationId（用預覽回傳的那一個），避免復原到別的修改')

    let target = operationId
    if (!target) {
      const r = await api('/api/admin/changes?limit=100')
      if (!r.ok) return fail(r.body?.statusMessage || `讀取失敗（${r.status}）`)
      const latest = r.body.operations.find(o => o.source === 'mcp' && !o.undoneAt && !o.undoOf)
      if (!latest) return fail('最近沒有可以復原的 AI 修改。要復原後台的修改，請先用 list_changes 找出是哪一筆')
      if (!latest.undoable) return fail(`AI 最近一次的修改不能復原（圖片檔案已經刪除）：${latest.summary.join('；')}。要復原更早的修改，請用 list_changes 找出是哪一筆`)
      target = latest.operationId
    }

    const r = await send('POST', '/api/admin/changes/undo', { operationId: target, dryRun: !confirmed })
    if (!r.ok) return fail(r.body?.statusMessage || `復原失敗（${r.status}）`)
    if (confirmed) return json({ executed: true, undone: r.body.summary })
    if (r.body.conflicts.length) {
      return json({ executed: false, operationId: target, changes: r.body.summary, cannotUndo: r.body.conflicts, next: '現在不能復原。請把原因告訴使用者；如果是後來又改過，可以先復原比較新的那次，或直接改成想要的內容' })
    }
    return json({ executed: false, operationId: target, willUndo: r.body.summary, next: '尚未執行。請把會復原的內容告訴使用者，同意後帶這個 operationId 與 confirmed: true 再呼叫一次' })
  })
}
