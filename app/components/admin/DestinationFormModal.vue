<script setup lang="ts">
import type { AdminDestination, MediaLibraryItem } from '~/types/trip'
import { getErrorMessage } from '~/utils/error'

const open = defineModel<boolean>('open', { required: true })

const props = defineProps<{
  editing: AdminDestination | null
  createType: 'country' | 'city'
  createParentId: number | null
  countries: AdminDestination[]
  library: MediaLibraryItem[]
}>()

const emit = defineEmits<{ saved: [] }>()

const saving = ref(false)
const formError = ref('')

const form = reactive({
  name: '',
  slug: '',
  type: 'country' as 'country' | 'city',
  parentId: null as number | null,
  isDomestic: false,
  description: '',
  coverMediaId: null as number | null,
  rank: 0
})

watch(open, (isOpen) => {
  if (!isOpen) return
  formError.value = ''
  if (props.editing) {
    const d = props.editing
    Object.assign(form, {
      name: d.name,
      slug: d.slug,
      type: d.type,
      parentId: d.parentId,
      isDomestic: d.isDomestic,
      description: d.description ?? '',
      coverMediaId: d.coverMediaId,
      rank: d.rank
    })
  } else {
    Object.assign(form, {
      name: '',
      slug: '',
      type: props.createType,
      parentId: props.createParentId,
      isDomestic: false,
      description: '',
      coverMediaId: null,
      rank: 0
    })
  }
})

// 選項值一律用字串：Reka UI 的 Select 對空字串／null 會直接拋錯，
// 統一成字串最不容易再踩到（送出前轉回數字）。
const parentOptions = computed(() => props.countries.map(c => ({ label: c.name, value: String(c.id) })))

const parentSelect = computed({
  get: () => (form.parentId === null ? undefined : String(form.parentId)),
  set: (value: string | undefined) => { form.parentId = value ? Number(value) : null }
})

async function submit() {
  saving.value = true
  formError.value = ''
  try {
    if (props.editing) {
      // type 不開放修改：國家改成城市會讓底下的城市與行程關聯失去意義
      await $fetch(`/api/admin/destinations/${props.editing.id}`, {
        method: 'PATCH',
        body: {
          name: form.name,
          slug: form.slug,
          ...(form.type === 'city' ? { parentId: form.parentId } : {}),
          ...(form.type === 'country' ? { isDomestic: form.isDomestic } : {}),
          description: form.description,
          coverMediaId: form.coverMediaId,
          rank: form.rank
        }
      })
    } else {
      await $fetch('/api/admin/destinations', {
        method: 'POST',
        body: {
          name: form.name,
          slug: form.slug || undefined,
          type: form.type,
          parentId: form.parentId,
          isDomestic: form.isDomestic,
          description: form.description,
          rank: form.rank
        }
      })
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
  <UModal v-model:open="open" :title="editing ? `編輯${form.type === 'country' ? '國家' : '城市'}` : `新增${form.type === 'country' ? '國家' : '城市'}`">
    <template #body>
      <div class="space-y-4">
        <UFormField label="名稱" required>
          <UInput v-model="form.name" class="w-full" placeholder="例如：日本" />
        </UFormField>

        <UFormField label="網址代稱（slug）" :help="editing ? '會影響前台網址，改了舊網址就失效' : '留空會自動產生，中文名稱建議手動填英文'">
          <UInput v-model="form.slug" class="w-full" placeholder="japan" />
        </UFormField>

        <UFormField v-if="form.type === 'city'" label="所屬國家" required>
          <USelect v-model="parentSelect" :items="parentOptions" class="w-full" />
        </UFormField>

        <UFormField v-if="form.type === 'country'" label="國內線" help="打開代表這個國家的行程算國內線，底下的城市自動跟著">
          <USwitch v-model="form.isDomestic" />
        </UFormField>

        <UFormField label="介紹文" help="顯示在目的地頁。留空的話頁面會很單薄，對搜尋排名不利">
          <UTextarea v-model="form.description" :rows="4" class="w-full" />
        </UFormField>

        <UFormField v-if="editing" label="封面圖">
          <AdminCoverPicker v-model="form.coverMediaId" :library="library" />
        </UFormField>

        <UFormField label="置頂順序" help="0＝不置頂。填 1、2、3… 會排在最前面（1 最前），頁尾的熱門目的地也照這個順序">
          <UInput v-model.number="form.rank" type="number" class="w-24" />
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
