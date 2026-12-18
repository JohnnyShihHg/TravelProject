import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { dirname, extname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const HOOK_KEY = Symbol.for('travelproject.server-loader.registered')
const EXTENSIONS = ['.ts', '.mts', '.tsx', '.js', '.mjs', '/index.ts', '/index.js', '/index.mjs']

function resolveCandidate(basePath) {
  if (extname(basePath) && existsSync(basePath)) return basePath
  for (const ext of EXTENSIONS) {
    const candidate = `${basePath}${ext}`
    if (existsSync(candidate)) return candidate
  }
  if (existsSync(basePath)) return basePath
  return null
}

export function stubH3Globals() {
  const g = globalThis
  g.createError ??= (input) => {
    if (typeof input === 'string') return Object.assign(new Error(input), { statusCode: 500, statusMessage: input })
    const message = input?.statusMessage || input?.message || 'Error'
    return Object.assign(new Error(message), {
      statusCode: input?.statusCode ?? 500,
      statusMessage: input?.statusMessage ?? message,
      data: input?.data
    })
  }
  g.defineEventHandler ??= handler => handler
  g.defineNitroPlugin ??= plugin => plugin
  g.getRouterParam ??= (event, name) => event?.context?.params?.[name]
  g.readBody ??= async event => event?.body
  g.getQuery ??= event => event?.query ?? {}
  g.setResponseHeader ??= (event, name, value) => {
    if (event) {
      event._headers ??= {}
      event._headers[name.toLowerCase()] = value
    }
  }
  g.getRequestHeader ??= (event, name) => event?.headers?.[name.toLowerCase()]
}

export function registerServerLoader() {
  stubH3Globals()
  if (globalThis[HOOK_KEY]) return
  globalThis[HOOK_KEY] = true

  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith('#shared/')) {
        const target = resolveCandidate(resolve(REPO_ROOT, 'shared', specifier.slice('#shared/'.length)))
        if (target) return nextResolve(pathToFileURL(target).href, context)
      }
      if (specifier.startsWith('~/')) {
        const target = resolveCandidate(resolve(REPO_ROOT, 'app', specifier.slice(2)))
        if (target) return nextResolve(pathToFileURL(target).href, context)
      }
      if (
        (specifier.startsWith('./') || specifier.startsWith('../'))
        && context.parentURL?.startsWith('file://')
        && !context.parentURL.includes('/node_modules/')
      ) {
        const parentDir = dirname(fileURLToPath(context.parentURL))
        const target = resolveCandidate(resolve(parentDir, specifier))
        if (target) return nextResolve(pathToFileURL(target).href, context)
      }
      return nextResolve(specifier, context)
    }
  })
}

export function importServerModule(relativePath) {
  registerServerLoader()
  return import(pathToFileURL(resolve(REPO_ROOT, relativePath)).href)
}

registerServerLoader()
