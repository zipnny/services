const store = require('../store/memoryStore')

function getBearer(req) {
  const h = req.headers.authorization || ''
  if (h.startsWith('Bearer ')) return h.slice(7).trim()
  return null
}

function requireAuth(req, _res, next) {
  const token = getBearer(req)
  const user = store.getSession(token)
  if (!user) {
    const err = new Error('Unauthorized')
    err.status = 401
    err.code = 'UNAUTHORIZED'
    return next(err)
  }
  req.user = user
  req.accessToken = token
  next()
}

/** Attach session user when a valid bearer token is present; never 401. */
function optionalAuth(req, _res, next) {
  const token = getBearer(req)
  const user = store.getSession(token)
  if (user) {
    req.user = user
    req.accessToken = token
  }
  next()
}

function requireSuperAdmin(req, _res, next) {
  if (!req.user || req.user.role !== 'super_admin') {
    const err = new Error('Super Admin only')
    err.status = 403
    err.code = 'FORBIDDEN'
    return next(err)
  }
  next()
}

/** Admin / Sub-admin / Super Admin (matches FE access on /admin/*) */
function requireStaff(req, _res, next) {
  const role = req.user?.role
  if (role !== 'admin' && role !== 'sub_admin' && role !== 'super_admin') {
    const err = new Error('Staff only')
    err.status = 403
    err.code = 'FORBIDDEN'
    return next(err)
  }
  next()
}

module.exports = { requireAuth, optionalAuth, requireSuperAdmin, requireStaff, getBearer }
