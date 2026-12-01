const store = require('../../store/memoryStore')
const { paginate } = require('../../lib/paginate')
const {
  FULL_ADMIN_PERMS,
  SUB_ADMIN_PERMS,
  DEFAULT_ADMIN_LIMITS,
  normalizePhone,
  getState,
  upsertMembership,
  updateMembershipPolicy,
  deactivateMembership,
  appendAudit,
  countByRole,
  clone,
} = store

function stats() {
  const all = getState().memberships.filter((m) => m.active)
  const staff = all.filter((m) => m.role === 'admin' || m.role === 'sub_admin')
  const institutions = new Set(staff.map((m) => m.institutionId))
  return {
    /** Active Admin + Sub-admin only (matches Membership directory) */
    total: staff.length,
    /** All active memberships (any role) — for reference */
    totalAllRoles: all.length,
    institutions: institutions.size,
    byRole: countByRole(),
    admins: staff.filter((m) => m.role === 'admin').length,
    subAdmins: staff.filter((m) => m.role === 'sub_admin').length,
  }
}

function listMemberships({ role, active, q, page, pageSize } = {}) {
  let rows = getState().memberships.map(clone)
  if (role === 'admin' || role === 'staff') {
    rows = rows.filter((m) => m.role === 'admin' || m.role === 'sub_admin')
  } else if (role) {
    rows = rows.filter((m) => m.role === role)
  }
  // Directory default: active only (inactive still returned when active=false explicitly)
  if (active !== '0' && active !== 'false' && active !== false) {
    rows = rows.filter((m) => m.active)
  }
  return paginate(
    rows,
    { q, page, pageSize },
    { fields: ['name', 'phone', 'institutionName', 'subdomain', 'role', 'id'] }
  )
}

