<script setup lang="ts">
import type { TripSummary, CalendarBatch, TripTag, Destination, Spot, HeroContent } from '~/types/trip'
import { toOgImageUrl } from '#shared/utils/image-sizes'
import { todayInTaiwan } from '#shared/utils/date.js'

const route = useRoute()
const router = useRouter()

const q = ref(typeof route.query.q === 'string' ? route.query.q : '')
const selectedDate = ref<string | null>(null)

// 首頁 hero 會帶 scope（國內/國外）與 tag（主題／地點／景點的 slug）進來
const scope = computed(() => (route.query.scope === 'domestic' || route.query.scope === 'overseas' ? route.query.scope : ''))
const tag = computed(() => (typeof route.query.tag === 'string' ? route.query.tag : ''))

const SCOPE_LABEL: Record<string, string> = { domestic: '國內線', overseas: '國外線' }

// 月曆只標還沒出發的日期。伺服器算一次、瀏覽器沿用，避免跨過午夜時兩邊結果不同
const today = useState('today-in-taiwan', () => todayInTaiwan())

// 六支資料一次發出去並行等，不要一支一支 await。
//
// 連續 await 的話，每一支都要等前一支回來才開始送出，實測線上是
// hero 0.40 + batches 0.42 + tags 0.23 + destinations 0.24 + spots 0.26 + trips 0.44
// ≈ 2.0 秒的純等待。而且這一頁是 async component，Suspense 在這段期間會把「上一頁」
// 留在畫面上不動 —— 使用者看到的是點了沒反應、隔很久才整頁跳過去，中間連 BAR 都不會先出現。
// 並行之後只等最慢的那一支（≈0.44 秒）。
const [
  { data: hero },
  { data: batches },
  { data: allTags },
  { data: allDestinations },
  { data: allSpots },
  { data: trips, refresh }
] = await Promise.all([
  useFetch<HeroContent>('/api/hero', {
    key: 'hero-trips',
    query: { page: 'trips' }
  }),
  useFetch<CalendarBatch[]>('/api/batches', { query: { from: today.value } }),
  useFetch<TripTag[]>('/api/tags'),
  useFetch<Destination[]>('/api/destinations'),
  useFetch<Spot[]>('/api/spots'),
  useFetch<TripSummary[]>('/api/trips', {
    query: computed(() => ({
      ...(q.value ? { q: q.value } : {}),
      ...(scope.value ? { scope: scope.value } : {}),
      ...(tag.value ? { tag: tag.value } : {})
    }))
  })
])

// canonical 刻意固定指向 /trips（不帶 query）：?tag=、?scope=、?q= 產生的是同一批內容的
// 不同檢視，讓搜尋引擎知道正本是哪一頁，避免被當成重複內容。
usePageSeo({
  title: '探索行程',
  description: '查看無穹旅行社所有出團行程與出發日期，依目的地、主題或出團月份挑選適合你的旅程。',
  // 靜態頁沒有「封面」的概念，用自己的第一張 hero 圖當分享圖，裁成 1200×630
  image: hero.value?.images[0]?.url ? toOgImageUrl(hero.value.images[0]!.url) : undefined,
  path: '/trips'
})

// tag 參數同時可能是主題標籤、地點或景點的 slug（見 server/api/trips/index.get.ts），
// 顯示時要把 slug 換回中文，不然使用者會看到英文網址片段
const tagLabel = computed(() => {
  const raw = tag.value
  if (!raw) return ''
  const found = (allTags.value ?? []).find(t => t.slug === raw || t.name === raw)
    ?? (allDestinations.value ?? []).find(d => d.slug === raw || d.name === raw)
    ?? (allSpots.value ?? []).find(s => s.slug === raw || s.name === raw)
  return found?.name ?? raw
})

// tag 已經呈現在搜尋 bar 裡（見下方 watch），篩選條件列只保留 scope，
// 避免同一件事講兩次
const activeFilters = computed(() => {
  const list: string[] = []
  if (scope.value) list.push(SCOPE_LABEL[scope.value]!)
  return list
})

function clearFilters() {
  router.replace({ query: q.value ? { q: q.value } : {} })
}

const displayedTrips = computed(() => {
  if (!selectedDate.value || !trips.value) return trips.value ?? []
  return trips.value.filter(t => t.batches.some(b => b.departureDate === selectedDate.value))
})

const openTrips = computed(() => displayedTrips.value.filter(t => !t.isEnded))
const endedTrips = computed(() => displayedTrips.value.filter(t => t.isEnded))

const placeholderWords = computed(() => {
  const countries = (allDestinations.value ?? []).filter(d => d.type === 'country').map(d => d.name)
  const themes = (allTags.value ?? []).map(t => t.name)
  const words = [...countries, ...themes].slice(0, 8)
  return words.length ? words : ['地點、景點或行程類型']
})

function submitSearch({ keyword, isTagDerived }: { keyword: string, isTagDerived: boolean }) {
  // 還沒被使用者手動改過（例如剛從 tag 連結切過來、還沒動輸入框），
  // 維持原本的 tag= 精確篩選；只有手動改過內容才切換成 q= 模糊搜尋、丟掉 tag
  if (!isTagDerived) {
    const nextQuery: Record<string, string> = {}
    if (scope.value) nextQuery.scope = scope.value
    if (keyword) nextQuery.q = keyword
    router.replace({ query: nextQuery })
  }
  refresh()
}
</script>

<template>
  <div>
    <TripSearchHero
      v-model:q="q"
      v-model:selected-date="selectedDate"
      :images="hero?.images ?? []"
      :batches="batches ?? []"
      :placeholder-words="placeholderWords"
      :active-filters="activeFilters"
      :tag="tag"
      :tag-label="tagLabel"
      @submit="submitSearch"
      @clear-filters="clearFilters"
    />

    <div class="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
      <div v-if="openTrips.length" class="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
        <TripCard v-for="trip in openTrips" :key="trip.id" :trip="trip" />
      </div>
      <section v-if="endedTrips.length" :class="{ 'mt-12': openTrips.length }">
        <h2 class="text-lg font-bold text-gray-900">
          過往行程
        </h2>
        <p class="mt-1 text-sm text-gray-500">
          這些團已經結束，有興趣歡迎詢問下次出團
        </p>
        <div class="mt-4 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
          <TripCard v-for="trip in endedTrips" :key="trip.id" :trip="trip" />
        </div>
      </section>
      <p v-if="!displayedTrips.length" class="text-sm text-gray-500">
        找不到符合條件的行程
      </p>
    </div>
  </div>
</template>
