function notFound(_req, res) {
  res.status(404).json({ ok: false, error: 'Not found', code: 'NOT_FOUND' })
}

function errorHandler(err, _req, res, _next) {
  const status = err.status || 500
  const code = err.code || (status >= 500 ? 'INTERNAL' : 'BAD_REQUEST')
  const message = err.message || 'Internal error'
  if (status >= 500) console.error(err)
  res.status(status).json({ ok: false, error: message, code })
}

module.exports = { notFound, errorHandler }
