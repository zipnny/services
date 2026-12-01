const store = require('../../store/memoryStore')

function createTicket(user, body) {
  if (!user) {
    const err = new Error('Unauthorized')
    err.status = 401
    err.code = 'UNAUTHORIZED'
    throw err
  }
  const subject = String(body?.subject || '').trim()
  const message = String(body?.message || '').trim()
  const errors = []
  if (!subject) errors.push('Subject is required')
  if (!message) errors.push('Message is required')
  if (errors.length) {
    const err = new Error(errors[0])
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = errors
    throw err
  }
  return store.createSupportTicket({
    userId: user.id,
    userName: user.name,
    userRole: user.role,
    institutionId: user.orgId || user.institutionId || undefined,
    category: body.category,
    subject,
    message,
    paperId: body.paperId || undefined,
    attemptId: body.attemptId || undefined,
  })
}

function listMyTickets(user) {
  if (!user) {
    const err = new Error('Unauthorized')
    err.status = 401
    err.code = 'UNAUTHORIZED'
    throw err
  }
  return store.listSupportTickets({ userId: user.id })
}

module.exports = { createTicket, listMyTickets }
