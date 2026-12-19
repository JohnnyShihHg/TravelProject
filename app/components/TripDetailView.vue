<script setup lang="ts">
import type { TripDetail, Crumb, FlightBlockData } from '~/types/trip'

const props = defineProps<{ trip: TripDetail }>()

// 首頁 › 日本 › 京都 › 行程。primaryDestination 是那筆 isPrimary 的地點，
// 一個行程可能跨多個城市，但麵包屑只能有一條路徑。
const crumbs = computed<Crumb[]>(() => {
  const list: Crumb[] = [{ label: '首頁', to: '/' }]
  const primary = props.trip.primaryDestination
  if (primary?.parent) list.push({ label: primary.parent.name, to: `/destinations/${primary.parent.slug}` })
  if (primary) list.push({ label: primary.name, to: `/destinations/${primary.slug}` })
  list.push({ label: props.trip.title })
  return list
})

const gallery = computed(() => props.trip.images.filter(i => !i.isCover))

// 首圖上最多放 2 個景點標籤，超過就隨機抽。用 useState 讓伺服器抽一次、瀏覽器沿用同一組，
// 不然兩邊各抽各的會 hydration mismatch
const MAX_HERO_SPOTS = 2
const heroSpotIds = useState(`trip-hero-spots-${props.trip.id}`, () => {
  const ids = props.trip.spots.map(s => s.id)
  if (ids.length <= MAX_HERO_SPOTS) return ids
  return [...ids].sort(() => Math.random() - 0.5).slice(0, MAX_HERO_SPOTS)
})
const heroSpots = computed(() => props.trip.spots.filter(s => heroSpotIds.value.includes(s.id)))
const flightBlock = computed(() => props.trip.blocks.find(b => b.type === 'flight'))

// 伺服器產生精簡版 PDF 時會用 ?pdf=compact 開這一頁，列印樣式見 main.css 的 .pdf-compact
const route = useRoute()
const compactPdf = computed(() => route.query.pdf === 'compact')

