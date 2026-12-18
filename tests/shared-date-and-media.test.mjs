import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { taiwanNowParts, todayInTaiwan, isValidIsoDate } from '../shared/utils/date.js'
import { MAX_IMAGE_EDGE, MAX_UPLOAD_BYTES } from '../shared/utils/media-constants.js'

describe('shared/utils/date.js', () => {
  it('computes UTC+8 date parts across month and year boundaries', () => {
    assert.deepEqual(
      taiwanNowParts(Date.parse('2026-03-31T16:30:00Z')),
      { year: 2026, month: 4, day: 1, iso: '2026-04-01' }
    )
    assert.deepEqual(
      taiwanNowParts(Date.parse('2026-12-31T16:00:00Z')),
      { year: 2027, month: 1, day: 1, iso: '2027-01-01' }
    )
    assert.deepEqual(
      taiwanNowParts(Date.parse('2026-05-01T15:59:59Z')),
      { year: 2026, month: 5, day: 1, iso: '2026-05-01' }
    )
    assert.equal(todayInTaiwan(Date.parse('2026-03-31T16:00:00Z')), '2026-04-01')
  })

  it('validates real calendar ISO dates', () => {
    for (const valid of ['2024-02-29', '2026-02-28', '2026-01-01', '2026-12-31']) {
      assert.equal(isValidIsoDate(valid), true, `expected ${valid} to be valid`)
    }
    for (const invalid of ['2026-02-31', '2026-02-29', '2026-04-31', '2026-13-01', '2026-00-10', '2026-01-00', '2026/01/01', '', null, 20260101]) {
      assert.equal(isValidIsoDate(invalid), false, `expected ${String(invalid)} to be invalid`)
    }
  })
})

describe('shared/utils/media-constants.js', () => {
  it('exposes expected image edge and upload size limits', () => {
    assert.equal(MAX_IMAGE_EDGE, 1600)
    assert.equal(MAX_UPLOAD_BYTES, 5 * 1024 * 1024)
  })
})
