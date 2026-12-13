import { eq } from 'drizzle-orm'
import { getDB } from '../../../../utils/db'
import { media } from '../../../../database/schema'
import { cropStoredImage, type CropBox } from '../../../../utils/media'

/**
 * 從媒體庫的一張圖裁出一塊，存成新圖片並回傳（原圖保留）。
 * body：{ x, y, width, height }，都是 0–1 的比例，左上角是 (0,0)。
 */
export default defineEventHandler(async (event) => {
  const id = Number(getRouterParam(event, 'id'))
  if (!Number.isInteger(id) || id <= 0) throw createError({ statusCode: 400, statusMessage: '圖片 id 不正確' })

  const body = await readBody<Partial<CropBox>>(event)
  const box = {
    x: Number(body?.x),
    y: Number(body?.y),
    width: Number(body?.width),
    height: Number(body?.height)
  }
  const valid = Object.values(box).every(n => Number.isFinite(n) && n >= 0 && n <= 1)
    && box.width > 0 && box.height > 0 && box.x + box.width <= 1.001 && box.y + box.height <= 1.001
  if (!valid) {
    throw createError({ statusCode: 400, statusMessage: '裁切範圍要用 0–1 的比例：x、y 是左上角，width、height 是寬高，而且不能超出圖片' })
  }

  const db = getDB(event)
  const source = await db.select().from(media).where(eq(media.id, id)).get()
  if (!source) throw createError({ statusCode: 404, statusMessage: `圖片 #${id} 不存在` })

  const cropped = await cropStoredImage(event, source.r2Key, box)
  const row = await db.insert(media).values({ r2Key: cropped.key, url: cropped.url }).returning().get()
  return { ...row, width: cropped.width, height: cropped.height, sourceMediaId: id }
})
