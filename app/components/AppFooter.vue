<script setup lang="ts">
import type { DestinationWithCounts } from '~/types/trip'
import { taiwanNowParts } from '#shared/utils/date.js'

const year = useState('footer-year', () => taiwanNowParts().year)

const links = [
  { label: '首頁', to: '/' },
  { label: '探索行程', to: '/trips' },
  { label: '關於無穹', to: '/about' },
  { label: '聯絡我們', to: '/contact' }
]

// 只列有上架行程的地點（挑選與排序規則見 server/lib/places/popular.ts），
// 其餘目的地頁靠「查看全部」（/destinations）維持內部連結，不會變成孤兒頁。
const { data: popular } = await useFetch<DestinationWithCounts[]>('/api/destinations', {
  key: 'footer-popular-destinations',
  query: { view: 'popular' }
})
</script>

<template>
  <footer class="border-t border-gray-100 bg-gray-50">
    <div class="mx-auto grid max-w-7xl grid-cols-1 gap-8 px-4 py-12 sm:grid-cols-2 sm:px-6 lg:grid-cols-3 lg:px-8">
      <div>
        <div class="flex items-center gap-2">
          <UIcon name="i-lucide-compass" class="size-6 text-primary" />
          <span class="text-base font-bold text-gray-900">無穹旅行社</span>
        </div>
        <ul class="mt-3 space-y-2 text-sm text-gray-500">
          <li>臺灣臺北市中山區吉林路24號4樓之5</li>
          <li>聯絡人 王美樺</li>
          <li class="flex items-center gap-2">
            <UIcon name="i-lucide-phone" class="size-4" />
            +886 0986056305
          </li>
          <li class="flex items-center gap-2">
            <UIcon name="i-lucide-mail" class="size-4" />
            nadia861130@gmail.com
          </li>
        </ul>
      </div>

      <div>
        <h3 class="text-sm font-semibold text-gray-900">
          快速連結
        </h3>
        <ul class="mt-3 space-y-2">
          <li v-for="link in links" :key="link.label">
            <NuxtLink :to="link.to" class="text-sm text-gray-500 hover:text-primary">
              {{ link.label }}
            </NuxtLink>
          </li>
        </ul>
      </div>

      <div>
        <h3 class="text-sm font-semibold text-gray-900">
          熱門目的地
        </h3>
        <ul class="mt-3 space-y-2">
          <li v-for="d in popular" :key="d.id">
            <NuxtLink :to="`/destinations/${d.slug}`" class="text-sm text-gray-500 hover:text-primary">
              {{ d.name }}
            </NuxtLink>
          </li>
          <li>
            <NuxtLink to="/destinations" class="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">
              查看全部
              <UIcon name="i-lucide-arrow-right" class="size-3.5" />
            </NuxtLink>
          </li>
        </ul>
      </div>
    </div>

    <div class="border-t border-gray-100 px-4 py-4 sm:px-6 lg:px-8">
      <div class="mx-auto max-w-7xl">
        <p class="text-xs text-gray-400">
          © {{ year }} 無穹旅行社. All rights reserved.
        </p>
      </div>
    </div>
  </footer>
</template>
