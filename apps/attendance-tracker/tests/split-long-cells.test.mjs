import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EXCEL_CELL_LIMIT, splitLongCells } from '../src/lib/splitLongCells.js'

const columns = [{ key: 'record' }, { key: 'change' }, { key: 'code' }]
const joined = (rows) => rows.map((r) => r.change.replace(/^\(part \d+ of \d+\) /, '')).join('')

test('rows that fit are left alone', () => {
  const rows = [{ record: 'a', change: 'x'.repeat(EXCEL_CELL_LIMIT), code: 1 }, { change: null }]
  assert.deepEqual(splitLongCells(rows, columns), rows)
})

test('a long change continues on more rows with nothing lost', () => {
  const change = Array.from({ length: 20000 }, (_, i) => `v${i}`).join(',')
  const out = splitLongCells([{ record: 'list', change, code: 7 }], columns)
  assert.ok(out.length > 1)
  assert.ok(out.every((r) => r.change.length <= EXCEL_CELL_LIMIT && r.record === 'list' && r.code === 7))
  assert.equal(joined(out), change)
})

test('a character stored as two halves is never cut in two', () => {
  for (const lead of ['', 'a']) {
    const change = lead + '😀'.repeat(40000)
    const out = splitLongCells([{ change }], columns)
    assert.ok(out.every((r) => r.change.isWellFormed()))
    assert.equal(joined(out), change)
  }
})