function createAdmin(input, actor) {
  if (actor.role !== 'super_admin') {
    const err = new Error('Only Super Admin can create Admin accounts')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
  const role = input.role === 'sub_admin' ? 'sub_admin' : 'admin'
  const phone = normalizePhone(input.phone)
  if (!phone || phone.length !== 10) {
    const err = new Error('Enter a valid 10-digit mobile number')
    err.status = 400
    err.code = 'INVALID_PHONE'
    throw err
  }
  const name = String(input.name || '').trim()
  if (!name || name.length < 2) {
    const err = new Error('Full name is required')
    err.status = 400
    err.code = 'INVALID_NAME'
    throw err
  }

  const institutionName = String(input.institutionName || name).trim()
  const subdomain = String(input.subdomain || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')

  if (!subdomain || subdomain.length < 2) {
    const err = new Error('Tenant subdomain is required (e.g. dav)')
    err.status = 400
    err.code = 'INVALID_SUBDOMAIN'
    throw err
  }
  if (!/^[a-z0-9]([a-z0-9-]{0,28}[a-z0-9])?$/.test(subdomain)) {
    const err = new Error('Subdomain must be 2–30 chars: lowercase letters, digits, hyphens')
    err.status = 400
    err.code = 'INVALID_SUBDOMAIN'
    throw err
  }

  const existingOrg = store.findOrgBySubdomain(subdomain)
  const existingCfgKey = store.findLoginConfigKey(subdomain)
  // Allow reusing same subdomain only when mapping to the same institution id
  const intendedOrgId = input.institutionId || (existingOrg ? existingOrg.id : `org-${subdomain}`)
  if (existingOrg && existingOrg.id !== intendedOrgId) {
    const err = new Error(`Subdomain “${subdomain}” is already mapped to ${existingOrg.name}`)
    err.status = 409
    err.code = 'SUBDOMAIN_TAKEN'
    throw err
  }
  if (existingCfgKey && existingOrg && existingOrg.id !== intendedOrgId) {
    const err = new Error(`Subdomain “${subdomain}” already has a login tenant`)
    err.status = 409
    err.code = 'SUBDOMAIN_TAKEN'
    throw err
  }

  const base = role === 'sub_admin' ? SUB_ADMIN_PERMS : FULL_ADMIN_PERMS
  const permissions = { ...base, createAdmins: false, ...(input.permissions || {}), createAdmins: false }
  const limits = {
    ...DEFAULT_ADMIN_LIMITS,
    ...(input.limits || {}),
  }
  if (input.limits?.teacherLimit === null) limits.teacherLimit = null
  if (input.limits?.userLimit === null) limits.userLimit = null

  const finalOrgId = intendedOrgId
  const finalOrgName = institutionName
  store.ensureOrg({
    id: finalOrgId,
    name: finalOrgName,
    subdomain,
    whitelisted: true,
    brand: '#0F6B5C',
    logoText: finalOrgName.slice(0, 3).toUpperCase(),
  })

  // Multi-tenant portal: ?tenant=<subdomain> → this institution
  store.registerTenantLoginConfig({
    subdomain,
    tenantId: finalOrgId,
    tenantName: finalOrgName,
  })

  const membership = upsertMembership({
    phone,
    name,
    role,
    institutionId: finalOrgId,
    institutionName: finalOrgName,
    subdomain,
    active: true,
    permissions,
    limits,
    createdByPhone: actor.phone,
  })

  appendAudit({
    action: 'platform_config',
    summaryEn: `Created ${role} for ${membership.phone} @ ${membership.institutionName} (tenant: ${subdomain})`,
    summaryHi: `${role} बनाया: ${membership.phone} · tenant ${subdomain}`,
    target: membership.id,
    actor,
  })

  return membership
}

function updatePolicy(membershipId, patch, actor) {
  if (actor.role !== 'super_admin') {
    const err = new Error('Only Super Admin can edit Admin policy')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
  const target = getState().memberships.find((m) => m.id === membershipId)
  if (!target) {
    const err = new Error('Membership not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  if (target.role === 'super_admin') {
    const err = new Error('Cannot edit Super Admin this way')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }

  const safePatch = {
    ...patch,
    permissions: patch.permissions
      ? { ...patch.permissions, createAdmins: false }
      : patch.permissions,
  }
  const membership = updateMembershipPolicy(membershipId, safePatch)
  if (!membership) {
    const err = new Error('Update failed')
    err.status = 400
    throw err
  }
  appendAudit({
    action: 'platform_config',
    summaryEn: `Updated Admin policy for ${membership.phone} @ ${membership.institutionName}`,
    summaryHi: `एडमिन नीति अपडेट: ${membership.phone}`,
    target: membershipId,
    actor,
  })
  return membership
}

function deactivate(id, actor) {
  const target = getState().memberships.find((m) => m.id === id)
  if (!target) {
    const err = new Error('Membership not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  if (target.role === 'super_admin') {
    const err = new Error('Cannot deactivate Super Admin')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
  if (actor.role !== 'super_admin') {
    const err = new Error('Only Super Admin can deactivate Admin accounts')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
  const row = deactivateMembership(id)
  appendAudit({
    action: 'platform_config',
    summaryEn: `Deactivated membership ${row.phone} / ${row.role}`,
    summaryHi: `सदस्यता निष्क्रिय: ${row.phone}`,
    target: id,
    actor,
  })
  return row
}

function listAudit({ action, q, page, pageSize } = {}) {
  let rows = getState().audit.filter((r) => r.actorRole === 'admin' || r.actorRole === 'sub_admin')
  if (action && action !== 'all') rows = rows.filter((r) => r.action === action)
  return paginate(
    rows.map(clone),
    { q, page, pageSize },
    {
      fields: [
        'action',
        'summaryEn',
        'summaryHi',
        'actorName',
        'actorRole',
        'target',
        'id',
      ],
    }
  )
}

module.exports = {
  stats,
  listMemberships,
  createAdmin,
  updatePolicy,
  deactivate,
  listAudit,
}
