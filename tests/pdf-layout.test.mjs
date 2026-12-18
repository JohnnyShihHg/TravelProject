import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as layout from '../shared/pdf/layout.js'
import * as orientation from '../shared/pdf/image-orientation.js'

describe('shared/pdf/image-orientation.js & shared/pdf/layout.js', () => {
  it('re-exports image-orientation helpers from layout.js', () => {
    assert.equal(layout.sha256Hex, orientation.sha256Hex)
    assert.equal(layout.toRgba, orientation.toRgba)
    assert.equal(layout.orientationFromCtm, orientation.orientationFromCtm)
    assert.equal(layout.orientedCanvas, orientation.orientedCanvas)
    assert.equal(layout.MIN_IMAGE_EDGE, 300)
  })

  it('computes SHA-256 hex digest', async () => {
    const hash = await orientation.sha256Hex(new TextEncoder().encode('abc'))
    assert.equal(hash, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })

  it('derives orientation and canvas transform from PDF CTM', () => {
    assert.deepEqual(orientation.orientationFromCtm([1, 0, 0, 1]), { swap: false, sx: 1, sy: 1 })
    assert.deepEqual(orientation.orientationFromCtm([1, 0, 0, -1]), { swap: false, sx: 1, sy: -1 })
    assert.deepEqual(orientation.orientationFromCtm([0, 1, -1, 0]), { swap: true, sx: 1, sy: -1 })
    assert.deepEqual(orientation.orientationFromCtm([0, -1, 1, 0]), { swap: true, sx: -1, sy: 1 })

    assert.deepEqual(
      orientation.orientedCanvas({ swap: false, sx: 1, sy: 1 }, 100, 200),
      { width: 100, height: 200, matrix: [1, 0, 0, 1, 0, 0] }
    )
    assert.deepEqual(
      orientation.orientedCanvas({ swap: true, sx: -1, sy: 1 }, 100, 200),
      { width: 200, height: 100, matrix: [0, 1, -1, 0, 200, 0] }
    )
  })

  it('converts RGB, RGBA, and 1-bit grayscale pixels to RGBA', () => {
    const ImageKind = { GRAYSCALE_1BPP: 1, RGB_24BPP: 2, RGBA_32BPP: 3 }
    assert.equal(orientation.toRgba({ width: 1, height: 1 }, ImageKind), null)

    const rgba = orientation.toRgba({
      width: 1,
      height: 1,
      kind: ImageKind.RGBA_32BPP,
      data: new Uint8Array([10, 20, 30, 40])
    }, ImageKind)
    assert.deepEqual([...rgba], [10, 20, 30, 40])

    const rgb = orientation.toRgba({
      width: 1,
      height: 1,
      kind: ImageKind.RGB_24BPP,
      data: new Uint8Array([10, 20, 30])
    }, ImageKind)
    assert.deepEqual([...rgb], [10, 20, 30, 255])

    const gray = orientation.toRgba({
      width: 2,
      height: 1,
      kind: ImageKind.GRAYSCALE_1BPP,
      data: new Uint8Array([0b10000000])
    }, ImageKind)
    assert.deepEqual([...gray], [255, 255, 255, 255, 0, 0, 0, 255])
  })

  it('extracts reading-order text, deduplicates images, and strips repeated headers', async () => {
    const OPS = { save: 1, restore: 2, transform: 3, paintImageXObject: 4, paintImageXObjectRepeat: 5 }
    const largeImg = { width: 400, height: 300, data: new Uint8Array([1, 2, 3]) }
    const smallLogo = { width: 100, height: 100, data: new Uint8Array([9]) }

    const pages = [1, 2, 3].map(num => ({
      async getTextContent() {
        return {
          items: [
            { str: `Page ${num} of 3`, transform: [1, 0, 0, 12, 50, 780], height: 12 },
            { str: ['Day 1 Tokyo Arrival', 'Day 2 Kyoto Temples', 'Day 3 Osaka Food'][num - 1], transform: [1, 0, 0, 14, 50, 700], height: 14 }
          ]
        }
      },
      async getOperatorList() {
        return {
          fnArray: [OPS.save, OPS.transform, OPS.paintImageXObject, OPS.restore, OPS.paintImageXObject],
          argsArray: [
            [],
            [0, 300, -400, 0, 400, 350],
            ['img_photo'],
            [],
            ['img_logo']
          ]
        }
      },
      objs: {
        get(name, cb) {
          cb(name === 'img_photo' ? largeImg : smallLogo)
        }
      },
      commonObjs: { get: (_, cb) => cb(null) },
      cleanup() {}
    }))

    const fakePdfjs = {
      OPS,
      getDocument() {
        return {
          promise: Promise.resolve({
            numPages: pages.length,
            getPage: p => Promise.resolve(pages[p - 1])
          }),
          destroy: () => Promise.resolve()
        }
      }
    }

    const res = await layout.extractPdfLayout(fakePdfjs, new Uint8Array([1, 2, 3]), {
      encodeImage: async obj => ({ bytes: obj.data, mime: 'image/webp' })
    })

    assert.equal(res.pageCount, 3)
    assert.deepEqual(res.removedLines, ['Page # of #'])
    assert.equal(res.images.length, 1)
    assert.equal(res.images[0].width, 300)
    assert.equal(res.images[0].height, 400)
    assert.deepEqual(res.pages[0].items, [
      { type: 'text', text: 'Day 1 Tokyo Arrival' },
      { type: 'image', ref: 0 }
    ])
  })
})
