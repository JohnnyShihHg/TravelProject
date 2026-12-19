<script setup lang="ts">
import type { DestinationWithCounts } from '~/types/trip'
import { groupDestinationsByCountry } from '~/utils/destinations'

const { data: destinations } = await useFetch<DestinationWithCounts[]>('/api/destinations', {
  key: 'all-destinations',
  query: { view: 'all' }
})

// 有行程的國家與城市排前面，其餘維持後台的順序
const byTrips = (a: DestinationWithCounts, b: DestinationWithCounts) => Number(b.tripCount > 0) - Number(a.tripCount > 0)
const groups = computed(() => {
  const { groups, orphanCities } = groupDestinationsByCountry(destinations.value ?? [])
  return [
    ...groups
      .toSorted((a, b) => byTrips(a.country, b.country))
      .map(g => ({ key: g.country.slug, country: g.country as DestinationWithCounts | null, cities: g.cities.toSorted(byTrips) })),
    ...(orphanCities.length ? [{ key: 'other', country: null, cities: orphanCities.toSorted(byTrips) }] : [])
  ]
})

usePageSeo({
  title: '所有目的地',
  description: '依國家與城市瀏覽無穹旅行社走過的目的地，查看各地的景點介紹與出團行程。',
  path: '/destinations'
})
</script>

<template>
  <div>
    <section class="relative flex min-h-[240px] flex-col justify-end bg-gradient-to-br from-teal-800 via-sky-800 to-blue-900 pt-16 sm:min-h-[300px]">
      <div class="mx-auto w-full max-w-7xl px-4 pb-8 sm:px-6 lg:px-8">
        <h1 class="text-3xl font-bold text-white sm:text-4xl">
          所有目的地
        </h1>
      </div>
    </section>

    <div class="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
      <AppBreadcrumb :items="[{ label: '首頁', to: '/' }, { label: '所有目的地' }]" />

      <section v-for="group in groups" :key="group.key" class="mt-10">
        <h2 class="text-lg font-bold text-gray-900">
          <NuxtLink v-if="group.country" :to="`/destinations/${group.country.slug}`" class="hover:text-primary">
            {{ group.country.name }}
            <span v-if="group.country.tripCount" class="ml-1 text-sm font-normal text-gray-400">{{ group.country.tripCount }} 個行程</span>
          </NuxtLink>
          <template v-else>
            其他
          </template>
        </h2>
        <div v-if="group.cities.length" class="mt-4 flex flex-wrap gap-2">
          <NuxtLink
            v-for="city in group.cities"
            :key="city.id"
            :to="`/destinations/${city.slug}`"
            class="rounded-full border px-4 py-2 text-sm transition-colors hover:border-primary hover:text-primary"
            :class="city.tripCount ? 'border-gray-300 text-gray-800' : 'border-gray-100 text-gray-400'"
          >
            {{ city.name }}
            <span v-if="city.tripCount" class="ml-1 text-xs text-primary">{{ city.tripCount }} 個行程</span>
          </NuxtLink>
        </div>
      </section>

      <p v-if="!groups.length" class="mt-10 text-sm text-gray-500">
        目前還沒有目的地
      </p>
    </div>
  </div>
</template>
