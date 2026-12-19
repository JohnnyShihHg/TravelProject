<script setup lang="ts">
import type { TripBatch } from '~/types/trip'
import { todayInTaiwan } from '#shared/utils/date.js'

const props = defineProps<{
  tripId: number
  batches: TripBatch[]
  /** 所有梯次都已出發：改顯示最後一團當參考，按鈕改成詢問下次出團 */
  ended?: boolean
}>()

// 伺服器算一次、瀏覽器沿用，避免剛好跨過午夜時兩邊結果不同
const today = useState('today-in-taiwan', () => todayInTaiwan())

// 招募中只列還沒出發的梯次；已結束則只留最後一團
const sortedBatches = computed(() => {
  const sorted = [...props.batches].sort((a, b) => a.departureDate.localeCompare(b.departureDate))
  return props.ended ? sorted.slice(-1) : sorted.filter(b => b.departureDate >= today.value)
})
const showAllBatches = ref(false)
const visibleBatches = computed(() => (showAllBatches.value ? sortedBatches.value : sortedBatches.value.slice(0, 1)))

const showBookingBar = ref(false)
// USelect 的 v-model 不吃 null，用 undefined 表示「還沒選」
const barBatchId = ref<number | undefined>(undefined)
watchEffect(() => {
  if (barBatchId.value === undefined && sortedBatches.value.length) {
    barBatchId.value = sortedBatches.value[0]?.id
  }
})
const barBatch = computed(() => sortedBatches.value.find(b => b.id === barBatchId.value) ?? sortedBatches.value[0])
const barBatchOptions = computed(() => sortedBatches.value.map(b => ({
  label: `${b.departureDate} ～ ${b.returnDate}`,
  value: b.id
})))

// 客戶一律台幣付款，主價格由 priceFrom（數字）套固定模板；priceInfo 降格為選填備註
// （早鳥價、兩人成行這類非制式說明），不再承載價格本身
function formatPrice(n: number | null) {
  return n ? `NT$ ${n.toLocaleString('zh-TW')} 起` : ''
}

const bookingTrigger = ref<HTMLElement | null>(null)
let observer: IntersectionObserver | null = null
onMounted(() => {
  if (!bookingTrigger.value) return
  observer = new IntersectionObserver(([entry]) => {
    if (!entry) return
    showBookingBar.value = !entry.isIntersecting && entry.boundingClientRect.top < 0
  }, { threshold: 0 })
  observer.observe(bookingTrigger.value)
})
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <div>
    <Transition
      enter-active-class="transition duration-200 ease-out"
      enter-from-class="translate-y-2 opacity-0 md:-translate-y-2"
      enter-to-class="translate-y-0 opacity-100"
      leave-active-class="transition duration-150 ease-in"
      leave-from-class="translate-y-0 opacity-100"
      leave-to-class="translate-y-2 opacity-0 md:-translate-y-2"
    >
      <div
        v-if="showBookingBar && barBatch"
        class="fixed inset-x-0 bottom-0 z-40 border-t border-gray-100 bg-white shadow-lg print:hidden md:top-16 md:bottom-auto md:border-t-0 md:border-b"
      >
        <div class="mx-auto flex max-w-7xl items-center justify-between gap-2 px-4 py-3 sm:px-6 lg:px-8">
          <p v-if="ended" class="min-w-0 text-sm text-gray-500">
            本團已結束
          </p>
          <p v-else-if="barBatch.priceFrom" class="shrink-0 text-base font-bold text-primary">
            {{ formatPrice(barBatch.priceFrom) }}
          </p>

          <div class="flex min-w-0 flex-1 items-center justify-end gap-2 sm:gap-3">
            <USelect
              v-if="!ended"
              v-model="barBatchId"
              :items="barBatchOptions"
              icon="i-lucide-calendar"
              class="min-w-0 flex-1 sm:w-56 sm:flex-none"
            />

            <UButton :to="`/contact?trip=${tripId}`" color="primary" size="lg" class="shrink-0">
              {{ ended ? '詢問下次出團' : '諮詢行程' }}
            </UButton>
          </div>
        </div>
      </div>
    </Transition>

    <section class="relative">
      <div ref="bookingTrigger" class="pointer-events-none absolute inset-x-0" style="top: 80%" />

      <div class="mb-1 flex items-center justify-center gap-2 text-gray-900">
        <UIcon name="i-lucide-ticket" class="size-5 text-primary sm:size-6" />
        <span class="text-xl font-semibold sm:text-2xl">出團梯次</span>
      </div>
      <p v-if="ended" class="mb-4 text-center text-sm text-gray-600">
        本團已結束，歡迎詢問下次出團
      </p>
      <p v-else-if="sortedBatches.length" class="mb-4 text-center text-sm text-gray-400">
        預設顯示最近出發梯次
      </p>

      <div v-if="sortedBatches.length" class="space-y-3">
        <div v-for="batch in visibleBatches" :key="batch.id" class="flex flex-col gap-3 rounded-xl border border-gray-100 p-4 shadow-sm print:shadow-none sm:flex-row sm:items-start sm:justify-between">
          <p class="text-base font-semibold" :class="ended ? 'text-gray-500' : 'text-gray-900'">
            <span v-if="ended" class="mr-1 text-sm font-normal">上次出團</span>
            {{ batch.departureDate }} ～ {{ batch.returnDate }}
          </p>
          <div class="sm:text-right">
            <dl class="space-y-1 text-sm text-gray-500">
              <div v-if="batch.flightInfo" class="flex justify-between gap-2 sm:justify-end">
                <dt>班機</dt><dd>{{ batch.flightInfo }}</dd>
              </div>
              <div v-if="batch.meetingPoint" class="flex justify-between gap-2 sm:justify-end">
                <dt>集合地點</dt><dd>{{ batch.meetingPoint }}</dd>
              </div>
              <div v-if="batch.groupSize" class="flex justify-between gap-2 sm:justify-end">
                <dt>成團人數</dt><dd>{{ batch.groupSize }} 人</dd>
              </div>
            </dl>
            <p v-if="batch.priceFrom" class="mt-2 text-base" :class="ended ? 'text-gray-500' : 'font-bold text-primary'">
              <span v-if="ended" class="mr-1 text-sm">上次參考價</span>{{ formatPrice(batch.priceFrom) }}
            </p>
            <!-- 備註多半是報名截止、早鳥價，團結束後就不適用了 -->
            <p v-if="batch.priceInfo && !ended" class="mt-0.5 text-xs text-gray-500">
              {{ batch.priceInfo }}
            </p>
          </div>
        </div>

        <UButton
          v-if="sortedBatches.length > 1"
          block
          color="neutral"
          variant="ghost"
          class="print:hidden"
          :trailing-icon="showAllBatches ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'"
          @click="showAllBatches = !showAllBatches"
        >
          {{ showAllBatches ? '收合' : '其他梯次' }}
        </UButton>
      </div>
      <p v-else class="text-center text-sm text-gray-500">
        目前尚無公開的出團日期
      </p>

      <UButton :to="`/contact?trip=${tripId}`" block color="primary" size="lg" class="mt-4 print:hidden">
        {{ ended ? '詢問下次出團' : '我要諮詢這個行程' }}
      </UButton>
    </section>
  </div>
</template>
