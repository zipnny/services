/**
 * Shared list paging + text search for in-memory stores.
 * Query: ?q=&page=1&pageSize=20
 * If page/pageSize omitted → return all filtered rows (backward compatible).
 */

function toInt(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback
}

function parsePageQuery(query = {}) {
  const hasPaging = query.page != null && String(query.page) !== ''
    || query.pageSize != null && String(query.pageSize) !== ''
  const page = toInt(query.page, 1)
  const pageSize = hasPaging ? Math.min(100, toInt(query.pageSize, 20)) : null
  const q = String(query.q || query.search || '')
    .trim()
    .toLowerCase()
  return { page, pageSize, q, hasPaging }
}

function matchesQuery(row, q, fields) {
  if (!q) return true
  const hay = fields
    .map((f) => {
      if (typeof f === 'function') return f(row)
      const v = row?.[f]
      return v == null ? '' : String(v)
    })
    .join(' ')
    .toLowerCase()
  return hay.includes(q)
}

/**
 * @param {unknown[]} rows
 * @param {{ page?: number|string, pageSize?: number|string, q?: string, search?: string }} query
 * @param {{ fields?: Array<string|Function> }} [opts]
 */
function paginate(rows, query = {}, opts = {}) {
  const { page, pageSize, q } = parsePageQuery(query)
  const fields = opts.fields || []
  const filtered =
    q && fields.length
      ? rows.filter((row) => matchesQuery(row, q, fields))
      : q
        ? rows.filter((row) =>
            JSON.stringify(row || {})
              .toLowerCase()
              .includes(q)
          )
        : rows

  const total = filtered.length

  if (pageSize == null) {
    return {
      items: filtered,
      total,
      page: 1,
      pageSize: total || 20,
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize) || 1)
  const safePage = Math.min(Math.max(1, page), totalPages)
  const start = (safePage - 1) * pageSize
  const items = filtered.slice(start, start + pageSize)

  return {
    items,
    total,
    page: safePage,
    pageSize,
  }
}

module.exports = {
  parsePageQuery,
  paginate,
  matchesQuery,
}
