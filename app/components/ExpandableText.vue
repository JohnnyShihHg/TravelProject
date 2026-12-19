<script setup lang="ts">
/**
 * 介紹文字預設只露出固定行數，超出的部分收起來，右下角用「… 展開」打開。
 * 全文一直都在 HTML 裡（搜尋引擎讀得到），列印與 PDF 一律完整顯示。
 */
const props = withDefaults(defineProps<{ text: string, lines?: number, label?: string }>(), { lines: 4, label: '' })

const textId = useId()
const root = ref<HTMLElement>()
const body = ref<HTMLElement>()
const expanded = ref(false)
const overflowing = ref(false)

// 同樣的字數在手機會多折好幾行，所以要看實際排出來的高度，不能用字數判斷。
// 展開後高度就是全文高度，量不出有沒有超出，維持原本的結果讓「收合」留著。
function measure() {
  if (!body.value || expanded.value) return
  overflowing.value = body.value.scrollHeight > body.value.clientHeight + 1
}

let observer: ResizeObserver | undefined
onMounted(() => {
  measure()
  observer = new ResizeObserver(measure)
  if (body.value) observer.observe(body.value)
})
onBeforeUnmount(() => observer?.disconnect())
watch(() => props.text, () => nextTick(measure))

async function toggle() {
  expanded.value = !expanded.value
  if (expanded.value) return
  await nextTick()
  measure()
  // 收合長文後，卡片開頭可能已經捲出畫面上方，帶回來才不會迷路
  if (root.value && root.value.getBoundingClientRect().top < 0) root.value.scrollIntoView({ block: 'start' })
}
</script>

<template>
  <div ref="root" class="relative scroll-mt-28">
    <p
      :id="textId"
      ref="body"
      class="whitespace-pre-line"
      :class="[{ 'expandable-text-clamped': !expanded }, { 'expandable-text-faded': !expanded && overflowing }]"
      :style="{ '--lines': lines }"
    >
      {{ text }}
    </p>
    <div
      v-if="overflowing"
      class="flex justify-end print:hidden"
      :class="expanded ? 'mt-1' : 'absolute bottom-0 right-0'"
    >
      <!-- before: 把點擊範圍往外撐大，手機比較好按 -->
      <button
        type="button"
        class="relative inline-flex cursor-pointer items-center gap-0.5 font-medium text-primary before:absolute before:-inset-x-3 before:-inset-y-2.5 hover:underline"
        :aria-expanded="expanded"
        :aria-controls="textId"
        :aria-label="`${expanded ? '收合' : '展開'}${label}介紹`"
        @click="toggle"
      >
        {{ expanded ? '收合' : '… 展開' }}
        <UIcon :name="expanded ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'" class="size-4" />
      </button>
    </div>
  </div>
</template>

<style scoped>
/* 只在螢幕上收合；列印與 PDF 不套用，介紹一律完整 */
@media screen {
  .expandable-text-clamped {
    max-height: calc(var(--lines) * 1lh);
    overflow: hidden;
  }

  /* 最後一行的右端淡出，讓位給「… 展開」。用遮罩而不是蓋一塊底色，卡片換底色也不會露餡 */
  .expandable-text-faded {
    mask-image: linear-gradient(#000, #000), linear-gradient(to right, #000 calc(100% - 7.5rem), transparent calc(100% - 5rem));
    mask-size: 100% calc(100% - 1lh), 100% 1lh;
    mask-position: top, bottom;
    mask-repeat: no-repeat;
  }
}
</style>
