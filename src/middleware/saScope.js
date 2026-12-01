const store = require('../store/memoryStore')

/**
 * Super Admin may send X-Scope-Membership + X-Scope-Institution to view one Admin's org.
 * Overlays membershipId so staff filters resolve to that institution (not platform-wide).
 */
function applySaScope(req, _res, next) {
  if (!req.user || req.user.role !== 'super_admin') return next()

  const membershipId = String(req.headers['x-scope-membership'] || '').trim()
  const institutionId = String(req.headers['x-scope-institution'] || '').trim()
  if (!membershipId && !institutionId) return next()

  if (!membershipId || !institutionId) {
    const err = new Error('Both X-Scope-Membership and X-Scope-Institution are required')
    err.status = 400
    err.code = 'INVALID_SCOPE'
    return next(err)
  }

  const mem = store.getState().memberships.find((m) => m.id === membershipId && m.active)
  if (!mem || !['admin', 'sub_admin'].includes(mem.role)) {
    const err = new Error('Scope target must be an active Admin or Sub-admin')
    err.status = 403
    err.code = 'INVALID_SCOPE'
    return next(err)
  }
  if (mem.institutionId !== institutionId) {
    const err = new Error('Scope institution does not match Admin membership')
    err.status = 403
    err.code = 'INVALID_SCOPE'
    return next(err)
  }

  req.user = {
    ...req.user,
    saScoped: true,
    saScopeMembershipId: membershipId,
    membershipId,
    institutionId,
    orgId: institutionId,
  }
  next()
}

module.exports = { applySaScope }
