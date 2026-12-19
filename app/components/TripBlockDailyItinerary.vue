<script setup lang="ts">
import type { DailyItineraryBlockData, DailyItineraryDay, SpotCardItem } from '~/types/trip'
import { prepareRichHtml } from '#shared/utils/rich-html'

const props = defineProps<{ data: DailyItineraryBlockData }>()

const MEALS = [
  { key: 'breakfast', label: '早餐' },
  { key: 'lunch', label: '午餐' },
  { key: 'dinner', label: '晚餐' }
] as const

// 連續的景點小卡併成同一列並排，不然一天插三張就是三張整寬大圖往下疊
type Row = { kind: 'day', key: string, day: DailyItineraryDay } | { kind: 'spots', key: string, cards: SpotCardItem[] }
const rows = computed(() => {
  const result: Row[] = []
  for (const [i, item] of props.data.items.entries()) {
    if (item.kind === 'day') {
      result.push({ kind: 'day', key: `day-${item.day}-${i}`, day: item })
      continue
    }
    const last = result[result.length - 1]
    if (last?.kind === 'spots') last.cards.push(item)
    else result.push({ kind: 'spots', key: item.id, cards: [item] })
  }
  return result
})
</script>

<template>
  <div>
    <div class="mb-4 flex items-center justify-center gap-2 text-gray-900 print:break-after-avoid">
      <UIcon name="i-lucide-calendar-days" class="size-5 text-primary sm:size-6" />
      <span class="text-xl font-semibold sm:text-2xl">每日行程</span>
    </div>

    <div class="space-y-4">
      <template v-for="row in rows" :key="row.key">
        <div
          v-if="row.kind === 'day'"
          data-day
          class="rounded-xl border border-gray-100 p-4 shadow-sm print:box-decoration-clone print:shadow-none"
          :class="(row.day.spots?.length ?? 0) > 1 ? '' : 'print:break-inside-avoid'"
        >
          <div class="print:break-inside-avoid print:break-after-avoid">
            <div class="flex items-start gap-3">
              <span class="shrink-0 rounded-lg bg-primary px-2.5 py-1 text-xs font-bold text-white">
                DAY {{ row.day.day }}
              </span>
              <h3 class="text-xl font-semibold text-gray-900">
                {{ row.day.title }}
              </h3>
            </div>

            <!-- 當天景點路線（A → B → C） -->
            <div v-if="row.day.spots?.length" class="mt-3 flex flex-wrap items-center gap-1.5 text-sm">
              <UIcon name="i-lucide-map-pin" class="size-4 shrink-0 text-primary" />
              <template v-for="(spot, si) in row.day.spots" :key="`route-${spot.id}-${si}`">
                <NuxtLink
                  :to="`/spots/${spot.slug}`"
                  class="rounded-md bg-primary/10 px-2 py-0.5 font-medium text-primary transition-colors hover:bg-primary/20 print:bg-transparent print:px-0"
                >
                  {{ spot.name }}
                </NuxtLink>
                <span v-if="si < row.day.spots.length - 1" class="text-gray-400">→</span>
              </template>
            </div>
          </div>

          <!-- eslint-disable-next-line vue/no-v-html -->
          <div v-if="row.day.html?.trim()" class="prose prose-base mt-3 max-w-none" v-html="prepareRichHtml(row.day.html)" />

          <!-- 當天景點照片與介紹：網頁最多露出 4 行、可展開；PDF 一律完整且不斷裂 -->
          <div v-if="row.day.spots?.length" data-spot-cards class="mt-4 space-y-3">
            <div
              v-for="(spot, si) in row.day.spots"
              :key="`spot-${spot.id}-${si}`"
              class="overflow-hidden rounded-lg border border-gray-100 bg-gray-50/60 p-3.5 sm:flex sm:items-start sm:gap-4 print:flex print:items-start print:gap-4 print:break-inside-avoid print:border-gray-200 print:bg-white"
            >
              <NuxtLink
                v-if="spot.coverImageUrl"
                :to="`/spots/${spot.slug}`"
                class="mb-3 block aspect-[3/2] w-full overflow-hidden rounded-lg sm:mb-0 sm:w-52 sm:shrink-0 print:mb-0 print:w-44 print:shrink-0"
              >
                <AppImage
                  :src="spot.coverImageUrl"
                  :alt="spot.name"
                  sizes="(min-width: 640px) 220px, 100vw"
                  loading="lazy"
                  decoding="async"
                  class="size-full object-cover transition-transform duration-200 hover:scale-105"
                />
              </NuxtLink>
              <div class="min-w-0 flex-1">
                <div class="flex items-center justify-between gap-2">
                  <NuxtLink
                    :to="`/spots/${spot.slug}`"
                    class="text-base font-semibold text-gray-900 transition-colors hover:text-primary"
                  >
                    {{ spot.name }}
                  </NuxtLink>
                  <NuxtLink
                    :to="`/spots/${spot.slug}`"
                    class="inline-flex shrink-0 items-center gap-0.5 text-xs text-primary hover:underline print:hidden"
                  >
                    景點頁
                    <UIcon name="i-lucide-arrow-right" class="size-3" />
                  </NuxtLink>
                </div>
                <ExpandableText
                  v-if="spot.description"
                  :text="spot.description"
                  :label="spot.name"
                  class="mt-1.5 text-sm leading-relaxed text-gray-600"
                />
              </div>
            </div>
          </div>

          <div class="mt-4 grid grid-cols-1 gap-x-6 gap-y-3 border-t border-gray-100 pt-3 text-sm text-gray-600 xl:grid-cols-[3fr_2fr] print:grid-cols-1 print:break-inside-avoid print:break-before-avoid">
            <div class="flex items-start gap-2">
              <UIcon name="i-lucide-utensils" class="mt-0.5 size-4 shrink-0 text-gray-400" />
              <span class="shrink-0 font-medium text-gray-700">餐食</span>
              <!-- 三餐各佔一行、餐名對齊；內容太長時換行也會縮排在自己那一欄 -->
              <dl class="grid min-w-0 flex-1 grid-cols-[auto_1fr] gap-x-2 gap-y-1">
                <template v-for="meal in MEALS" :key="meal.key">
                  <dt class="text-gray-400">
                    {{ meal.label }}
                  </dt>
                  <dd>{{ row.day.meals[meal.key] || '敬請自理' }}</dd>
                </template>
              </dl>
            </div>
            <div class="flex items-start gap-2">
              <UIcon name="i-lucide-bed" class="mt-0.5 size-4 shrink-0 text-gray-400" />
              <span class="shrink-0 font-medium text-gray-700">旅館</span>
              <span class="min-w-0 flex-1">{{ row.day.hotel || '未指定' }}</span>
            </div>
          </div>
        </div>

        <div v-else data-spot-cards class="grid grid-cols-1 gap-4 sm:grid-cols-3 print:grid-cols-1">
          <TripSpotTeaserCard
            v-for="card in row.cards"
            :key="card.id"
            :spot="card.spot"
            :caption="card.caption"
            :image-url="card.imageUrl"
          />
        </div>
      </template>
      <p v-if="!data.items.length" class="text-sm text-gray-400">
        尚未設定每日行程
      </p>
    </div>
  </div>
</template>
