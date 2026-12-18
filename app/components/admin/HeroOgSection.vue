<script setup lang="ts">
import { OG_ASPECT_RATIO, OG_IMAGE_WIDTH } from '#shared/utils/image-sizes'
import { uploadResizedMedia } from '~/utils/media-upload'
import { getErrorMessage } from '~/utils/error'

const ogImage = defineModel<{ id: number, url: string } | null>({ required: true })

const emit = defineEmits<{
  uploaded: []
  error: [message: string]
}>()

const ogFileInput = ref<HTMLInputElement | null>(null)
const ogPendingFile = ref<File | null>(null)
const ogUploading = ref(false)

function pickOgFile() {
  ogFileInput.value?.click()
}

function onOgFileSelected(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0]
  if (file) ogPendingFile.value = file
  if (ogFileInput.value) ogFileInput.value.value = ''
}

async function onOgCropped(file: File) {
  ogPendingFile.value = null
  emit('error', '')
  ogUploading.value = true
  try {
    const { media: created } = await uploadResizedMedia(file)
    emit('uploaded')
    ogImage.value = { id: created.id, url: created.url }
  } catch (err) {
    emit('error', getErrorMessage(err, '上傳失敗'))
  } finally {
    ogUploading.value = false
  }
}
</script>

<template>
  <div>
    <div class="flex items-center justify-between gap-3">
      <h2 class="text-sm font-semibold text-gray-900">
        分享圖（LINE／Facebook）
      </h2>
      <div class="flex gap-2">
        <UButton
          v-if="ogImage"
          size="sm"
          color="neutral"
          variant="ghost"
          icon="i-lucide-trash-2"
          @click="ogImage = null"
        >
          改用第一張 hero
        </UButton>
        <UButton
          size="sm"
          color="primary"
          variant="soft"
          icon="i-lucide-crop"
          :loading="ogUploading"
          @click="pickOgFile"
        >
          {{ ogImage ? '換一張' : '上傳並裁切' }}
        </UButton>
      </div>
    </div>
    <input
      ref="ogFileInput"
      type="file"
      accept="image/*,.heic,.heif"
      class="hidden"
      @change="onOgFileSelected"
    >

    <div v-if="ogImage" class="mt-3 overflow-hidden rounded-lg border border-gray-200">
      <img :src="ogImage.url" alt="" class="w-full" style="aspect-ratio: 1200/630; object-fit: cover">
    </div>
    <p v-else class="mt-3 rounded-lg border border-dashed border-gray-200 p-6 text-center text-xs text-gray-400">
      還沒有指定分享圖，目前會自動用首頁第一張 hero 圖裁成 1200×630。
    </p>
    <p class="mt-2 text-xs text-gray-400">
      別人把首頁貼到 LINE 或 Facebook 時顯示的預覽圖，尺寸固定 1200×630。
    </p>

    <AdminImageCropDialog
      :file="ogPendingFile"
      :aspect="OG_ASPECT_RATIO"
      :output-width="OG_IMAGE_WIDTH"
      title="裁切分享圖"
      hint="這一塊會是別人在 LINE／Facebook 看到的預覽圖。"
      @cropped="onOgCropped"
      @cancel="ogPendingFile = null"
    />
  </div>
</template>
