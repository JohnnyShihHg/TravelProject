<script setup lang="ts">
import type { ChangeOperation } from '~/types/trip'
import { getErrorMessage } from '~/utils/error'
import { taiwanNowParts } from '#shared/utils/date.js'

definePageMeta({ layout: 'admin' })
useHead({ title: '修改紀錄' })

interface HistoryPage { operations: ChangeOperation[], nextBefore: number | null }

const { data: firstPage, refresh } = await useFetch<HistoryPage>('/api/admin/changes')
const older = ref<ChangeOperation[]>([])
const olderNext = ref<number | null | undefined>(undefined)
const operations = computed(() => [...(firstPage.value?.operations ?? []), ...older.value])
// undefined 代表還沒往前翻過，用第一頁給的位置
const nextBefore = computed(() => olderNext.value === undefined ? firstPage.value?.nextBefore ?? null : olderNext.value)

const loadingMore = ref(false)
const loadError = ref('')
async function loadMore() {
  loadingMore.value = true
  loadError.value = ''
  try {
    const page = await $fetch<HistoryPage>('/api/admin/changes', { query: { before: nextBefore.value } })
    older.value.push(...page.operations)
    olderNext.value = page.nextBefore
  } catch (err) {
    loadError.value = getErrorMessage(err, '讀取失敗')
  } finally {
    loadingMore.value = false
  }
}

/** 資料庫存的是 UTC，一律換成台灣時間顯示 */
function formatTime(utc: string) {
  const ms = Date.parse(`${utc.replace(' ', 'T')}Z`)
  return `${taiwanNowParts(ms).iso} ${new Date(ms + 8 * 3600 * 1000).toISOString().slice(11, 16)}`
}

/** 「復原」這筆紀錄本身再復原一次，其實就是重做 */
const undoLabel = (op: ChangeOperation | null) => op?.summary[0]?.startsWith('復原：') ? '重做' : '復原'

const target = ref<ChangeOperation | null>(null)
const open = ref(false)
const conflicts = ref<string[]>([])
const checking = ref<string | null>(null)
const undoing = ref(false)
const undoError = ref('')

// 先檢查再開對話框，使用者一眼就看得到能不能復原、卡在哪裡
async function askUndo(op: ChangeOperation) {
  checking.value = op.operationId
  undoError.value = ''
  conflicts.value = []
  target.value = op
  try {
    const r = await $fetch<{ conflicts: string[] }>('/api/admin/changes/undo', { method: 'POST', body: { operationId: op.operationId, dryRun: true } })
    conflicts.value = r.conflicts
  } catch (err) {
    undoError.value = getErrorMessage(err, '檢查失敗')
  } finally {
    checking.value = null
    open.value = true
  }
}

async function confirmUndo() {
  if (!target.value || conflicts.value.length) return
  undoing.value = true
  undoError.value = ''
  try {
    await $fetch('/api/admin/changes/undo', { method: 'POST', body: { operationId: target.value.operationId } })
    open.value = false
    older.value = []
    olderNext.value = undefined
    await refresh()
  } catch (err) {
    undoError.value = getErrorMessage(err, '復原失敗')
  } finally {
    undoing.value = false
  }
}
</script>

<template>
  <div class="mx-auto max-w-4xl px-4 py-8 sm:px-8">
    <h1 class="text-2xl font-bold text-gray-900">
      修改紀錄
    </h1>
    <p class="mt-1 text-sm text-gray-500">
      後台與 AI 的每次修改都會記在這裡，改錯了可以復原。保留最近 1000 筆。
    </p>

    <div class="mt-6 rounded-2xl border border-gray-100 bg-white p-4 shadow-sm sm:p-5">
      <ul class="divide-y divide-gray-100">
        <li v-for="op in operations" :key="op.operationId" class="flex items-start justify-between gap-4 py-4 first:pt-0 last:pb-0">
          <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-2 text-xs text-gray-400">
              <span class="tabular-nums">{{ formatTime(op.createdAt) }}</span>
              <UBadge :color="op.source === 'mcp' ? 'info' : 'neutral'" variant="subtle" size="sm">
                {{ op.source === 'mcp' ? 'AI' : '後台' }}
              </UBadge>
              <span v-if="op.action">{{ op.action }}</span>
              <UBadge v-if="op.undoneAt" color="warning" variant="subtle" size="sm">
                已復原
              </UBadge>
            </div>
            <ul class="mt-1.5 space-y-1 text-sm break-words" :class="op.undoneAt ? 'text-gray-400 line-through' : 'text-gray-800'">
              <li v-for="(line, i) in op.summary" :key="i">
                {{ line }}
              </li>
            </ul>
          </div>
          <span v-if="!op.undoable" class="shrink-0 pt-1 text-xs text-gray-400">不能復原</span>
          <UButton
            v-else-if="!op.undoneAt"
            size="xs"
            color="neutral"
            variant="soft"
            :icon="undoLabel(op) === '重做' ? 'i-lucide-redo-2' : 'i-lucide-undo-2'"
            class="shrink-0"
            :loading="checking === op.operationId"
            @click="askUndo(op)"
          >
            {{ undoLabel(op) }}
          </UButton>
        </li>
      </ul>
      <p v-if="!operations.length" class="py-10 text-center text-sm text-gray-400">
        還沒有修改紀錄
      </p>
      <UButton v-if="nextBefore" block color="neutral" variant="ghost" class="mt-4" :loading="loadingMore" @click="loadMore">
        載入更早的紀錄
      </UButton>
      <p v-if="loadError" class="mt-2 text-sm text-red-600">
        {{ loadError }}
      </p>
    </div>

    <AdminConfirmDialog
      v-model:open="open"
      :title="`${undoLabel(target)}這次修改`"
      :description="undoLabel(target) === '重做' ? '請確認要重新套用的內容' : '請確認要變回原樣的內容'"
      :confirm-label="undoLabel(target)"
      confirm-color="primary"
      :loading="undoing"
      :disabled="!!conflicts.length"
      @confirm="confirmUndo"
    >
      <ul class="space-y-1 text-sm text-gray-700">
        <li v-for="(line, i) in target?.summary" :key="i">
          {{ line.replace(/^復原：/, '') }}
        </li>
      </ul>
      <div v-if="conflicts.length" class="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
        <p class="font-medium">
          現在不能{{ undoLabel(target) }}，因為：
        </p>
        <ul class="mt-1 list-disc space-y-1 pl-5">
          <li v-for="c in conflicts" :key="c">
            {{ c }}
          </li>
        </ul>
      </div>
      <p v-else class="mt-3 text-sm text-gray-500">
        {{ undoLabel(target) === '重做' ? '會重新套用這次修改' : '會變回修改前的樣子' }}，已上架的內容會立刻更新。之後還可以再改回來。
      </p>
      <p v-if="undoError" class="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">
        {{ undoError }}
      </p>
    </AdminConfirmDialog>
  </div>
</template>
