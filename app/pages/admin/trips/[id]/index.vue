<script setup lang="ts">
import type { TripDetail, TripTag } from '~/types/trip'
import type { Stage } from '~/components/admin/StageNav.vue'
import { getErrorMessage } from '~/utils/error'

definePageMeta({ layout: 'admin' })

const route = useRoute()
const router = useRouter()
const rawId = String(route.params.id ?? '')
const id = /^\d+$/.test(rawId) ? Number(rawId) : NaN
if (!Number.isSafeInteger(id) || id <= 0) {
  throw createError({ statusCode: 404, statusMessage: '找不到這個行程', fatal: true })
}

const { data: trip, error, refresh } = await useFetch<TripDetail>(`/api/admin/trips/${id}`)
if (error.value || !trip.value) {
  throw createError({
    statusCode: error.value?.statusCode ?? 404,
    statusMessage: getErrorMessage(error.value, '找不到這個行程'),
    fatal: true
  })
}

useHead({ title: () => `編輯：${trip.value?.title ?? ''}` })
const { data: allTags, refresh: refreshTags } = await useFetch<TripTag[]>('/api/tags')

const form = reactive({
  slug: '',
  title: '',
  summary: '',
  days: 1,
  tagNames: [] as string[],
  isFeatured: false,
  badge: '' as string,
  rank: 0,
  seoTitle: '',
  seoDescription: ''
})

// 地點是多選，但麵包屑只能有一條路徑，所以另外記哪一個是主要地點。
// 送出時把主要地點排在陣列第一個 —— API 就是用順序判斷的。
const selectedDestinationIds = ref<number[]>([])
const primaryDestinationId = ref<number | null>(null)
const selectedSpotIds = ref<number[]>([])

function syncFormFromTrip(t: TripDetail) {
  form.slug = t.slug
  form.title = t.title
  form.summary = t.summary
  form.days = t.days
  form.tagNames = t.tags.map(tag => tag.name)
  form.isFeatured = t.isFeatured
  form.badge = t.badge ?? ''
  form.rank = t.rank
  form.seoTitle = t.seoTitle ?? ''
  form.seoDescription = t.seoDescription ?? ''
  selectedDestinationIds.value = t.destinations.map(d => d.id)
  primaryDestinationId.value = t.primaryDestination?.id ?? null
  selectedSpotIds.value = t.spots.map(s => s.id)
}

// 僅在載入不同行程或明確 save() 後同步，避免新增梯次／掛載照片／儲存區塊觸發 refresh() 時洗掉未儲存編輯
watch(() => trip.value?.id, (newId, oldId) => {
  if (newId && newId !== oldId && trip.value) syncFormFromTrip(trip.value)
}, { immediate: true })

// 新增標籤
const newTagName = ref('')
const creatingTag = ref(false)
const tagError = ref('')
async function createTag() {
  const name = newTagName.value.trim()
  if (!name) return
  tagError.value = ''
  creatingTag.value = true
  try {
    const tag = await $fetch<TripTag>('/api/admin/tags', { method: 'POST', body: { name } })
    await refreshTags()
    if (!form.tagNames.includes(tag.name)) form.tagNames.push(tag.name)
    newTagName.value = ''
  } catch (err) {
    tagError.value = getErrorMessage(err, '新增標籤失敗')
  } finally {
    creatingTag.value = false
  }
}

// slug 預設唯讀顯示，改網址會讓舊連結失效，不該像改標題那樣隨手可動
const editingSlug = ref(false)
const saving = ref(false)
const saved = ref(false)
const saveError = ref('')

async function save() {
  saving.value = true
  saved.value = false
  saveError.value = ''
  try {
    const primary = primaryDestinationId.value
    const destinationIds = primary !== null
      ? [primary, ...selectedDestinationIds.value.filter(d => d !== primary)]
      : [...selectedDestinationIds.value]

    await $fetch(`/api/admin/trips/${id}`, {
      method: 'PATCH',
      body: { ...form, destinationIds, spotIds: [...selectedSpotIds.value] }
    })
    saved.value = true
    editingSlug.value = false
    await refresh()
    if (trip.value) syncFormFromTrip(trip.value)
    setTimeout(() => { saved.value = false }, 2500)
  } catch (err) {
    saveError.value = getErrorMessage(err, '儲存失敗')
  } finally {
    saving.value = false
  }
}

const togglingStatus = ref(false)
async function setEnabled(enabled: boolean) {
  saveError.value = ''
  togglingStatus.value = true
  try {
    await $fetch(`/api/admin/trips/${id}`, { method: 'PATCH', body: { status: enabled ? 'published' : 'draft' } })
    await refresh()
  } catch (err) {
    saveError.value = getErrorMessage(err, '更新發布狀態失敗')
  } finally {
    togglingStatus.value = false
  }
}

const deleting = ref(false)
const confirmDelete = ref(false)
const deleteError = ref('')
async function removeTrip() {
  deleteError.value = ''
  deleting.value = true
  try {
    await $fetch(`/api/admin/trips/${id}`, { method: 'DELETE' })
    await router.push('/admin/trips')
  } catch (err) {
    deleteError.value = getErrorMessage(err, '刪除行程失敗')
  } finally {
    deleting.value = false
  }
}

