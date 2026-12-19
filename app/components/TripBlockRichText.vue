<script setup lang="ts">
import type { RichTextBlockData } from '~/types/trip'
import { prepareRichHtml } from '#shared/utils/rich-html'

defineProps<{ data: RichTextBlockData }>()
</script>

<template>
  <!-- eslint-disable-next-line vue/no-v-html -->
  <div class="prose prose-base max-w-none" v-html="prepareRichHtml(data.html)" />
</template>
