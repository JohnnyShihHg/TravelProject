<script setup lang="ts">
const props = defineProps<{
  title: string
  summary: string
  slug: string
  coverImageUrl: string | null
}>()

const seoTitle = defineModel<string>('seoTitle', { required: true })
const seoDescription = defineModel<string>('seoDescription', { required: true })

// 搜尋結果預覽：跟前台 usePageSeo 的推導規則一致，留空就回退用標題／簡介
const seoPreview = computed(() => ({
  title: `${seoTitle.value || props.title}｜無穹旅行社`,
  description: toMetaDescription(seoDescription.value || props.summary),
  url: `${useRuntimeConfig().public.siteUrl.replace(/^https?:\/\//, '')} › trips › ${props.slug}`
}))
</script>

<template>
  <section id="stage-seo" class="scroll-mt-28 space-y-5 rounded-2xl border border-gray-100 bg-white p-5 shadow-sm sm:p-6">
    <div>
      <h2 class="text-lg font-semibold text-gray-900">
        ⑥ SEO
      </h2>
      <p class="mt-1 text-xs text-gray-400">
        兩個欄位都可以留空 —— 留空時會自動使用上方的行程標題與簡介。只有想在搜尋結果顯示不一樣的文字時才需要填。
      </p>
    </div>

    <UFormField label="SEO 標題" help="留空就用行程標題">
      <UInput v-model="seoTitle" :placeholder="title" class="w-full" />
    </UFormField>

    <UFormField label="SEO 描述" help="留空就用行程簡介。建議 155 字以內，超過會被搜尋結果截斷">
      <UTextarea v-model="seoDescription" :rows="2" :placeholder="summary" class="w-full" />
    </UFormField>

    <div>
      <p class="text-xs font-medium text-gray-500">
        Google 搜尋結果預覽
      </p>
      <div class="mt-2 rounded-lg border border-gray-200 p-4">
        <p class="truncate text-xs text-gray-500">
          {{ seoPreview.url }}
        </p>
        <p class="mt-1 truncate text-base text-blue-800">
          {{ seoPreview.title }}
        </p>
        <p class="mt-1 line-clamp-2 text-sm text-gray-600">
          {{ seoPreview.description }}
        </p>
      </div>
      <p v-if="!coverImageUrl" class="mt-2 text-xs text-amber-600">
        這個行程還沒有封面照片，分享到 LINE／Facebook 時不會有預覽圖。
      </p>
    </div>
  </section>
</template>
