<script setup lang="ts">
import type { TripDetail } from '~/types/trip'

defineProps<{
  trip: TripDetail
  saving: boolean
  saved: boolean
  saveError: string
  togglingStatus: boolean
}>()

const isFeatured = defineModel<boolean>('isFeatured', { required: true })
const rank = defineModel<number>('rank', { required: true })
const slug = defineModel<string>('slug', { required: true })
const editingSlug = defineModel<boolean>('editingSlug', { required: true })
const confirmDelete = defineModel<boolean>('confirmDelete', { required: true })

const emit = defineEmits<{
  save: []
  setEnabled: [enabled: boolean]
}>()
</script>

<template>
  <aside class="lg:sticky lg:top-6">
    <div class="space-y-4 rounded-2xl border border-gray-100 bg-white p-5 shadow-sm">
      <UButton color="primary" size="lg" block :loading="saving" @click="emit('save')">
        儲存
      </UButton>
      <p v-if="saved" class="text-center text-sm text-green-600">
        已儲存
      </p>
      <p v-if="saveError" class="text-center text-sm text-red-600">
        {{ saveError }}
      </p>

      <div class="border-t border-gray-100 pt-4">
        <p class="text-xs font-medium text-gray-500">
          發布狀態
        </p>
        <div class="mt-2">
          <USwitch
            :model-value="trip.status === 'published'"
            :disabled="togglingStatus"
            :label="trip.status === 'published' ? '已發布' : '草稿'"
            @update:model-value="emit('setEnabled', $event)"
          />
        </div>
        <p class="mt-1.5 text-xs text-gray-400">
          草稿不會出現在前台，也不會進 sitemap。
        </p>
      </div>

      <div class="border-t border-gray-100 pt-4">
        <UFormField label="首頁精選">
          <USwitch v-model="isFeatured" />
        </UFormField>
        <UFormField label="精選排序" help="數字越小越前面" class="mt-3">
          <UInput v-model.number="rank" type="number" class="w-24" />
        </UFormField>
      </div>

      <div class="border-t border-gray-100 pt-4 text-xs">
        <div class="flex items-center justify-between gap-2">
          <p class="text-gray-400">
            網址代稱
          </p>
          <UButton
            v-if="!editingSlug"
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-lucide-pencil"
            aria-label="編輯網址代稱"
            @click="editingSlug = true"
          />
        </div>

        <p v-if="!editingSlug" class="mt-0.5 break-all font-mono text-gray-700">
          /trips/{{ trip.slug }}
        </p>
        <div v-else class="mt-1 space-y-1.5">
          <div class="flex items-center gap-1 font-mono">
            <span class="shrink-0 text-gray-400">/trips/</span>
            <UInput v-model="slug" size="xs" class="w-full" />
          </div>
          <p class="text-amber-600">
            改網址會讓舊連結失效，已經分享出去的連結會找不到頁面。
          </p>
          <UButton size="xs" color="neutral" variant="soft" @click="editingSlug = false; slug = trip.slug">
            取消
          </UButton>
        </div>

        <p class="mt-3 text-gray-400">
          最後更新
        </p>
        <p class="mt-0.5 text-gray-700">
          {{ trip.updatedAt?.slice(0, 16).replace('T', ' ') }}
        </p>
      </div>

      <div class="space-y-2 border-t border-gray-100 pt-4">
        <UButton
          :to="`/admin/trips/${trip.id}/preview`"
          target="_blank"
          size="sm"
          color="neutral"
          variant="soft"
          icon="i-lucide-eye"
          block
        >
          預覽整頁
        </UButton>
        <UButton
          v-if="trip.status === 'published'"
          :to="`/trips/${trip.slug}`"
          target="_blank"
          size="sm"
          color="neutral"
          variant="ghost"
          icon="i-lucide-external-link"
          block
        >
          看前台頁面
        </UButton>
        <UButton
          size="sm"
          color="error"
          variant="ghost"
          icon="i-lucide-trash-2"
          block
          @click="confirmDelete = true"
        >
          刪除行程
        </UButton>
      </div>
    </div>
  </aside>
</template>
