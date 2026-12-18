<script setup lang="ts">
import type { AdminDestination, AdminSpot, MediaLibraryItem } from '~/types/trip'
import { getErrorMessage } from '~/utils/error'

const open = defineModel<boolean>('open', { required: true })

const props = defineProps<{
  item: MediaLibraryItem | null
  destinationTree: AdminDestination[]
  spots: AdminSpot[]
}>()

const emit = defineEmits<{ saved: [] }>()

const selectedDestinationIds = ref<number[]>([])
const selectedSpotIds = ref<number[]>([])
const savingLinks = ref(false)
const saveError = ref('')

watch(open, (isOpen) => {
  if (!isOpen || !props.item) return
  saveError.value = ''
  selectedDestinationIds.value = props.item.destinations.map(d => d.id)
  selectedSpotIds.value = props.item.spots.map(s => s.id)
})

function toggleDestination(id: number) {
  const list = selectedDestinationIds.value
  selectedDestinationIds.value = list.includes(id)
    ? list.filter(item => item !== id)
    : [...list, id]
}

function toggleSpot(id: number) {
  const list = selectedSpotIds.value
  selectedSpotIds.value = list.includes(id)
    ? list.filter(item => item !== id)
    : [...list, id]
}

async function saveLinks() {
  if (!props.item) return
  savingLinks.value = true
  saveError.value = ''
  try {
    await $fetch(`/api/admin/media/${props.item.id}`, {
      method: 'PATCH',
      body: { destinationIds: [...selectedDestinationIds.value], spotIds: [...selectedSpotIds.value] }
    })
    open.value = false
    emit('saved')
  } catch (err) {
    saveError.value = getErrorMessage(err, '儲存失敗')
  } finally {
    savingLinks.value = false
  }
}
</script>

<template>
  <UModal v-model:open="open" title="標記地點與景點">
    <template #body>
      <div class="space-y-5">
        <div v-if="item" class="h-32 overflow-hidden rounded-lg bg-gray-50">
          <AppImage :src="item.url" :width="800" alt="" class="size-full object-contain" />
        </div>

        <UFormField label="地點" help="掛上之後，該地點頁的相關照片會自動出現這張">
          <div class="space-y-1">
            <label
              v-for="d in destinationTree"
              :key="d.id"
              class="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm transition-colors hover:bg-gray-50"
              :class="d.type === 'city' ? 'ml-5' : ''"
            >
              <input
                type="checkbox"
                class="size-4 shrink-0"
                :checked="selectedDestinationIds.includes(d.id)"
                @change="toggleDestination(d.id)"
              >
              {{ d.name }}
            </label>
          </div>
        </UFormField>

        <UFormField label="景點">
          <div class="flex flex-wrap gap-2">
            <button
              v-for="s in spots"
              :key="s.id"
              type="button"
              class="rounded-full border px-3 py-1 text-xs transition-colors"
              :class="selectedSpotIds.includes(s.id)
                ? 'border-primary bg-primary text-white'
                : 'border-gray-200 text-gray-600 hover:border-primary hover:text-primary'"
              @click="toggleSpot(s.id)"
            >
              {{ s.name }}
            </button>
          </div>
        </UFormField>

        <p v-if="saveError" class="text-sm text-red-600">
          {{ saveError }}
        </p>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="soft" :disabled="savingLinks" @click="open = false">
          取消
        </UButton>
        <UButton color="primary" :loading="savingLinks" @click="saveLinks">
          儲存
        </UButton>
      </div>
    </template>
  </UModal>
</template>
