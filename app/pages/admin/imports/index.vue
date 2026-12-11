<script setup lang="ts">
import type { ExtractedImage } from '~/utils/pdf-extract'

definePageMeta({ layout: 'admin' })
useHead({ title: '匯入 PDF' })

interface ImportListItem {
  id: number
  code: string
  sourceName: string
  createdBy: string
  createdAt: string
  tripId: number | null
  tripTitle: string | null
  tripStatus: 'draft' | 'published' | null
  imageCount: number
}

interface ImportDetail {
  existing?: boolean
  code: string
  sourceName: string
  tripId: number | null
  images: { mediaId: number, url: string, page: number | null }[]
  content: { pageCount: number } | null
  trip: { id: number, slug: string, title: string, status: string } | null
}

const { data: imports, refresh: refreshList } = await useFetch<ImportListItem[]>('/api/admin/imports')

const fileInput = ref<HTMLInputElement>()
const busy = ref(false)
const progress = ref('')
const errorMessage = ref('')

const current = ref<ImportDetail | null>(null)
const extracted = ref<(ExtractedImage & { selected: boolean })[]>([])
// 依順序拆出的文字與圖片，圖片先以 ref 表示，上傳後才換成 mediaId
const layout = ref<Awaited<ReturnType<typeof extractPdf>> | null>(null)

function reset() {
  for (const img of extracted.value) URL.revokeObjectURL(img.previewUrl)
  extracted.value = []
  layout.value = null
  current.value = null
  errorMessage.value = ''
  progress.value = ''
}

async function onPdfSelected(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0]
  if (fileInput.value) fileInput.value.value = ''
  if (!file) return

  reset()
  busy.value = true
  try {
    progress.value = '讀取 PDF…'
    const data = await file.arrayBuffer()
    const sourceHash = await sha256Hex(new Uint8Array(data))

    // 先建立（或找回）匯入作業：同一份 PDF 不重複拆圖、不重複上傳
    current.value = await $fetch<ImportDetail>('/api/admin/imports', {
      method: 'POST',
      body: { sourceName: file.name, sourceHash }
    })
    if (current.value.existing && current.value.content) {
      progress.value = '這份 PDF 之前已經匯入過，沿用原本的內容與圖片'
      return
    }

    layout.value = await extractPdf(data, (p, total) => {
      progress.value = `拆解中：第 ${p} / ${total} 頁`
    })
    extracted.value = layout.value.images.map(img => ({ ...img, selected: true }))
    progress.value = extracted.value.length
      ? `拆出 ${layout.value.pageCount} 頁文字與 ${extracted.value.length} 張圖片。取消勾選不需要的圖（例如名片、純文字圖）再上傳`
      : `拆出 ${layout.value.pageCount} 頁文字，沒有可用的圖片（小於 300px 的 logo、icon 已自動略過）`
  } catch (err) {
    errorMessage.value = (err as { data?: { statusMessage?: string } })?.data?.statusMessage
      ?? `處理 PDF 失敗：${(err as Error).message}`
  } finally {
    busy.value = false
  }
}

const selectedCount = computed(() => extracted.value.filter(i => i.selected).length)

async function uploadSelected() {
  if (!current.value || !layout.value) return
  const code = current.value.code
  const list = extracted.value.filter(i => i.selected)
  busy.value = true
  errorMessage.value = ''
  const failed: number[] = []
  const mediaIdByRef = new Map<number, number>()
  try {
    for (const [index, img] of list.entries()) {
      progress.value = `上傳中 ${index + 1} / ${list.length}`
      try {
        const form = new FormData()
        form.append('file', img.blob, `${code}-p${img.page}-${index + 1}.webp`)
        const media = await $fetch<{ id: number }>('/api/admin/media', { method: 'POST', body: form })
        await $fetch(`/api/admin/imports/${code}/media`, { method: 'POST', body: { mediaId: media.id, page: img.page } })
        mediaIdByRef.set(img.ref, media.id)
      } catch {
        // 單張失敗不中斷整批
        failed.push(img.page)
      }
    }

    // 沒勾選或上傳失敗的圖從內容裡拿掉，AI 只會看到真的存在的圖
    const content = {
      pageCount: layout.value.pageCount,
      removedLines: layout.value.removedLines,
      pages: layout.value.pages.map(p => ({
        page: p.page,
        items: p.items.flatMap((it): ({ type: 'text', text: string } | { type: 'image', mediaId: number })[] => it.type === 'text'
          ? [{ type: 'text', text: it.text }]
          : mediaIdByRef.has(it.ref) ? [{ type: 'image' as const, mediaId: mediaIdByRef.get(it.ref)! }] : [])
      }))
    }
    await $fetch(`/api/admin/imports/${code}/content`, { method: 'PUT', body: { content } })
    current.value = await $fetch<ImportDetail>(`/api/admin/imports/${code}`)
    for (const img of extracted.value) URL.revokeObjectURL(img.previewUrl)
    extracted.value = []
    progress.value = failed.length
      ? `完成，但有 ${failed.length} 張失敗（第 ${failed.join('、')} 頁）`
      : '完成，把下面的指令交給 AI'
    await refreshList()
  } finally {
    busy.value = false
  }
}

async function openImport(code: string) {
  reset()
  current.value = await $fetch<ImportDetail>(`/api/admin/imports/${code}`)
}

const aiPrompt = computed(() => current.value
  ? `請用旅遊網站的 MCP，把匯入代碼 ${current.value.code} 建成行程草稿（PDF 的文字與圖片已經上傳，用 get_import 取得）。`
  : '')

