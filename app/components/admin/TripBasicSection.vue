<script setup lang="ts">
import { TRIP_BADGES } from '#shared/utils/trip-badges.js'

const title = defineModel<string>('title', { required: true })
const summary = defineModel<string>('summary', { required: true })
const days = defineModel<number>('days', { required: true })
const badge = defineModel<string>('badge', { required: true })

// badge 用空字串代表「不顯示」，送出後由後端轉成 null。
// 但 Reka UI 的 Select 不接受空字串當選項值（空字串被保留用來清除選取），
// 所以下拉選單另外用 NO_BADGE 這個哨兵值，透過 computed 對應回空字串。
const NO_BADGE = 'none'

const badgeOptions = [
  { label: '不顯示', value: NO_BADGE },
  ...TRIP_BADGES.map(b => ({ label: b, value: b }))
]

const badgeSelect = computed({
  get: () => badge.value || NO_BADGE,
  set: (value: string) => { badge.value = value === NO_BADGE ? '' : value }
})
</script>

<template>
  <section id="stage-basic" class="scroll-mt-28 space-y-5 rounded-2xl border border-gray-100 bg-white p-5 shadow-sm sm:p-6">
    <h2 class="text-lg font-semibold text-gray-900">
      ① 基本資料
    </h2>

    <UFormField label="行程標題" required>
      <UInput v-model="title" class="w-full" />
    </UFormField>

    <UFormField label="簡介（顯示於行程列表卡片，不會顯示在行程詳情頁）">
      <UTextarea v-model="summary" :rows="2" class="w-full" />
    </UFormField>

    <div class="flex flex-col gap-4 sm:flex-row sm:gap-6">
      <UFormField label="天數" help="行程產品本身的天數，不是從梯次日期算出來的">
        <UInput v-model.number="days" type="number" min="1" class="w-32" />
      </UFormField>
      <UFormField label="狀態標籤" help="顯示在行程標題旁">
        <USelect v-model="badgeSelect" :items="badgeOptions" class="w-full sm:w-48" />
      </UFormField>
    </div>
  </section>
</template>
