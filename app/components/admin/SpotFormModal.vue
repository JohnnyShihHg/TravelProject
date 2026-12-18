<script setup lang="ts">
import type { AdminSpot, AdminDestination, MediaLibraryItem } from '~/types/trip'
import { buildDestinationOptions } from '~/utils/destinations'
import { getErrorMessage } from '~/utils/error'

const open = defineModel<boolean>('open', { required: true })

const props = defineProps<{
  editing: AdminSpot | null
  destinations: AdminDestination[]
  library: MediaLibraryItem[]
}>()

const emit = defineEmits<{ saved: [] }>()

const saving = ref(false)
const formError = ref('')

const form = reactive({
  name: '',
  slug: '',
  destinationId: null as number | null,
  description: '',
  address: '',
  lat: '',
  lng: '',
  coverMediaId: null as number | null
})

watch(open, (isOpen) => {
  if (!isOpen) return
  formError.value = ''
  if (props.editing) {
    const s = props.editing
    Object.assign(form, {
      name: s.name,
      slug: s.slug,
      destinationId: s.destinationId,
      description: s.description ?? '',
      address: s.address ?? '',
      lat: s.lat ?? '',
      lng: s.lng ?? '',
      coverMediaId: s.coverMediaId
    })
  } else {
    Object.assign(form, {
      name: '',
      slug: '',
      destinationId: null,
      description: '',
      address: '',
      lat: '',
      lng: '',
      coverMediaId: null
    })
  }
})

// 所在地可以選國家或城市：像富士山就不屬於任何單一城市。
// 選項值用字串：Reka UI 的 Select 不接受空字串／null 當選項值，
// 所以「不指定」用 NONE 哨兵值，送出前再轉回 null。
const NONE = 'none'

const destinationOptions = computed(() => [
  { label: '（不指定）', value: NONE },
  ...buildDestinationOptions(props.destinations, { getValue: d => String(d.id) })
])

const destinationSelect = computed({
  get: () => (form.destinationId === null ? NONE : String(form.destinationId)),
  set: (value: string) => { form.destinationId = value === NONE ? null : Number(value) }
})

async function submit() {
  saving.value = true
  formError.value = ''
  try {
    const body = {
      name: form.name,
      slug: form.slug || undefined,
      destinationId: form.destinationId,
      description: form.description,
      address: form.address,
      lat: form.lat,
      lng: form.lng,
      ...(props.editing ? { coverMediaId: form.coverMediaId } : {})
    }
    if (props.editing) {
      await $fetch(`/api/admin/spots/${props.editing.id}`, { method: 'PATCH', body })
    } else {
      await $fetch('/api/admin/spots', { method: 'POST', body })
    }
    open.value = false
    emit('saved')
  } catch (err) {
    formError.value = getErrorMessage(err, '儲存失敗')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <UModal v-model:open="open" :title="editing ? '編輯景點' : '新增景點'">
    <template #body>
      <div class="space-y-4">
        <UFormField label="景點名稱" required>
          <UInput v-model="form.name" class="w-full" placeholder="例如：清水寺" />
        </UFormField>

        <UFormField label="網址代稱（slug）" :help="editing ? '會影響前台網址，改了舊網址就失效' : '留空會自動產生，中文名稱建議手動填英文'">
          <UInput v-model="form.slug" class="w-full" placeholder="kiyomizu-dera" />
        </UFormField>

        <UFormField label="所在地" help="可以選國家或城市。像富士山不屬於任何單一城市，就選國家">
          <USelect v-model="destinationSelect" :items="destinationOptions" class="w-full" />
        </UFormField>

        <UFormField label="介紹文" help="顯示在景點頁與目的地頁的景點卡片">
          <UTextarea v-model="form.description" :rows="4" class="w-full" />
        </UFormField>

        <UFormField label="地址">
          <UInput v-model="form.address" class="w-full" />
        </UFormField>

        <div class="grid grid-cols-2 gap-3">
          <UFormField label="緯度" help="填了就會出現地圖連結">
            <UInput v-model="form.lat" class="w-full" placeholder="34.9949" />
          </UFormField>
          <UFormField label="經度">
            <UInput v-model="form.lng" class="w-full" placeholder="135.7850" />
          </UFormField>
        </div>

        <UFormField v-if="editing" label="封面圖">
          <AdminCoverPicker v-model="form.coverMediaId" :library="library" />
        </UFormField>

        <p v-if="formError" class="text-sm text-red-600">
          {{ formError }}
        </p>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="soft" :disabled="saving" @click="open = false">
          取消
        </UButton>
        <UButton color="primary" :loading="saving" @click="submit">
          {{ editing ? '儲存' : '新增' }}
        </UButton>
      </div>
    </template>
  </UModal>
</template>
