/** The most characters Excel allows in one cell. */
export const EXCEL_CELL_LIMIT = 32767

/* Room left in each piece for its "(part 1 of 2) " label. */
const PIECE = EXCEL_CELL_LIMIT - 67

function pieces(text) {
  const out = []
  for (let at = 0; at < text.length; ) {
    let end = Math.min(at + PIECE, text.length)
    // Never cut between the two halves of an emoji or similar: half of
    // one is not valid text, and Excel rejects the file for that too.
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end -= 1
    out.push(text.slice(at, end))
    at = end
  }
  return out
}

/**
 * Spread any row whose text is too long for a cell over several rows.
 *
 * One cell over the limit makes Excel report the whole workbook as
 * damaged. The change log reaches it: an edit to a long Bank forms list
 * records the list before and after in one line. Cutting the text would
 * lose part of the record, so it continues on the next row instead, with
 * the other columns repeated so sorting and filtering keep it together.
 */
export function splitLongCells(rows, columns) {
  return rows.flatMap((row) => {
    const long = columns
      .filter((c) => typeof row[c.key] === 'string' && row[c.key].length > EXCEL_CELL_LIMIT)
      .map((c) => [c.key, pieces(row[c.key])])
    if (!long.length) return [row]

    const count = Math.max(...long.map(([, parts]) => parts.length))
    return Array.from({ length: count }, (_, i) => {
      const part = { ...row }
      for (const [key, parts] of long) {
        part[key] = i < parts.length ? `(part ${i + 1} of ${parts.length}) ${parts[i]}` : ''
      }
      return part
    })
  })
}
