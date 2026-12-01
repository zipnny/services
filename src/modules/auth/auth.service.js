const config = require('../../config')
const store = require('../../store/memoryStore')

const PLATFORM_ROLES = ['super_admin', 'sub_admin']

function resolveAuthRole(linked, enabledRoles, defaultRole, preferred) {
  const platformLinked = (linked || []).filter((r) => PLATFORM_ROLES.includes(r) || r === 'admin')
  if (preferred && linked?.includes(preferred)) return preferred
  if (platformLinked.includes('super_admin')) return 'super_admin'
  if (preferred && platformLinked.includes(preferred)) return preferred
  const enabled = enabledRoles?.length ? enabledRoles : ['student']
  const candidates = (linked?.length ? linked : enabled).filter(
    (r) => PLATFORM_ROLES.includes(r) || r === 'admin' || enabled.includes(r)
  )
  if (preferred && candidates.includes(preferred)) return preferred
  if (candidates.includes(defaultRole)) return defaultRole
  if (candidates.includes('student')) return 'student'
  return candidates[0] || 'student'
}

function requestOtp({ phone, channel = 'sms', tenant }) {
  const cleaned = String(phone || '').replace(/\D/g, '')
  if (cleaned.length < 10 && cleaned !== '783819655') {
    const err = new Error('Enter a valid 10-digit mobile number')
    err.status = 400
    err.code = 'INVALID_PHONE'
    throw err
  }
  const openStudentLogin = Boolean(store.getPlatformConfig().openStudentLogin)
  try {
    store.assertMappedLoginAllowed(phone, tenant)
  } catch (e) {
    const allowProbe =
      openStudentLogin && (e.code === 'LOGIN_NOT_MAPPED' || e.code === 'LOGIN_NOT_MAPPED_TENANT')
    if (!allowProbe) throw e
    // Unmapped phone OK when open student login is on — membership created on verify.
  }
  const resolved = channel === 'whatsapp' ? 'whatsapp' : 'sms'
  return { ok: true, demoHint: config.demoOtp, channel: resolved }
}

function authenticateWithOtp({ phone, code, tenant, membershipId, preferredRole }) {
  if (String(code || '').trim() !== config.demoOtp) {
    const err = new Error(`Invalid OTP. Use ${config.demoOtp} for demo.`)
    err.status = 401
    err.code = 'INVALID_OTP'
    throw err
  }

  const openStudentLogin = Boolean(store.getPlatformConfig().openStudentLogin)
  const { digits, cfg, memberships } = store.resolveLoginMemberships(phone, tenant, {
    preferredRole,
    allowOpenStudent: openStudentLogin,
  })
  const linked = [...new Set(memberships.map((m) => m.role))]

  let membership = membershipId ? memberships.find((m) => m.id === membershipId) : undefined
  if (!membership && memberships.length === 1) membership = memberships[0]
  if (!membership && preferredRole) membership = memberships.find((m) => m.role === preferredRole)

  if (memberships.length > 1 && !membership && !preferredRole) {
    const probeRole = linked[0] || 'student'
    return {
      needsMembershipPick: true,
      needsRolePick: false,
      user: {
        id: `pending-${digits.slice(-4)}`,
        phone: digits,
        name: memberships[0]?.name || 'User',
        role: probeRole,
        locale: 'en',
        memberships,
        availableRoles: linked,
      },
      accessToken: null,
    }
  }

  const role =
    membership?.role ||
    resolveAuthRole(linked, cfg.roles.enabledRoles, cfg.roles.defaultRole, preferredRole)

  if (linked.length && !linked.includes(role)) {
    const err = new Error(`This number is linked to: ${linked.join(', ')}`)
    err.status = 403
    err.code = 'ROLE_MISMATCH'
    throw err
  }

  const isPlatform =
    PLATFORM_ROLES.includes(role) || (role === 'admin' && membership?.institutionId === 'platform')
  if (!isPlatform && role !== 'admin' && !cfg.roles.enabledRoles.includes(role) && !membership) {
    const err = new Error(`Role “${role}” is not enabled for this tenant`)
    err.status = 403
    err.code = 'ROLE_DISABLED'
    throw err
  }

  if (
    !isPlatform &&
    membership &&
    membership.institutionId !== 'platform' &&
    tenant &&
    cfg.tenantId !== 'platform'
  ) {
    const tenantOk =
      membership.institutionId === cfg.tenantId || membership.institutionId === `org-${tenant}`
    if (!tenantOk) {
      const err = new Error('LOGIN_NOT_MAPPED_TENANT')
      err.status = 403
      err.code = 'LOGIN_NOT_MAPPED_TENANT'
      throw err
    }
  }

  const availableRoles = [...new Set(memberships.map((m) => m.role))]
  const user = {
    id: `${role}-${digits.slice(-4)}`,
    phone: digits,
    name: membership?.name || 'User',
    role,
    locale: 'en',
    orgId:
      membership?.institutionId && membership.institutionId !== 'platform'
        ? membership.institutionId
        : cfg.tenantId.startsWith('org-')
          ? cfg.tenantId
          : undefined,
    membershipId: membership?.id,
    memberships,
    permissions: membership?.permissions,
    availableRoles: availableRoles.length > 1 ? availableRoles : undefined,
    needsRolePick: Boolean(availableRoles.length > 1 && !preferredRole && !membership && !membershipId),
    needsMembershipPick: false,
  }

  if (user.needsRolePick) {
    return { needsRolePick: true, needsMembershipPick: false, user, accessToken: null }
  }

  const accessToken = store.createSession(user, config.sessionTtlMs)
  return { ok: true, user, accessToken, needsRolePick: false, needsMembershipPick: false }
}

function me(user) {
  return user
}

module.exports = { requestOtp, authenticateWithOtp, me }
