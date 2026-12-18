<script setup lang="ts">
import type { AdminSpot, AdminDestination, MediaLibraryItem } from '~/types/trip'
import { getErrorMessage } from '~/utils/error'

definePageMeta({ layout: 'admin' })
useHead({ title: '景點管理' })

const { data: spots, refresh } = await useFetch<AdminSpot[]>('/api/admin/spots')
const { data: destinations } = await useFetch<AdminDestination[]>('/api/admin/destinations')
const { data: library } = await useFetch<MediaLibraryItem[]>('/api/admin/media')

const dialogOpen = ref(false)
const editing = ref<AdminSpot | null>(null)

function openCreate() {
  editing.value = null
  dialogOpen.value = true
}

function openEdit(s: AdminSpot) {
  editing.value = s
  dialogOpen.value = true
}

const deleteTarget = ref<AdminSpot | null>(null)
const deleteOpen = ref(false)
const deleting = ref(false)
const deleteError = ref('')

function askDelete(s: AdminSpot) {
  deleteTarget.value = s
  deleteError.value = ''
  deleteOpen.value = true
}

async function confirmDelete() {
  if (!deleteTarget.value) return
  deleting.value = true
  deleteError.value = ''
  try {
    await $fetch(`/api/admin/spots/${deleteTarget.value.id}`, { method: 'DELETE' })
    deleteOpen.value = false
    deleteTarget.value = null
    await refresh()
  } catch (err) {
    deleteError.value = getErrorMessage(err, '刪除失敗')
  } finally {
    deleting.value = false
  }
}
</script>

<template>
  <div class="mx-auto max-w-[1400px] px-4 py-8 sm:px-8">
    <div class="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <h1 class="text-2xl font-bold text-gray-900">
          景點
        </h1>
        <p class="mt-1 text-sm text-gray-500">
          景點的介紹與照片只寫一次，所有行程共用。改一次，所有用到它的頁面一起更新。
        </p>
      </div>
      <UButton color="primary" icon="i-lucide-plus" @click="openCreate">
        新增景點
      </UButton>
    </div>

    <div class="mt-6 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
      <div
        v-for="spot in spots ?? []"
        :key="spot.id"
        class="flex flex-col overflow-hidden rounded-2xl border border-gray-100 bg-white shadow-sm"
      >
        <div class="h-32 bg-gray-50">
          <AppImage v-if="spot.coverImageUrl" :src="spot.coverImageUrl" :width="400" alt="" loading="lazy" class="size-full object-cover" />
          <div v-else class="flex size-full items-center justify-center">
            <UIcon name="i-lucide-image-off" class="size-6 text-gray-300" />
          </div>
        </div>
        <div class="flex flex-1 flex-col p-4">
          <div class="flex flex-wrap items-center gap-2">
            <span class="font-semibold text-gray-900">{{ spot.name }}</span>
            <UBadge v-if="spot.destinationName" color="neutral" variant="subtle" size="sm">
              {{ spot.destinationName }}
            </UBadge>
          </div>
          <p class="mt-0.5 font-mono text-xs text-gray-400">
            /spots/{{ spot.slug }}
          </p>
          <p v-if="spot.description" class="mt-2 line-clamp-2 text-xs text-gray-500">
            {{ spot.description }}
          </p>
          <p class="mt-2 text-xs text-gray-400">
            {{ spot.tripCount }} 個行程・{{ spot.photoCount }} 張照片
          </p>
          <div class="mt-3 flex gap-2 pt-1">
            <UButton size="xs" color="neutral" variant="soft" @click="openEdit(spot)">
              編輯
            </UButton>
            <UButton size="xs" color="neutral" variant="ghost" :to="`/spots/${spot.slug}`" target="_blank">
              看前台
            </UButton>
            <UButton size="xs" color="error" variant="ghost" class="ml-auto" @click="askDelete(spot)">
              刪除
            </UButton>
          </div>
        </div>
      </div>

      <p v-if="!(spots ?? []).length" class="rounded-2xl border border-gray-100 bg-white py-12 text-center text-sm text-gray-400 md:col-span-2 xl:col-span-3">
        尚無景點，點右上角「新增景點」開始建立
      </p>
    </div>

    <AdminSpotFormModal
      v-model:open="dialogOpen"
      :editing="editing"
      :destinations="destinations ?? []"
      :library="library ?? []"
      @saved="refresh"
    />

    <AdminConfirmDialog v-model:open="deleteOpen" title="刪除景點" :loading="deleting" @confirm="confirmDelete">
      <p class="text-sm text-gray-600">
        確定要刪除「<span class="font-medium text-gray-900">{{ deleteTarget?.name }}</span>」嗎？
      </p>
      <p v-if="deleteError" class="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">
        {{ deleteError }}
      </p>
    </AdminConfirmDialog>
  </div>
</template>