// 完成度只是提示，不會阻止儲存或發布
const stages = computed<Stage[]>(() => [
  { id: 'stage-basic', label: '基本資料', done: !!(form.title.trim() && form.summary.trim() && form.days > 0) },
  { id: 'stage-places', label: '地點景點', done: selectedDestinationIds.value.length > 0 },
  { id: 'stage-batches', label: '出團梯次', done: (trip.value?.batches.length ?? 0) > 0 },
  { id: 'stage-content', label: '行程內容', done: (trip.value?.blocks.length ?? 0) > 0 },
  { id: 'stage-photos', label: '照片', done: (trip.value?.images.length ?? 0) > 0 },
  { id: 'stage-seo', label: 'SEO', done: !!(trip.value?.coverImageUrl && (form.seoDescription || form.summary)) }
])
</script>

<template>
  <div v-if="trip" class="px-4 py-6 sm:px-6">
    <div class="mx-auto max-w-[1400px]">
      <div class="flex flex-wrap items-center gap-2 text-sm text-gray-500">
        <NuxtLink to="/admin/trips" class="hover:text-primary">
          行程
        </NuxtLink>
        <UIcon name="i-lucide-chevron-right" class="size-3.5 text-gray-300" />
        <span class="font-medium text-gray-900">{{ trip.title }}</span>
      </div>

      <AdminStageNav :stages="stages" class="mt-6" />

      <div class="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_300px] lg:items-start">
        <div class="min-w-0">
          <div class="space-y-6">
            <AdminTripBasicSection
              v-model:title="form.title"
              v-model:summary="form.summary"
              v-model:days="form.days"
              v-model:badge="form.badge"
            />

            <section id="stage-places" class="scroll-mt-28 space-y-5 rounded-2xl border border-gray-100 bg-white p-5 shadow-sm sm:p-6">
              <div>
                <h2 class="text-lg font-semibold text-gray-900">
                  ② 地點與景點
                </h2>
                <p class="mt-1 text-xs text-gray-400">
                  地點決定這個行程算國內線還是國外線，也決定前台麵包屑的路徑。景點掛上後，該景點頁會自動列出這個行程。
                </p>
              </div>

              <AdminPlacePicker
                v-model:destination-ids="selectedDestinationIds"
                v-model:primary-destination-id="primaryDestinationId"
                v-model:spot-ids="selectedSpotIds"
              />

              <UFormField label="主題標籤">
                <div class="flex flex-wrap gap-2">
                  <label
                    v-for="tag in allTags"
                    :key="tag.id"
                    class="flex cursor-pointer items-center gap-1 rounded-full border border-gray-200 px-3 py-1 text-xs"
                  >
                    <input v-model="form.tagNames" type="checkbox" :value="tag.name">
                    {{ tag.name }}
                  </label>
                </div>
                <div class="mt-3 flex flex-wrap items-center gap-2">
                  <UInput v-model="newTagName" size="xs" placeholder="新標籤名稱" class="w-full sm:w-40" @keyup.enter="createTag" />
                  <UButton size="xs" color="neutral" variant="soft" :loading="creatingTag" @click="createTag">
                    ＋新增標籤
                  </UButton>
                </div>
                <p v-if="tagError" class="mt-2 text-xs text-red-600">
                  {{ tagError }}
                </p>
              </UFormField>
            </section>

            <AdminTripBatchesSection :trip-id="id" :batches="trip.batches" @refresh="refresh" />

            <section id="stage-content" class="scroll-mt-28 rounded-2xl border border-gray-100 bg-white p-5 shadow-sm sm:p-6">
              <h2 class="text-lg font-semibold text-gray-900">
                ④ 行程內容
              </h2>
              <p class="mt-1 text-xs text-gray-400">
                內容由區塊組成（行程亮點、參考航班、每日行程…），每個區塊獨立編輯、獨立儲存；也可以另存為範本，在其他行程重複使用。
              </p>
              <div class="mt-3">
                <AdminContentBlockEditor :trip-id="id" :blocks="trip.blocks" @refresh="refresh" />
              </div>
            </section>

            <section id="stage-photos" class="scroll-mt-28 rounded-2xl border border-gray-100 bg-white p-5 shadow-sm sm:p-6">
              <h2 class="text-lg font-semibold text-gray-900">
                ⑤ 照片
              </h2>
              <div class="mt-3">
                <AdminMediaPicker
                  :trip-id="id"
                  :images="trip.images"
                  :default-destination-slug="trip.primaryDestination?.slug ?? null"
                  @refresh="refresh"
                />
              </div>
            </section>

            <AdminTripSeoSection
              v-model:seo-title="form.seoTitle"
              v-model:seo-description="form.seoDescription"
              :title="form.title"
              :summary="form.summary"
              :slug="trip.slug"
              :cover-image-url="trip.coverImageUrl"
            />
          </div>
        </div>

        <AdminTripSidebar
          v-model:is-featured="form.isFeatured"
          v-model:rank="form.rank"
          v-model:slug="form.slug"
          v-model:editing-slug="editingSlug"
          v-model:confirm-delete="confirmDelete"
          :trip="trip"
          :saving="saving"
          :saved="saved"
          :save-error="saveError"
          :toggling-status="togglingStatus"
          @save="save"
          @set-enabled="setEnabled"
        />
      </div>
    </div>

    <AdminConfirmDialog v-model:open="confirmDelete" title="刪除行程" :loading="deleting" @confirm="removeTrip">
      <p class="text-sm text-gray-600">
        確定要刪除「<span class="font-medium text-gray-900">{{ trip.title }}</span>」嗎？
        梯次、內容區塊與照片關聯都會一起移除，且無法復原。
      </p>
      <p v-if="deleteError" class="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">
        {{ deleteError }}
      </p>
    </AdminConfirmDialog>
  </div>
</template>
