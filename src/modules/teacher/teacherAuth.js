/**
 * Shared teacher identity helpers — one resolve path for routes/services.
 * Student-config / papers / dashboard must key on teacher record id (t1), never session user.id.
 */
const store = require('../../store/memoryStore')

function assertTeacherMembership(user) {
  if (!user || user.role !== 'teacher') {
    const err = new Error('Teacher only')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
  const rows = store.membershipsForPhone(user.phone).filter((m) => m.active && m.role === 'teacher')
  // Prefer explicit membershipId, then org match — never silent rows[0] hop
  const actor =
    (user.membershipId && rows.find((m) => m.id === user.membershipId && m.active)) ||
    (user.orgId && rows.find((m) => m.institutionId === user.orgId)) ||
    (rows.length === 1 ? rows[0] : null)
  if (!actor || !actor.institutionId || actor.institutionId === 'platform') {
    const err = new Error('Teacher has no institution assigned')
    err.status = 400
    err.code = 'NO_INSTITUTION'
    throw err
  }
  return actor
}

function assertTeacherAccountActive(teacher) {
  if (teacher?.status === 'suspended') {
    const err = new Error('Your account is suspended')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
}

/**
 * @returns {{ membership, teacher, institutionId, teacherId }}
 */
function requireSelfTeacher(user, { requireActive = true } = {}) {
  const membership = assertTeacherMembership(user)
  const teacher = store.findTeacherByPhone(user.phone)
  if (!teacher) {
    const err = new Error('Teacher account not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  if (teacher.orgId && teacher.orgId !== membership.institutionId) {
    const err = new Error('Teacher institution mismatch')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
  if (requireActive) assertTeacherAccountActive(teacher)
  return { membership, teacher, institutionId: membership.institutionId, teacherId: teacher.id }
}

/** Teacher record only (no active gate) — list/read dashboards. */
function resolveSelfTeacher(user) {
  return requireSelfTeacher(user, { requireActive: false }).teacher
}

module.exports = {
  assertTeacherMembership,
  assertTeacherAccountActive,
  requireSelfTeacher,
  resolveSelfTeacher,
}
