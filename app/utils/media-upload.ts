import type { MediaLibraryItem } from '~/types/trip'
import { resizeImageForUpload, type ResizeResult } from '~/utils/image-upload'

export interface UploadMediaResult {
  media: MediaLibraryItem
  resize: ResizeResult
}

/**
 * 先在瀏覽器將圖片縮至 MAX_IMAGE_EDGE（避免原檔過大超過 Worker 記憶體上限），
 * 再包裝成 FormData 上傳至 `/api/admin/media`。
 */
export async function uploadResizedMedia(
  file: File,
  extraFields?: Record<string, string | number | boolean | null | undefined>
): Promise<UploadMediaResult> {
  const resize = await resizeImageForUpload(file)
  const form = new FormData()
  const filename = resize.file instanceof File ? resize.file.name : file.name
  form.append('file', resize.file, filename)

  if (extraFields) {
    for (const [key, value] of Object.entries(extraFields)) {
      if (value !== undefined && value !== null) {
        form.append(key, String(value))
      }
    }
  }

  const media = await $fetch<MediaLibraryItem>('/api/admin/media', {
    method: 'POST',
    body: form
  })

  return { media, resize }
}
