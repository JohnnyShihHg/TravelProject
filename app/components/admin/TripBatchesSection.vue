<script setup lang="ts">
import type { TripBatch } from '~/types/trip'
import { getErrorMessage } from '~/utils/error'

const props = defineProps<{
  tripId: number
  batches: TripBatch[]
}>()

const emit = defineEmits<{ refresh: [] }>()

const newBatch = reactive({
  departureDate: '',
  returnDate: '',
  flightInfo: '',
  meetingPoint: '',
  priceInfo: '',
  priceFrom: undefined as number | undefined,
  groupSize: undefined as number | undefined
})
const addingBatch = ref(false)
const removingBatchId = ref<number | null>(null)
const batchError = ref('')

async function addBatch() {
  if (!newBatch.departureDate || !newBatch.returnDate) return
  batchError.value = ''
  addingBatch.value = true
  try {
    await $fetch(`/api/admin/trips/${props.tripId}/batches`, { method: 'POST', body: newBatch })
    Object.assign(newBatch, {
      departureDate: '',
      returnDate: '',
      flightInfo: '',
      meetingPoint: '',
      priceInfo: '',
      priceFrom: undefined,
      groupSize: undefined
    })
    emit('refresh')
  } catch (err) {
    batchError.value = getErrorMessage(err, '新增梯次失敗')
  } finally {
    addingBatch.value = false
  }
}

async function removeBatch(batch: TripBatch) {
  batchError.value = ''
  removingBatchId.value = batch.id
  try {
    await $fetch(`/api/admin/batches/${batch.id}`, { method: 'DELETE' })
    emit('refresh')
  } catch (err) {
    batchError.value = getErrorMessage(err, '刪除梯次失敗')
  } finally {
    removingBatchId.value = null
  }
}

// 跟前台 TripDetailView 的模板一致：主價格只由 priceFrom 產生
function formatPrice(n: number | null | undefined) {
  return n ? `NT$ ${n.toLocaleString('zh-TW')} 起` : ''
}
</script>

<template>
  <section id="stage-batches" class="scroll-mt-28 rounded-2xl border border-gray-100 bg-white p-5 shadow-sm sm:p-6">
    <h2 class="text-lg font-semibold text-gray-900">
      ③ 出團梯次
    </h2>

    <div v-if="batches.length" class="mt-3 space-y-2">
      <div
        v-for="batch in batches"
        :key="batch.id"
        class="flex flex-col gap-2 rounded-lg border border-gray-100 px-4 py-2 text-sm sm:flex-row sm:items-center sm:justify-between"
      >
        <div>
          <span class="font-medium text-gray-900">{{ batch.departureDate }} ～ {{ batch.returnDate }}</span>
          <span v-if="batch.priceFrom" class="ml-3 font-medium text-primary">{{ formatPrice(batch.priceFrom) }}</span>
          <span v-if="batch.priceInfo" class="ml-3 text-gray-500">{{ batch.priceInfo }}</span>
          <span v-if="batch.groupSize" class="ml-3 text-gray-500">成團人數 {{ batch.groupSize }}</span>
        </div>
        <UButton
          size="xs"
          color="error"
          variant="soft"
          class="self-start sm:self-auto"
          :loading="removingBatchId === batch.id"
          @click="removeBatch(batch)"
        >
          刪除
        </UButton>
      </div>
    </div>
    <p v-else class="mt-2 text-xs text-gray-400">
      尚無梯次
    </p>

    <p v-if="batchError" class="mt-3 text-xs text-red-600">
      {{ batchError }}
    </p>

    <div class="mt-4 grid grid-cols-1 gap-3 rounded-lg border border-dashed border-gray-200 p-4 sm:grid-cols-3">
      <UFormField label="出發日期">
        <UInput v-model="newBatch.departureDate" type="date" class="w-full" />
      </UFormField>
      <UFormField label="回程日期">
        <UInput v-model="newBatch.returnDate" type="date" class="w-full" />
      </UFormField>
      <UFormField label="成團人數">
        <UInput v-model.number="newBatch.groupSize" type="number" class="w-full" />
      </UFormField>
      <UFormField label="班機資訊">
        <UInput v-model="newBatch.flightInfo" class="w-full" />
      </UFormField>
      <UFormField label="集合地點">
        <UInput v-model="newBatch.meetingPoint" class="w-full" />
      </UFormField>
      <UFormField label="每人費用（新台幣）" help="只填數字。前台會顯示成 NT$ 42,900 起" class="sm:col-span-3 sm:max-w-xs">
        <UInput v-model.number="newBatch.priceFrom" type="number" placeholder="42900" class="w-full" />
        <p v-if="newBatch.priceFrom" class="mt-1 text-xs text-gray-400">
          前台顯示：{{ formatPrice(newBatch.priceFrom) }}
        </p>
      </UFormField>
      <UFormField label="費用備註（選填）" help="早鳥價、兩人成行這類補充說明。價格不要寫在這裡。" class="sm:col-span-3">
        <UInput v-model="newBatch.priceInfo" placeholder="例如：早鳥報名折 2,000" class="w-full" />
      </UFormField>
      <UButton class="sm:col-span-3" color="neutral" variant="soft" :loading="addingBatch" @click="addBatch">
        新增梯次
      </UButton>
    </div>
  </section>
</template>
