<script setup lang="ts">
import type { ImportDetail } from '~/types/trip'
import type { ExtractedImage } from '~/utils/pdf-extract'

const props = defineProps<{
  current: ImportDetail
  extracted: (ExtractedImage & { selected: boolean })[]
  busy: boolean
}>()

const emit = defineEmits<{
  uploadSelected: []
  toggleSelect: [index: number]
}>()

const selectedCount = computed(() => props.extracted.filter(i => i.selected).length)

const aiPrompt = computed(() =>
  `請用旅遊網站的 MCP，把匯入代碼 ${props.current.code} 建成行程草稿（PDF 的文字與圖片已經上傳，用 get_import 取得）。`
)

const copied = ref(false)
async function copyPrompt() {
  await navigator.clipboard.writeText(aiPrompt.value)
  copied.value = true
  setTimeout(() => (copied.value = false), 1500)
}
</script>

<template>
  <section class="mt-6 rounded-2xl border border-gray-100 bg-white p-5 shadow-sm">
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
        <UButton color="primary" icon="i-lucide-upload" :loading="busy" :disabled="!selectedCount" @click="emit('uploadSelected')">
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
            <input :checked="img.selected" type="checkbox" @change="emit('toggleSelect', i)">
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
</template>
