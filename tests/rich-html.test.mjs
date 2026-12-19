import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { prepareRichHtml } from '../shared/utils/rich-html.ts'

const galleries = html => html.match(/<span class="prose-gallery"/g)?.length ?? 0

describe('shared/utils/rich-html.ts', () => {
  it('groups consecutive images into one gallery', () => {
    const out = prepareRichHtml('<p>飯店</p><img src="https://a.test/1.jpg" alt="一" />\n<img src="https://a.test/2.jpg" alt="二" /><p>後文</p>')
    assert.equal(out, '<p>飯店</p><span class="prose-gallery" data-count="2"><img src="https://a.test/1.jpg" alt="一" /><img src="https://a.test/2.jpg" alt="二" /></span><p>後文</p>')
  })

  it('groups images wrapped in their own paragraphs, separately or together', () => {
    const a = '<img src="https://a.test/1.jpg" />'
    assert.equal(prepareRichHtml(`<p>${a}</p><p>${a}</p><p>${a}</p>`), `<span class="prose-gallery" data-count="3">${a}${a}${a}</span>`)
    assert.equal(prepareRichHtml(`<p>${a}${a}</p>`), `<span class="prose-gallery" data-count="2">${a}${a}</span>`)
  })

  it('leaves single images and images separated by text alone, and keeps tags balanced', () => {
    const a = '<img src="https://a.test/1.jpg" />'
    assert.equal(prepareRichHtml(`${a}<p>中間</p>${a}`), `${a}<p>中間</p>${a}`)
    assert.equal(prepareRichHtml(`<p>${a}</p>`), `<p>${a}</p>`)
    const mixed = prepareRichHtml(`<p>文字${a}${a}</p>`)
    assert.equal(galleries(mixed), 1)
    assert.ok(mixed.startsWith('<p>文字<span') && mixed.endsWith('</span></p>'))
  })

  it('adds srcset only to managed media and handles empty input', () => {
    const out = prepareRichHtml('<img src="/media/uploads/x.webp" alt="圖" />')
    assert.match(out, /srcset="\/media\/uploads\/x\.webp\?w=400 400w, /)
    assert.match(out, / src="\/media\/uploads\/x\.webp"/)
    assert.equal(prepareRichHtml(undefined), '')
  })
})
