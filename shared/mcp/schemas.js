import { isValidIsoDate } from '../utils/date.js'

/**
 * 建立共用的 Zod schema（由呼叫端注入 zod，不直接 import npm 套件）。
 *
 * @param {typeof import('zod').z} z
 */
export function createSchemas(z) {
  const meals = z.object({
    breakfast: z.string().optional(),
    lunch: z.string().optional(),
    dinner: z.string().optional()
  })

  const flightLeg = z.object({
    label: z.string().describe('去程／回程'),
    date: z.string().describe('YYYY-MM-DD'),
    airline: z.string().describe('航空公司與航班，例如「長榮航空 BR383」'),
    fromCode: z.string().optional().describe('IATA 代碼，例如 TPE'),
    fromName: z.string().optional(),
    toCode: z.string().optional(),
    toName: z.string().optional(),
    departTime: z.string().optional().describe('HH:mm'),
    arriveTime: z.string().optional().describe('HH:mm'),
    duration: z.string().optional().describe('例如「2小時55分」')
  })

  const placeRef = z.union([z.number().int().positive(), z.string().min(1)])
    .describe('既有的用數字 id；這次新建的用 newDestinations／newSpots 裡的 ref')

  const block = z.discriminatedUnion('type', [
    z.object({ type: z.literal('highlights'), html: z.string().describe('行程總覽與特色 HTML') }),
    z.object({ type: z.literal('richtext'), html: z.string().describe('一般說明 HTML，例如費用說明') }),
    z.object({ type: z.literal('flight'), legs: z.array(flightLeg).min(1) }),
    z.object({
      type: z.literal('daily_itinerary'),
      items: z.array(z.discriminatedUnion('kind', [
        z.object({
          kind: z.literal('day'),
          day: z.number().int().positive(),
          title: z.string().describe('當天路線，例如「峴港 → 會安古鎮」'),
          html: z.string().describe('預設給空字串。只放這一團專屬的資訊 HTML（注意事項、小費、車程、含不含門票、贈品、退費規定）；景點介紹放在對應景點的 description，不要寫在這裡'),
          spotIds: z.array(placeRef).optional().describe('當天依路線順序造訪的所有景點（既有填數字 id，新建填 newSpots 的 ref），前台會自動顯示景點路線、照片與完整介紹'),
          meals: meals.optional(),
          hotel: z.string().optional()
        }),
        z.object({
          kind: z.literal('spotCard'),
          spotId: placeRef,
          caption: z.string().optional(),
          imageMediaId: z.number().int().positive().optional()
        })
      ])).min(1)
    })
  ])

  const dateStr = z.string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, '格式必須是 YYYY-MM-DD')
    .refine(isValidIsoDate, '無效的日期')

  const batchFields = {
    departureDate: dateStr.optional(),
    returnDate: dateStr.optional(),
    flightInfo: z.string().optional(),
    meetingPoint: z.string().optional(),
    priceInfo: z.string().optional().describe('給人看的價格文字'),
    priceFrom: z.number().int().positive().optional().describe('純數字團費，例如 39900'),
    groupSize: z.number().int().positive().optional().describe('成團人數')
  }

  const destFields = {
    name: z.string().optional(),
    slug: z.string().optional().describe('英文網址代稱'),
    description: z.string().optional(),
    coverMediaId: z.number().int().positive().optional()
  }

  const spotFields = {
    name: z.string().optional(),
    slug: z.string().optional().describe('英文網址代稱'),
    destinationId: z.number().int().positive().optional().describe('所在地點，盡量用城市'),
    description: z.string().optional().describe('完整的景點介紹（保留 PDF 原文細節與特色，不要過度濃縮；可分段換行）'),
    address: z.string().optional(),
    coverMediaId: z.number().int().positive().optional()
  }

  return { meals, flightLeg, placeRef, block, dateStr, batchFields, destFields, spotFields }
}
