import type { H3Event } from 'h3'
import type { D1Database, R2Bucket, ImagesBinding } from '@cloudflare/workers-types'
import type { BrowserWorker } from '@cloudflare/puppeteer'

export interface CloudflareBindings {
  DB?: D1Database
  MEDIA?: R2Bucket
  IMAGES?: ImagesBinding
  BROWSER?: BrowserWorker
}

interface CloudflareEventContext {
  context?: { cloudflare?: { env?: CloudflareBindings } }
}

export function getCloudflareBindings(event?: H3Event): CloudflareBindings | undefined {
  return (event as unknown as CloudflareEventContext | undefined)?.context?.cloudflare?.env
}
