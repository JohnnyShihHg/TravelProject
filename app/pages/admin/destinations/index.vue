<script setup lang="ts">
import type { AdminDestination, MediaLibraryItem } from '~/types/trip'
import { groupDestinationsByCountry } from '~/utils/destinations'
import { getErrorMessage } from '~/utils/error'

definePageMeta({ layout: 'admin' })
useHead({ title: '目的地管理' })

const { data: destinations, refresh } = await useFetch<AdminDestination[]>('/api/admin/destinations')
const { data: library } = await useFetch<MediaLibraryItem[]>('/api/admin/media')

const destinationGroups = computed(() => groupDestinationsByCountry(destinations.value ?? []))
const countries = computed(() => destinationGroups.value.countries)
const grouped = computed(() => destinationGroups.value.groups)
const orphanCities = computed(() => destinationGroups.value.orphanCities)

const dialogOpen = ref(false)
const editing = ref<AdminDestination | null>(null)
const createType = ref<'country' | 'city'>('country')
const createParentId = ref<number | null>(null)

function openCreate(type: 'country' | 'city', parentId: number | null = null) {
  editing.value = null
  createType.value = type
  createParentId.value = parentId
  dialogOpen.value = true
}

function openEdit(d: AdminDestination) {
  editing.value = d
  dialogOpen.value = true
}

const deleteTarget = ref<AdminDestination | null>(null)
const deleteOpen = ref(false)
const deleting = ref(false)
const deleteError = ref('')

function askDelete(d: AdminDestination) {
  deleteTarget.value = d
  deleteError.value = ''
  deleteOpen.value = true
}

async function confirmDelete() {
  if (!deleteTarget.value) return
  deleting.value = true
  deleteError.value = ''
  try {
    await $fetch(`/api/admin/destinations/${deleteTarget.value.id}`, { method: 'DELETE' })
    deleteOpen.value = false
    deleteTarget.value = null
    await refresh()
  } catch (err) {
    deleteError.value = getErrorMessage(err, '刪除失敗')
  } finally {
    deleting.value = false
  }
}

function usageLabel(d: AdminDestination) {
  const parts: string[] = []
  if (d.tripCount) parts.push(`${d.tripCount} 行程`)
  if (d.spotCount) parts.push(`${d.spotCount} 景點`)
  if (d.photoCount) parts.push(`${d.photoCount} 照片`)
  return parts.join('・') || '未使用'
}
</script>

<template>
  <div class="mx-auto max-w-[1400px] px-4 py-8 sm:px-8">
    <div class="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <h1 class="text-2xl font-bold text-gray-900">
          目的地
        </h1>
        <p class="mt-1 text-sm text-gray-500">
          國家與城市。國家的「國內線」設定決定行程算國內還是國外，城市自動跟著所屬國家。
        </p>
      </div>
      <UButton color="primary" icon="i-lucide-plus" @click="openCreate('country')">
        新增國家
      </UButton>
    </div>

    <div class="mt-6 space-y-4">
      <div v-for="group in grouped" :key="group.country.id" class="rounded-2xl border border-gray-100 bg-white p-4 shadow-sm sm:p-5">
        <!-- 國家 -->
        <div class="flex flex-wrap items-center gap-3">
          <div class="size-12 shrink-0 overflow-hidden rounded-lg bg-gray-50">
            <AppImage v-if="group.country.coverImageUrl" :src="group.country.coverImageUrl" :width="400" alt="" loading="lazy" class="size-full object-cover" />
          </div>
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-semibold text-gray-900">{{ group.country.name }}</span>
              <UBadge v-if="group.country.isDomestic" color="primary" variant="subtle" size="sm">
                國內線
              </UBadge>
              <span class="font-mono text-xs text-gray-400">/{{ group.country.slug }}</span>
            </div>
            <p class="mt-0.5 text-xs text-gray-400">
              {{ usageLabel(group.country) }}
            </p>
          </div>
          <div class="flex gap-2">
            <UButton size="xs" color="neutral" variant="soft" @click="openCreate('city', group.country.id)">
              ＋城市
            </UButton>
            <UButton size="xs" color="neutral" variant="soft" @click="openEdit(group.country)">
              編輯
            </UButton>
            <UButton size="xs" color="error" variant="soft" @click="askDelete(group.country)">
              刪除
            </UButton>
          </div>
        </div>

        <!-- 底下的城市 -->
        <div v-if="group.cities.length" class="mt-3 space-y-2 border-t border-gray-100 pt-3">
          <div
            v-for="city in group.cities"
            :key="city.id"
            class="flex flex-wrap items-center gap-3 rounded-lg px-2 py-1.5 transition-colors hover:bg-gray-50"
          >
            <UIcon name="i-lucide-corner-down-right" class="size-4 shrink-0 text-gray-300" />
            <div class="size-9 shrink-0 overflow-hidden rounded bg-gray-50">
              <AppImage v-if="city.coverImageUrl" :src="city.coverImageUrl" :width="400" alt="" loading="lazy" class="size-full object-cover" />
            </div>
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-2">
                <span class="text-sm text-gray-900">{{ city.name }}</span>
                <span class="font-mono text-xs text-gray-400">/{{ city.slug }}</span>
              </div>
              <p class="text-xs text-gray-400">
                {{ usageLabel(city) }}
              </p>
            </div>
            <div class="flex gap-2">
              <UButton size="xs" color="neutral" variant="ghost" @click="openEdit(city)">
                編輯
              </UButton>
              <UButton size="xs" color="error" variant="ghost" @click="askDelete(city)">
                刪除
              </UButton>
            </div>
          </div>
        </div>
        <p v-else class="mt-3 border-t border-gray-100 pt-3 text-xs text-gray-400">
          這個國家底下還沒有城市
        </p>
      </div>

      <div v-if="orphanCities.length" class="rounded-2xl border border-amber-200 bg-amber-50 p-4">
        <p class="text-sm font-medium text-amber-900">
          沒有所屬國家的城市
        </p>
        <div v-for="city in orphanCities" :key="city.id" class="mt-2 flex items-center justify-between gap-3">
          <span class="text-sm text-gray-900">{{ city.name }}</span>
          <UButton size="xs" color="neutral" variant="soft" @click="openEdit(city)">
            指定所屬國家
          </UButton>
        </div>
      </div>

      <p v-if="!grouped.length && !orphanCities.length" class="rounded-2xl border border-gray-100 bg-white py-12 text-center text-sm text-gray-400">
        尚無目的地，點右上角「新增國家」開始建立
      </p>
    </div>

    <AdminDestinationFormModal
      v-model:open="dialogOpen"
      :editing="editing"
      :create-type="createType"
      :create-parent-id="createParentId"
      :countries="countries"
      :library="library ?? []"
      @saved="refresh"
    />

    <AdminConfirmDialog v-model:open="deleteOpen" title="刪除目的地" :loading="deleting" @confirm="confirmDelete">
      <p class="text-sm text-gray-600">
        確定要刪除「<span class="font-medium text-gray-900">{{ deleteTarget?.name }}</span>」嗎？
      </p>
      <p v-if="deleteError" class="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">
        {{ deleteError }}
      </p>
    </AdminConfirmDialog>
  </div>
</template>
