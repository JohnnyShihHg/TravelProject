import { eq } from 'drizzle-orm'
import { getDB } from '../../../utils/db'
import { defineAuditedHandler } from '../../../utils/audit'
import { tags } from '../../../database/schema'
import { slugify, fallbackSlug, ensureUniqueSlug } from '../../../utils/slug'
import { assertValidSlug } from '../../../utils/request'

interface CreateTagBody {
  name: string
  /** 可省略：沒給就從名稱自動產生 */
  slug?: string
}

export default defineAuditedHandler(() => ({ tables: { tags: 'all' } }), async (event) => {
  const body = (await readBody<CreateTagBody>(event)) ?? ({} as CreateTagBody)
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  if (!name) throw createError({ statusCode: 400, statusMessage: '請填寫標籤名稱' })
  if (body.slug !== undefined && typeof body.slug !== 'string') {
    throw createError({ statusCode: 400, statusMessage: 'slug 格式不正確' })
  }

  const db = getDB(event)
  const existing = await db.select().from(tags).where(eq(tags.name, name)).get()
  if (existing) return existing

  // 中文名稱 slugify 後會是空字串，改用可辨識的暫時 slug（之後可在後台改）
  const manualSlug = body.slug?.trim()
  const baseSlug = manualSlug ? assertValidSlug(manualSlug, 'slug') : (slugify(name) || fallbackSlug('tag'))
  const slug = await ensureUniqueSlug(
    baseSlug,
    async s => !!(await db.select({ id: tags.id }).from(tags).where(eq(tags.slug, s)).get())
  )
  return db.insert(tags).values({ name, slug }).returning().get()
})