const copied = ref(false)
async function copyPrompt() {
  await navigator.clipboard.writeText(aiPrompt.value)
  copied.value = true
  setTimeout(() => (copied.value = false), 1500)
}

onBeforeUnmount(reset)
</script>

<template>
  <div class="mx-auto max-w-[1400px] px-4 py-8 sm:px-8">
    <div class="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <h1 class="text-2xl font-bold text-gray-900">
          匯入 PDF
        </h1>
        <p class="mt-1 text-sm text-gray-500">
          上傳行程 PDF，系統會在瀏覽器裡拆出照片放進圖片庫。接著把匯入代碼交給 AI，它會照 PDF 的圖文順序建好行程草稿，你檢查後再發布。
        </p>
      </div>
      <div>
        <UButton color="primary" icon="i-lucide-file-up" :loading="busy" @click="fileInput?.click()">
          選擇 PDF
        </UButton>
        <input ref="fileInput" type="file" accept="application/pdf,.pdf" class="hidden" @change="onPdfSelected">
      </div>
    </div>

    <p v-if="progress" class="mt-3 text-sm text-gray-500">
      {{ progress }}
    </p>
    <p v-if="errorMessage" class="mt-3 text-sm text-red-600">
      {{ errorMessage }}
    </p>

    <section v-if="current" class="mt-6 rounded-2xl border border-gray-100 bg-white p-5 shadow-sm">
      <div class="flex flex-wrap items-center gap-3">
        <span class="font-mono text-lg font-bold text-gray-900">{{ current.code }}</span>
        <span class="text-sm text-gray-500">{{ current.sourceName }}</span>
        <UBadge v-if="current.trip" color="success" variant="subtle">
          已建立行程
        </UBadge>
      </div>

      <div v-if="current.trip" class="mt-3 text-sm">
        <NuxtLink :to="`/admin/trips/${current.trip.id}`" class="font-medium text-primary-600 hover:underline">
          #{{ current.trip.id }} {{ current.trip.title }}
        </NuxtLink>
        <span class="ml-2 text-gray-500">（{{ current.trip.status === 'published' ? '已發布' : '草稿' }}）</span>
      </div>

      <template v-if="extracted.length">
        <div class="mt-4 flex items-center gap-3">
          <UButton color="primary" icon="i-lucide-upload" :loading="busy" :disabled="!selectedCount" @click="uploadSelected">
            上傳選取的 {{ selectedCount }} 張
          </UButton>
        </div>
        <div class="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <label
            v-for="(img, i) in extracted"
            :key="i"
            class="cursor-pointer overflow-hidden rounded-xl border-2 bg-white transition-colors"
            :class="img.selected ? 'border-primary-500' : 'border-gray-100 opacity-50'"
          >
            <img :src="img.previewUrl" alt="" class="aspect-square w-full object-cover">
            <div class="flex items-center gap-2 px-3 py-2 text-xs text-gray-600">
              <input v-model="img.selected" type="checkbox">
              第 {{ img.page }} 頁・{{ img.width }}×{{ img.height }}
            </div>
          </label>
        </div>
      </template>

      <template v-else-if="current.content">
        <div class="mt-4 grid grid-cols-3 gap-3 sm:grid-cols-5 lg:grid-cols-8">
          <div v-for="img in current.images" :key="img.mediaId" class="overflow-hidden rounded-lg border border-gray-100">
            <AppImage :src="img.url" :width="400" alt="" class="aspect-square w-full object-cover" />
            <p class="px-2 py-1 text-[11px] text-gray-500">
              #{{ img.mediaId }}・第 {{ img.page ?? '?' }} 頁
            </p>
          </div>
        </div>

        <div v-if="!current.trip" class="mt-5 rounded-xl bg-gray-50 p-4">
          <p class="text-sm font-medium text-gray-700">
            交給 AI 的指令（不用再附 PDF）
          </p>
          <p class="mt-2 select-all text-sm text-gray-900">
            {{ aiPrompt }}
          </p>
          <UButton class="mt-3" size="xs" color="neutral" variant="soft" :icon="copied ? 'i-lucide-check' : 'i-lucide-copy'" @click="copyPrompt">
            {{ copied ? '已複製' : '複製' }}
          </UButton>
        </div>
      </template>
    </section>

    <h2 class="mt-10 text-sm font-semibold text-gray-700">
      最近的匯入
    </h2>
    <div class="mt-3 overflow-hidden rounded-2xl border border-gray-100 bg-white">
      <table class="w-full text-sm">
        <tbody>
          <tr v-for="item in imports" :key="item.id" class="border-b border-gray-50 last:border-0">
            <td class="px-4 py-3 font-mono">
              <button type="button" class="text-primary-600 hover:underline" @click="openImport(item.code)">
                {{ item.code }}
              </button>
            </td>
            <td class="px-4 py-3 text-gray-700">
              {{ item.sourceName }}
            </td>
            <td class="px-4 py-3 text-gray-500">
              {{ item.imageCount }} 張
            </td>
            <td class="px-4 py-3">
              <NuxtLink v-if="item.tripId" :to="`/admin/trips/${item.tripId}`" class="text-primary-600 hover:underline">
                {{ item.tripTitle }}
              </NuxtLink>
              <span v-else class="text-gray-400">尚未建立行程</span>
            </td>
            <td class="px-4 py-3 text-xs text-gray-400">
              {{ item.createdBy }}・{{ item.createdAt }}
            </td>
          </tr>
          <tr v-if="!imports?.length">
            <td class="px-4 py-8 text-center text-gray-400">
              還沒有匯入紀錄
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