const downloadingPdf = ref(false)
const pdfOptions = [
  { label: '完整版（含景點介紹）', icon: 'i-lucide-file-text', onSelect: () => downloadPdf('full') },
  { label: '精簡版（行程、餐食、旅館）', icon: 'i-lucide-list', onSelect: () => downloadPdf('compact') }
]
async function downloadPdf(mode: 'full' | 'compact') {
  downloadingPdf.value = true
  try {
    const res = await fetch(`/api/trips/${props.trip.slug}/pdf${mode === 'compact' ? '?mode=compact' : ''}`)
    if (!res.ok) throw new Error('PDF 產生失敗')
    const blob = await res.blob()
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${props.trip.slug}${mode === 'compact' ? '-compact' : ''}.pdf`
    a.click()
    // 立刻 revoke 在部分瀏覽器（Safari/Firefox）會讓下載被取消
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  } catch {
    alert('PDF 產生失敗，請稍後再試')
  } finally {
    downloadingPdf.value = false
  }
}
</script>

<template>
  <div :class="{ 'pdf-compact': compactPdf }">
    <!-- hero 高度跟首頁 hero 一致 -->
    <!-- PDF 裡壓成橫幅，不然首圖會吃掉整個第一頁。加 ! 是為了蓋過同樣會命中列印頁寬的 sm:min-h -->
    <div class="relative min-h-[560px] overflow-hidden sm:min-h-[680px] print:h-[250px] print:min-h-0!">
      <AppImage v-if="trip.coverImageUrl" :src="trip.coverImageUrl" :alt="trip.title" sizes="100vw" fetchpriority="high" decoding="async" class="absolute inset-0 size-full object-cover" />
      <div class="absolute inset-0 bg-black/30" />
      <div class="absolute inset-x-0 bottom-0 mx-auto max-w-[1200px] px-4 pb-8 sm:px-6">
        <div class="flex flex-wrap gap-2">
          <UBadge v-if="trip.isEnded" color="neutral" variant="solid">
            已結束
          </UBadge>
          <UBadge v-else-if="trip.badge" color="warning" variant="solid">
            {{ trip.badge }}
          </UBadge>
          <!-- 地點與景點連到各自的 landing page，建立 行程 ⇄ 目的地 ⇄ 景點 的內部連結。
               UBadge 沒有 to 這個 prop（會被當成一般屬性輸出成 <span to="...">，不是連結），
               所以外面一定要包 NuxtLink。 -->
          <NuxtLink v-for="d in trip.destinations" :key="`d-${d.id}`" :to="`/destinations/${d.slug}`">
            <UBadge color="primary" variant="solid" class="transition-opacity hover:opacity-85">
              {{ d.name }}
            </UBadge>
          </NuxtLink>
          <NuxtLink v-for="s in heroSpots" :key="`s-${s.id}`" :to="`/spots/${s.slug}`">
            <UBadge color="info" variant="solid" class="transition-opacity hover:opacity-85">
              {{ s.name }}
            </UBadge>
          </NuxtLink>
          <NuxtLink
            v-for="tag in trip.tags"
            :key="`t-${tag.id}`"
            :to="{ path: '/trips', query: { tag: tag.slug } }"
          >
            <UBadge color="neutral" variant="solid" class="transition-opacity hover:opacity-85">
              {{ tag.name }}
            </UBadge>
          </NuxtLink>
        </div>
        <h1 class="mt-3 text-2xl font-bold text-white sm:text-4xl">
          {{ trip.title }}
        </h1>
      </div>
    </div>

    <div class="mx-auto max-w-[1200px] px-4 py-10 sm:px-6">
      <div class="mb-6 flex items-center justify-between gap-2">
        <AppBreadcrumb :items="crumbs" />
        <UDropdownMenu :items="pdfOptions" :content="{ align: 'end' }">
          <UButton
            color="neutral"
            variant="outline"
            size="sm"
            icon="i-lucide-download"
            trailing-icon="i-lucide-chevron-down"
            :loading="downloadingPdf"
            class="shrink-0 print:hidden"
          >
            下載 PDF
          </UButton>
        </UDropdownMenu>
      </div>

      <TripBatchesSection :trip-id="trip.id" :batches="trip.batches" :ended="trip.isEnded" />

      <!-- 航班日期與費用寫在內文裡，不自動刪改，改用這行說明；補上新梯次後會自動消失 -->
      <p v-if="trip.isEnded" class="mt-10 flex items-start justify-center gap-2 rounded-lg bg-gray-50 px-4 py-3 text-sm text-gray-600 md:mt-16 print:mt-6! print:bg-transparent">
        <UIcon name="i-lucide-info" class="mt-0.5 size-4 shrink-0" />
        以下航班與費用為上次出團資訊，僅供參考
      </p>

      <div v-if="flightBlock" class="mt-10 print:mt-10!" :class="{ 'md:mt-40': !trip.isEnded }">
        <TripBlockFlight :data="(flightBlock.data as FlightBlockData)" />
      </div>

      <article :class="flightBlock || trip.isEnded ? 'mt-10' : 'mt-10 md:mt-40 print:mt-10!'">
        <TripContentBlocks :blocks="trip.blocks" />

        <div v-if="gallery.length" class="mt-10">
          <h2 class="text-xl font-semibold text-gray-900 print:break-after-avoid">
            行程相簿
          </h2>
          <UCarousel
            v-slot="{ item }"
            :items="gallery"
            arrows
            dots
            class="mt-4 print:hidden"
            :ui="{ item: 'basis-1/2 sm:basis-1/3' }"
          >
            <AppImage :src="item.url" :alt="`${trip.title} 行程相簿照片`" sizes="(min-width: 640px) 400px, 50vw" loading="lazy" decoding="async" class="aspect-square w-full rounded-lg object-cover" />
          </UCarousel>
          <!-- 輪播印出來只看得到前幾張、還會露出箭頭和圓點，PDF 改用格狀排出全部照片 -->
          <div class="mt-4 hidden grid-cols-3 gap-3 print:grid">
            <AppImage
              v-for="photo in gallery"
              :key="photo.id"
              :src="photo.url"
              :alt="`${trip.title} 行程相簿照片`"
              sizes="300px"
              loading="lazy"
              decoding="async"
              class="aspect-square w-full rounded-lg object-cover print:break-inside-avoid"
            />
          </div>
        </div>
      </article>
    </div>
  </div>
</template>
