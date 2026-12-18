<script setup lang="ts">
import type { CalendarBatch, HeroImage } from '~/types/trip'

const props = defineProps<{
  images: HeroImage[]
  batches: CalendarBatch[]
  placeholderWords: string[]
  activeFilters: string[]
  tag: string
  tagLabel: string
}>()

const q = defineModel<string>('q', { required: true })
const selectedDate = defineModel<string | null>('selectedDate', { required: true })

const emit = defineEmits<{
  submit: [payload: { keyword: string, isTagDerived: boolean }]
  clearFilters: []
}>()

// 從 tag 切過來時，把中文名稱帶進搜尋框，製造「透過搜尋 bar 查到的」錯覺；
// 底層仍然是靠 tag= 精確篩選（見父層 query），這裡純粹是顯示
const isTagDerived = ref(false)
watchEffect(() => {
  if (props.tag && props.tagLabel) {
    isTagDerived.value = true
    q.value = props.tagLabel
  }
})

function onSearchInput() {
  isTagDerived.value = false
}

function clearFilters() {
  isTagDerived.value = false
  emit('clearFilters')
}

function onSelectDate(date: string | null) {
  selectedDate.value = date
}

// 輪播式 placeholder：搜尋框空著時，示範詞會自己輪播（參考 Klook），
// 使用者看到喜歡的詞直接按搜尋就以那個詞查詢
const placeholderIndex = ref(0)
const currentPlaceholder = computed(() => props.placeholderWords[placeholderIndex.value % props.placeholderWords.length] ?? '')
let placeholderTimer: ReturnType<typeof setInterval> | undefined
if (import.meta.client) {
  placeholderTimer = setInterval(() => {
    placeholderIndex.value = (placeholderIndex.value + 1) % props.placeholderWords.length
  }, 2500)
}
onBeforeUnmount(() => { if (placeholderTimer) clearInterval(placeholderTimer) })

function submitSearch() {
  // 搜尋框是空的就用目前輪播顯示的詞去查，讓 placeholder 真的「查得到」
  const keyword = q.value.trim() || currentPlaceholder.value
  q.value = keyword
  emit('submit', { keyword, isTagDerived: isTagDerived.value })
}
</script>

<template>
  <!-- hero 高度跟首頁 hero 一致 -->
  <!-- pt-16 補償疊在上方的固定導覽列，justify-center 讓內容在加高後的框裡置中 -->
  <section class="relative flex min-h-[560px] flex-col justify-center overflow-hidden pt-16 sm:min-h-[680px]">
    <HeroCarousel :images="images" alt="探索無穹旅行社的所有行程" dots-class="bottom-3" />
    <!-- 後台還沒放圖時的底色。上面那層漸層是半透明的，沒有底圖會整片發白 -->
    <div v-if="!images.length" class="absolute inset-0 bg-gradient-to-br from-teal-800 via-sky-800 to-blue-900" />
    <div class="absolute inset-0 bg-gradient-to-br from-teal-900/40 via-sky-900/30 to-blue-950/40" />

    <div class="relative z-10 mx-auto w-full max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
      <div class="grid grid-cols-1 gap-6 lg:grid-cols-[320px_1fr] lg:items-start">
        <TripCalendar :batches="batches" @select-date="onSelectDate" />

        <div class="flex flex-col justify-center gap-4 lg:min-h-full">
          <form class="flex w-full flex-row items-center gap-2 rounded-full bg-white p-2 shadow-lg" @submit.prevent="submitSearch">
            <UIcon name="i-lucide-search" class="ml-3 size-5 shrink-0 text-gray-400" />
            <div class="relative min-w-0 flex-1">
              <!--
                aria-label 不能省：下面那層輪播式提示詞是疊上去的 <span>，
                取代靜態 placeholder 的同時也把 placeholder 帶來的弱輔助一起拿掉了，
                沒有它螢幕閱讀器唸到這個欄位時是完全無聲的。
              -->
              <input
                v-model="q"
                type="text"
                aria-label="搜尋行程"
                class="w-full min-w-0 border-none bg-transparent text-sm text-gray-900 outline-none"
                @input="onSearchInput"
              >
              <!-- 空白時疊一層輪播式提示詞，取代靜態 placeholder；q 有值時讓開 -->
              <Transition
                enter-active-class="transition duration-300 ease-out"
                enter-from-class="opacity-0"
                enter-to-class="opacity-100"
                leave-active-class="transition duration-200 ease-in"
                leave-from-class="opacity-100"
                leave-to-class="opacity-0"
                mode="out-in"
              >
                <span
                  v-if="!q"
                  :key="currentPlaceholder"
                  class="pointer-events-none absolute inset-y-0 left-0 flex items-center whitespace-nowrap text-sm text-gray-400"
                >
                  搜尋「{{ currentPlaceholder }}」
                </span>
              </Transition>
            </div>
            <UButton type="submit" color="primary" variant="solid" size="lg" class="shrink-0 whitespace-nowrap rounded-full px-6">
              搜尋
            </UButton>
          </form>

          <div v-if="activeFilters.length" class="flex flex-wrap items-center gap-2">
            <span
              v-for="label in activeFilters"
              :key="label"
              class="rounded-full bg-white/90 px-3 py-1 text-xs font-medium text-gray-900"
            >
              {{ label }}
            </span>
            <UButton size="xs" color="neutral" variant="link" class="text-white" @click="clearFilters">
              清除篩選
            </UButton>
          </div>

          <p v-if="selectedDate" class="text-sm font-medium text-white">
            已篩選出團日期：{{ selectedDate }}
            <UButton size="xs" color="neutral" variant="link" class="text-white" @click="selectedDate = null">
              清除
            </UButton>
          </p>
        </div>
      </div>
    </div>
  </section>
</template>
