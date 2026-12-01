const store = require('../../store/memoryStore')
const {
  assertTeacherMembership,
  assertTeacherAccountActive,
  requireSelfTeacher,
} = require('../teacher/teacherAuth')

/** @deprecated use assertTeacherMembership — kept as local alias for call sites */
function assertTeacher(user) {
  return assertTeacherMembership(user)
}
const config = require('../../config')
const { paginate } = require('../../lib/paginate')

function actorMembership(user) {
  if (!user) return null
  if (user.membershipId) {
    const byId = store.getState().memberships.find((m) => m.id === user.membershipId)
    // Fail closed: explicit membershipId that is missing/inactive must not hop orgs
    if (!byId || !byId.active) return null
    return byId
  }
  // Match session role only — never promote sub_admin → admin via loose OR
  const role = user.role
  return (
    store.membershipsForPhone(user.phone).find((m) => m.active && m.role === role) || null
  )
}

function forbid(message = 'Not authorized') {
  const err = new Error(message)
  err.status = 403
  err.code = 'FORBIDDEN'
  throw err
}

function assertStaff(user) {
  const actor = actorMembership(user)
  if (!actor || !['admin', 'sub_admin', 'super_admin'].includes(actor.role)) {
    forbid()
  }
  return actor
}

/** Platform-wide writes: Super Admin or explicit managePlatformConfig. */
function assertPlatformOperator(actor) {
  if (actor.role === 'super_admin') return
  if (actor.permissions?.managePlatformConfig === true) return
  forbid('No permission to manage platform config')
}

function canAccessOrg(actor, orgId) {
  if (actor.role === 'super_admin') return true
  return actor.institutionId === orgId
}

function staffInstitutionFilter(actor) {
  if (actor.role === 'super_admin') return undefined
  return actor.institutionId
}

function actorOrg(actor) {
  if (!actor?.institutionId || actor.institutionId === 'platform') return null
  return store.getOrg(actor.institutionId)
}

function assertLoginTenantAccess(actor, tenantKey, config) {
  if (actor.role === 'super_admin') return
  const org = actorOrg(actor)
  const orgSub = String(org?.subdomain || '')
    .trim()
    .toLowerCase()
  const sub = String(
    tenantKey != null && String(tenantKey).trim() !== ''
      ? tenantKey
      : config?.subdomain || ''
  )
    .trim()
    .toLowerCase()
  if (!sub || sub === '_platform') {
    forbid('Cannot edit platform login branding')
  }
  if (!org || !orgSub || sub !== orgSub) {
    forbid('Cannot edit login branding outside your institution')
  }
  // If body carries tenantId, it must match — never OR with subdomain alone
  const tenantId = config?.tenantId
  if (tenantId != null && tenantId !== '' && tenantId !== org.id && tenantId !== actor.institutionId) {
    forbid('Cannot edit login branding outside your institution')
  }
}

function requireInvoice(user, invoiceId) {
  const actor = assertStaff(user)
  const inv = store.getInvoice(invoiceId)
  if (!inv) {
    const err = new Error('Invoice not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  const inst = staffInstitutionFilter(actor)
  if (inst) {
    const paper = inv.paperId ? store.getPaper(inv.paperId) : null
    // Prefer paper org; never allow teacher-name-only match across tenants
    if (!paper || paper.orgId !== inst) {
      forbid('Invoice is outside your institution')
    }
  }
  return { actor, inv }
}

function ticketInInstitution(ticket, institutionId) {
  if (!institutionId) return true
  if (ticket.institutionId && ticket.institutionId === institutionId) return true
  if (ticket.paperId) {
    const paper = store.getPaper(ticket.paperId)
    if (paper?.orgId === institutionId) return true
  }
  return false
}

function listOrgs(user) {
  const actor = assertStaff(user)
  const all = store.listOrgs()
  if (actor.role === 'super_admin') return all
  return all.filter((o) => o.id === actor.institutionId)
}

function getOrg(user, orgId) {
  const actor = assertStaff(user)
  if (!canAccessOrg(actor, orgId)) forbid('Cannot view outside your institution')
  return store.getOrg(orgId)
}

function updateOrg(user, orgId, patch) {
  const actor = assertStaff(user)
  if (!canAccessOrg(actor, orgId)) {
    const err = new Error('Cannot edit outside your institution')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
  const result = store.updateOrg(orgId, patch || {})
  if (result.errors?.length) {
    const err = new Error(result.errors[0])
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = result.errors
    throw err
  }
  store.appendAudit({
    action: 'org_branding',
    summaryEn: `Updated org branding: ${result.org.name}`,
    summaryHi: `संस्थान ब्रांडिंग अपडेट: ${result.org.name}`,
    target: orgId,
    actor: user,
  })
  return result.org
}

function toggleWhitelist(user, orgId) {
  const actor = assertStaff(user)
  if (!canAccessOrg(actor, orgId)) {
    forbid('Cannot toggle outside your institution')
  }
  const org = store.toggleOrgWhitelist(orgId)
  if (!org) {
    const err = new Error('Org not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  return org
}

function listTeachers(user, { q, page, pageSize } = {}) {
  const actor = assertStaff(user)
  const institutionId = actor.role === 'super_admin' ? undefined : actor.institutionId
  const rows = store.listTeachers({ institutionId })
  return paginate(
    rows,
    { q, page, pageSize },
    { fields: ['name', 'phone', 'email', 'id', 'plan', 'institutionName'] }
  )
}

function listUsers(user, { role, q, page, pageSize } = {}) {
  const actor = assertStaff(user)
  const allowed = role === 'parent' ? 'parent' : 'student'
  const institutionId = staffInstitutionFilter(actor)
  const rows = store.listInstitutionMemberships({
    institutionId,
    role: allowed,
    activeOnly: true,
  })
  return paginate(
    rows,
    { q, page, pageSize },
    { fields: ['name', 'phone', 'institutionName', 'subdomain', 'role', 'id'] }
  )
}

function getCapacity(user) {
  const actor = assertStaff(user)
  return { admin: store.clone(actor), usage: store.adminUsage(actor) }
}

function assignMembership(user, input) {
  const actor = assertStaff(user)
  const phone = store.normalizePhone(input.phone)
  const name = String(input.name || '').trim()
  const role = input.role
  // Each Admin owns one institution — downstream users always inherit it
  const institutionId =
    actor.role === 'super_admin' && input.institutionId
      ? input.institutionId
      : actor.institutionId
  const org = store.getOrg(institutionId)
  const institutionName = org?.name || input.institutionName || institutionId
  const subdomain = org?.subdomain

  if (!phone || phone.length !== 10) {
    const err = new Error('Enter a valid 10-digit mobile number')
    err.status = 400
    err.code = 'INVALID_PHONE'
    throw err
  }
  if (!name || name.length < 2) {
    const err = new Error('Full name is required')
    err.status = 400
    err.code = 'INVALID_NAME'
    throw err
  }
  if (role === 'super_admin') {
    const err = new Error('Super Admin accounts cannot be created via assign membership')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
  if ((role === 'admin' || role === 'sub_admin') && actor.role !== 'super_admin') {
    const err = new Error('Only Super Admin can create Admin accounts')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }

  const existingRoles = store.membershipsForPhone(phone).map((m) => m.role)
  if (actor.role !== 'super_admin' && existingRoles.includes('super_admin')) {
    const err = new Error('Cannot modify a Super Admin phone')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }

  if (actor.role !== 'super_admin') {
    if (role === 'teacher') {
      if (!actor.permissions?.manageTeachers) {
        const err = new Error('No permission to create teachers')
        err.status = 403
        err.code = 'FORBIDDEN'
        throw err
      }
      const usage = store.adminUsage(actor)
      if (usage.teacherLimit != null && usage.teachers >= usage.teacherLimit) {
        const err = new Error(`Teacher limit reached (${usage.teachers}/${usage.teacherLimit})`)
        err.status = 400
        err.code = 'LIMIT_REACHED'
        throw err
      }
    }
    if (role === 'student' || role === 'parent') {
      if (!actor.permissions?.manageUsers) {
        const err = new Error('No permission to create users')
        err.status = 403
        err.code = 'FORBIDDEN'
        throw err
      }
      const usage = store.adminUsage(actor)
      if (usage.userLimit != null && usage.users >= usage.userLimit) {
        const err = new Error(`User limit reached (${usage.users}/${usage.userLimit})`)
        err.status = 400
        err.code = 'LIMIT_REACHED'
        throw err
      }
    }
    if (actor.institutionId !== 'platform' && institutionId !== actor.institutionId) {
      const err = new Error('Cannot assign outside your institution')
      err.status = 403
      err.code = 'FORBIDDEN'
      throw err
    }
  }

  if (!institutionId || institutionId === 'platform') {
    if (actor.role !== 'super_admin') {
      const err = new Error('Admin has no institution assigned')
      err.status = 400
      err.code = 'NO_INSTITUTION'
      throw err
    }
  }

  const membership = store.upsertMembership({
    phone,
    name,
    institutionId,
    institutionName,
    subdomain,
    role,
    active: true,
    createdByPhone: user.phone,
  })

  if (role === 'teacher') {
    const existing = store.findTeacherByPhone(phone)
    if (!existing) {
      store.upsertTeacher({
        name,
        phone,
        orgId: institutionId,
        kycVerified: false,
        status: 'invited',
        invitedAt: Date.now(),
        allowPaidTests: false,
        maxActiveTests: 3,
        priceMin: 0,
        priceMax: 0,
      })
    }
  }

  store.appendAudit({
    action: 'platform_config',
    summaryEn: `Assigned ${role} → ${membership.phone} @ ${membership.institutionName}`,
    summaryHi: `भूमिका ${role} → ${membership.phone}`,
    target: membership.id,
    actor: user,
  })
  return membership
}

function deactivateMembership(user, id) {
  const actor = assertStaff(user)
  const target = store.getState().memberships.find((m) => m.id === id)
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
    if (target.role === 'admin' || target.role === 'sub_admin') {
      const err = new Error('Only Super Admin can deactivate Admin accounts')
      err.status = 403
      err.code = 'FORBIDDEN'
      throw err
    }
    if (actor.institutionId !== 'platform' && target.institutionId !== actor.institutionId) {
      const err = new Error('Cannot deactivate outside your institution')
      err.status = 403
      err.code = 'FORBIDDEN'
      throw err
    }
  }
  const row = store.deactivateMembership(id)
  store.appendAudit({
    action: 'platform_config',
    summaryEn: `Deactivated membership ${row.phone} / ${row.role}`,
    summaryHi: `सदस्यता निष्क्रिय: ${row.phone}`,
    target: id,
    actor: user,
  })
  return row
}

/** Move any legacy session-id keyed rails onto the real teacher record id. */
function adoptLegacyTeacherStudentConfig(sessionUserId, teacherId) {
  if (!sessionUserId || !teacherId || sessionUserId === teacherId) return
  const orphan = store.getTeacherStudentConfig(sessionUserId)
  if (!orphan) return
  if (!store.getTeacherStudentConfig(teacherId)) {
    store.setTeacherStudentConfig(teacherId, orphan)
  }
}

/** Students/parents this teacher onboarded (createdByPhone match). */
function listUsersOnboardedByTeacher(user, { role } = {}) {
  const actor = assertTeacher(user)
  const allowed = role === 'parent' ? 'parent' : 'student'
  const phone = store.normalizePhone(user.phone)
  return store
    .listInstitutionMemberships({
      institutionId: actor.institutionId,
      role: allowed,
      activeOnly: false,
    })
    .filter((m) => {
      const phones = new Set(
        [m.createdByPhone, ...(m.onboarderPhones || [])]
          .filter(Boolean)
          .map((p) => store.normalizePhone(p))
      )
      return phones.has(phone)
    })
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
}

/** Admin: students onboarded under a given teacher. */
function listStudentsForTeacher(user, teacherId) {
  const { teacher } = requireTeacher(user, teacherId)
  const phone = store.normalizePhone(teacher.phone)
  const institutionId = teacher.orgId || configInstitutionId(assertStaff(user))
  return store
    .listInstitutionMemberships({
      institutionId: institutionId === 'platform' ? undefined : institutionId,
      role: 'student',
      activeOnly: true,
    })
    .filter((m) => {
      const phones = new Set(
        [m.createdByPhone, ...(m.onboarderPhones || [])]
          .filter(Boolean)
          .map((p) => store.normalizePhone(p))
      )
      return phones.has(phone)
    })
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
}

/** Onboard student or parent under Admin or Teacher institution + welcome SMS. */
function onboardUser(user, input) {
  const role = input.role === 'parent' ? 'parent' : 'student'
  let membership
  let actor
  if (user?.role === 'teacher') {
    actor = assertTeacher(user)
    const selfTeacher = store.findTeacherByPhone(user.phone)
    assertTeacherAccountActive(selfTeacher)
    const phone = store.normalizePhone(input.phone)
    const name = String(input.name || '').trim()
    if (!phone || phone.length !== 10) {
      const err = new Error('Enter a valid 10-digit mobile number')
      err.status = 400
      err.code = 'INVALID_PHONE'
      throw err
    }
    if (!name || name.length < 2) {
      const err = new Error('Full name is required')
      err.status = 400
      err.code = 'INVALID_NAME'
      throw err
    }
    const existingRoles = store.membershipsForPhone(phone).map((m) => m.role)
    const staffHit = ['super_admin', 'admin', 'sub_admin'].find((r) => existingRoles.includes(r))
    if (staffHit) {
      const err = new Error(
        staffHit === 'super_admin'
          ? 'Cannot modify a Super Admin phone'
          : 'Cannot onboard a staff phone as student/parent'
      )
      err.status = 403
      err.code = 'FORBIDDEN'
      throw err
    }
    const org = store.getOrg(actor.institutionId)
    membership = store.upsertMembership({
      phone,
      name,
      institutionId: actor.institutionId,
      institutionName: org?.name || actor.institutionName || actor.institutionId,
      subdomain: org?.subdomain || actor.subdomain,
      role,
      active: true,
      createdByPhone: user.phone,
    })
  } else {
    membership = assignMembership(user, { ...input, role })
    actor = assertStaff(user)
  }
  const org = store.getOrg(membership.institutionId)
  const institutionName = membership.institutionName || org?.name || actor.institutionName || 'Exam Portal'
  const subdomain = membership.subdomain || org?.subdomain || actor.subdomain
  const tenantHint = subdomain ? `?tenant=${subdomain}` : 'your institution portal'
  const roleLabel = role === 'parent' ? 'Parent' : 'Student'
  const welcomeMessage = `Welcome to ${institutionName}, ${membership.name}. You are registered as ${roleLabel}. Login with OTP on ${tenantHint}.`

  store.appendAudit({
    action: 'user_onboard',
    summaryEn: `Onboarded ${role} ${membership.name}; welcome SMS → ${membership.phone}`,
    summaryHi: `${roleLabel} ऑनबोर्ड ${membership.name}; स्वागत SMS → ${membership.phone}`,
    target: membership.id,
    actor: user,
  })

  return {
    membership,
    welcomeSent: true,
    welcomeTo: membership.phone,
    welcomeMessage,
  }
}

function onboardTeacher(user, input) {
  const actor = assertStaff(user)
  const errors = []
  const name = String(input.name || '').trim()
  const phone = store.normalizePhone(input.phone)
  const orgForDefaults = configInstitutionId(actor)
  const defaults = store.resolveTeacherConfig(orgForDefaults).effective
  const limits = store.normalizeTeacherLimits(
    store.clampTeacherConfig(
      {
        allowPaidTests: input.allowPaidTests,
        maxActiveTests: input.maxActiveTests,
        priceMin: input.priceMin,
        priceMax: input.priceMax,
        plan: input.plan,
      },
      defaults
    )
  )
  if (!name) errors.push('Name is required')
  if (!phone || phone.length !== 10) errors.push('Phone must be 10 digits')
  if (!input.kycVerified) errors.push('KYC verification required')
  if (limits.maxActiveTests < 1) errors.push('Max active tests must be at least 1')
  if (limits.allowPaidTests && limits.priceMin > limits.priceMax) {
    errors.push('Price min cannot exceed price max')
  }
  if (phone && phone.length === 10 && store.findTeacherByPhone(phone)) {
    errors.push('Phone already onboarded')
  }

  // Always Admin's single institution — no org picker
  const orgId = actor.institutionId
  if (!orgId || orgId === 'platform') {
    if (actor.role !== 'super_admin') errors.push('Admin has no institution assigned')
  }

  if (actor.role !== 'super_admin') {
    if (!actor.permissions?.manageTeachers) errors.push('No permission to create teachers')
    const usage = store.adminUsage(actor)
    if (usage.teacherLimit != null && usage.teachers >= usage.teacherLimit) {
      errors.push(`Teacher limit reached (${usage.teachers}/${usage.teacherLimit})`)
    }
  }

  if (errors.length) {
    const err = new Error(errors[0])
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = errors
    throw err
  }

  const teacher = store.upsertTeacher({
    name,
    phone,
    orgId,
    kycVerified: true,
    status: 'active',
    invitedAt: Date.now(),
    ...limits,
  })

  const org = store.getOrg(orgId)
  const institutionName = org?.name || actor.institutionName || orgId
  const subdomain = org?.subdomain || actor.subdomain
  store.upsertMembership({
    phone,
    name,
    institutionId: orgId,
    institutionName,
    subdomain,
    role: 'teacher',
    active: true,
    createdByPhone: user.phone,
  })

  const tenantHint = subdomain ? `?tenant=${subdomain}` : 'your institution portal'
  const welcomeMessage = `Welcome to ${institutionName}, ${name}. You are registered as Teacher. Login with OTP on ${tenantHint}.`

  store.appendAudit({
    action: 'teacher_onboard',
    summaryEn: `Onboarded teacher ${teacher.name}; welcome SMS → ${phone}`,
    summaryHi: `शिक्षक ऑनबोर्ड ${teacher.name}; स्वागत SMS → ${phone}`,
    target: teacher.id,
    actor: user,
  })

  // Demo: welcome SMS only (no OTP invite code shared with Admin)
  return {
    teacher,
    welcomeSent: true,
    welcomeTo: phone,
    welcomeMessage,
  }
}

function listPlanTemplates(user) {
  assertStaff(user)
  return store.listPlanTemplates()
}

function updatePlanTemplate(user, patch) {
  assertPlatformOperator(assertStaff(user))
  const errors = []
  if (!['Free', 'Pro', 'Institute'].includes(patch?.id)) errors.push('Invalid plan')
  if (Number(patch?.priceMin) > Number(patch?.priceMax)) {
    errors.push('Price min cannot exceed price max')
  }
  if (Number(patch?.maxActiveTests) < 1) errors.push('Max active tests must be at least 1')
  if (!Array.isArray(patch?.categories) || !patch.categories.length) {
    errors.push('Enable at least one category')
  }
  if (errors.length) {
    const err = new Error(errors[0])
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = errors
    throw err
  }
  const plan = store.upsertPlanTemplate(patch)
  if (!plan) {
    const err = new Error('Plan not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  store.appendAudit({
    action: 'platform_config',
    summaryEn: `Updated plan template ${plan.id}`,
    summaryHi: `प्लान टेम्प्लेट अपडेट ${plan.id}`,
    target: plan.id,
    actor: user,
  })
  return plan
}

function listSignupFields(user) {
  assertStaff(user)
  return store.listSignupFields()
}

function updateSignupFields(user, list) {
  assertPlatformOperator(assertStaff(user))
  if (!Array.isArray(list) || !list.length) {
    const err = new Error('At least one field definition required')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['At least one field definition required']
    throw err
  }
  const fields = store.setSignupFields(list)
  store.appendAudit({
    action: 'platform_config',
    summaryEn: 'Updated student signup fields',
    summaryHi: 'विद्यार्थी साइनअप फ़ील्ड अपडेट',
    target: 'signup_fields',
    actor: user,
  })
  return fields
}

function listSupportTickets(user) {
  const actor = assertStaff(user)
  const rows = store.listSupportTickets()
  const inst = staffInstitutionFilter(actor)
  if (!inst) return rows
  return rows.filter((t) => ticketInInstitution(t, inst))
}

function updateSupportTicket(user, ticketId, patch) {
  const actor = assertStaff(user)
  if (!['open', 'in_progress', 'resolved'].includes(patch?.status)) {
    const err = new Error('Invalid status')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Invalid status']
    throw err
  }
  const existing = store.getSupportTicket(ticketId)
  if (!existing) {
    const err = new Error('Ticket not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  const inst = staffInstitutionFilter(actor)
  if (inst && !ticketInInstitution(existing, inst)) {
    forbid('Ticket is outside your institution')
  }
  const ticket = store.updateSupportTicket(ticketId, {
    status: patch.status,
    adminNote: patch.adminNote,
  })
  if (!ticket) {
    const err = new Error('Ticket not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  store.appendAudit({
    action: 'support_ticket',
    summaryEn: `Ticket ${ticket.id} → ${ticket.status}`,
    summaryHi: `टिकट ${ticket.id} → ${ticket.status}`,
    target: ticket.id,
    actor: user,
  })
  return ticket
}

function requireTeacher(user, teacherId) {
  const actor = assertStaff(user)
  const teacher = store.getTeacher(teacherId)
  if (!teacher) {
    const err = new Error('Teacher not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  if (!canAccessOrg(actor, teacher.orgId)) {
    const err = new Error('Cannot access teacher outside your institution')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
  return { actor, teacher }
}

function setTeacherKyc(user, teacherId, verified) {
  requireTeacher(user, teacherId)
  const teacher = store.setTeacherKyc(teacherId, verified)
  if (!teacher) {
    const err = new Error('Teacher not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  return teacher
}

function suspendTeacher(user, teacherId, reason) {
  requireTeacher(user, teacherId)
  const trimmed = String(reason || '').trim()
  if (!trimmed) {
    const err = new Error('Suspend reason required')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Suspend reason required']
    throw err
  }
  const teacher = store.setTeacherStatus(teacherId, 'suspended', {
    suspendReason: trimmed,
    suspendedAt: Date.now(),
    suspendedBy: user.name || 'Admin',
  })
  store.appendAudit({
    action: 'teacher_suspend',
    summaryEn: `Suspended teacher ${teacher.name}: ${trimmed.slice(0, 80)}`,
    summaryHi: `शिक्षक निलंबित ${teacher.name}: ${trimmed.slice(0, 80)}`,
    target: teacherId,
    actor: user,
  })
  return teacher
}

function reinstateTeacher(user, teacherId) {
  requireTeacher(user, teacherId)
  const teacher = store.setTeacherStatus(teacherId, 'active')
  store.appendAudit({
    action: 'teacher_suspend',
    summaryEn: `Reinstated teacher ${teacher.name}`,
    summaryHi: `शिक्षक बहाल ${teacher.name}`,
    target: teacherId,
    actor: user,
  })
  return teacher
}

function updateTeacherLimits(user, teacherId, patch) {
  const { actor, teacher: existing } = requireTeacher(user, teacherId)
  const parent = store.resolveTeacherConfig(
    existing.orgId || configInstitutionId(actor)
  ).effective
  const clamped = store.clampTeacherConfig(
    {
      ...existing,
      ...(patch || {}),
      plan: patch?.plan || patch?.planId || existing.plan,
    },
    parent
  )
  const limits = store.normalizeTeacherLimits(clamped)
  if (limits.maxActiveTests < 1) {
    const err = new Error('Max active tests must be at least 1')
    err.status = 400
    err.code = 'VALIDATION'
    throw err
  }
  if (limits.allowPaidTests && limits.priceMin > limits.priceMax) {
    const err = new Error('Price min cannot exceed price max')
    err.status = 400
    err.code = 'VALIDATION'
    throw err
  }
  if (!limits.categories?.length) {
    const err = new Error('Teacher needs at least one category')
    err.status = 400
    err.code = 'VALIDATION'
    throw err
  }
  if (!limits.languages?.length) {
    const err = new Error('Teacher needs at least one language')
    err.status = 400
    err.code = 'VALIDATION'
    throw err
  }
  const teacher = store.setTeacherLimits(teacherId, {
    ...limits,
    plan: patch?.plan || patch?.planId || existing.plan,
  })
  if (!teacher) {
    const err = new Error('Teacher not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  store.appendAudit({
    action: 'teacher_limits',
    summaryEn: `Updated limits for ${teacher.name} (max ${teacher.maxActiveTests}, paid ${teacher.allowPaidTests ? 'yes' : 'no'})`,
    summaryHi: `${teacher.name} की सीमा अपडेट (अधिकतम ${teacher.maxActiveTests}, सशुल्क ${teacher.allowPaidTests ? 'हाँ' : 'नहीं'})`,
    target: teacherId,
    actor: user,
  })
  return teacher
}

function assignTeacherPlan(user, teacherId, plan) {
  requireTeacher(user, teacherId)
  if (!['Free', 'Pro', 'Institute'].includes(plan)) {
    const err = new Error('Invalid plan')
    err.status = 400
    err.code = 'VALIDATION'
    throw err
  }
  const teacher = store.setTeacherPlan(teacherId, plan)
  if (!teacher) {
    const err = new Error('Teacher not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  store.appendAudit({
    action: 'teacher_plan',
    summaryEn: `Assigned ${plan} plan to ${teacher.name}`,
    summaryHi: `${teacher.name} को ${plan} प्लान असाइन`,
    target: teacherId,
    actor: user,
  })
  return teacher
}

function listLoginConfigs(user) {
  const actor = assertStaff(user)
  const all = store.listLoginConfigs()
  if (actor.role === 'super_admin') return all
  const org = actorOrg(actor)
  const sub = String(org?.subdomain || '')
    .trim()
    .toLowerCase()
  return all.filter(
    (c) =>
      c.tenantId === actor.institutionId ||
      String(c.subdomain || '')
        .trim()
        .toLowerCase() === sub
  )
}

function getLoginConfig(user, tenant) {
  const actor = assertStaff(user)
  const cfg = store.getDraftOrPublished(tenant)
  if (!cfg) {
    const err = new Error('Config not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  assertLoginTenantAccess(actor, tenant, cfg)
  return cfg
}

function saveLoginConfig(user, body, pathTenant) {
  const actor = assertStaff(user)
  if (actor.role !== 'super_admin' && !actor.permissions?.manageBranding) {
    forbid('No permission to edit branding')
  }
  const tenantKey =
    pathTenant != null && String(pathTenant).trim() !== ''
      ? pathTenant === '_platform'
        ? ''
        : pathTenant
      : body?.subdomain
  assertLoginTenantAccess(actor, tenantKey, body)
  // Force body subdomain/tenant to path when provided (prevents cross-tenant body spoof)
  const payload =
    pathTenant != null
      ? {
          ...body,
          subdomain:
            pathTenant === '_platform' || pathTenant === ''
              ? body?.subdomain || ''
              : pathTenant,
          tenantId:
            actor.role === 'super_admin'
              ? body?.tenantId
              : actor.institutionId,
        }
      : body
  const result = store.saveDraftLoginConfig(payload)
  if (result.errors.length) {
    const err = new Error(result.errors[0])
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = result.errors
    throw err
  }
  store.appendAudit({
    action: 'platform_config',
    summaryEn: `Saved login config draft: ${payload.tenantName || payload.subdomain || 'platform'}`,
    summaryHi: `लॉगिन कॉन्फ़िग ड्राफ़्ट: ${payload.tenantName || payload.subdomain || 'platform'}`,
    target: payload.tenantId,
    actor: user,
  })
  return result.config
}

function publishLoginConfig(user, tenant) {
  const actor = assertStaff(user)
  if (actor.role !== 'super_admin' && !actor.permissions?.manageThemePublish && !actor.permissions?.manageBranding) {
    forbid('No permission to publish branding')
  }
  const existing = store.getDraftOrPublished(tenant)
  assertLoginTenantAccess(actor, tenant, existing || { subdomain: tenant })
  const result = store.publishLoginConfig(tenant)
  if (result.errors.length) {
    const err = new Error(result.errors[0])
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = result.errors
    throw err
  }
  if (result.config) {
    store.appendAudit({
      action: 'platform_config',
      summaryEn: `Published login config v${result.config.version}: ${result.config.tenantName}`,
      summaryHi: `लॉगिन कॉन्फ़िग प्रकाशित v${result.config.version}`,
      target: result.config.tenantId,
      actor: user,
    })
  }
  return result.config
}

function restoreLoginConfig(user, tenant) {
  const actor = assertStaff(user)
  if (actor.role !== 'super_admin' && !actor.permissions?.manageBranding) {
    forbid('No permission to edit branding')
  }
  const existing = store.getDraftOrPublished(tenant)
  assertLoginTenantAccess(actor, tenant, existing || { subdomain: tenant })
  return store.restoreLoginConfig(tenant)
}

function listAudit(user, { action, q, page, pageSize } = {}) {
  const actor = assertStaff(user)
  let rows =
    actor.role === 'super_admin'
      ? store.listAuditEntries({
          action,
          actorRoles: ['admin', 'sub_admin'],
        })
      : store.listAuditEntries({
          action,
          institutionId: actor.institutionId,
        })
  // Admins must never see Super Admin activity (even if institution filter is loose)
  rows = rows.filter((r) => r.actorRole !== 'super_admin')
  return paginate(
    rows,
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

function platformConfig(user) {
  assertStaff(user)
  return store.getPlatformConfig()
}

function updatePlatformConfig(user, patch) {
  const actor = assertStaff(user)
  if (actor.role !== 'super_admin' && actor.permissions?.managePlatformConfig !== true) {
    const err = new Error('No permission to manage platform config')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
  const { config, errors } = store.setPlatformConfig(patch || {})
  if (errors.length) {
    const err = new Error(errors[0])
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = errors
    throw err
  }
  store.appendAudit({
    action: 'platform_config',
    summaryEn: `Updated platform config (open student login: ${config.openStudentLogin ? 'on' : 'off'})`,
    summaryHi: `प्लेटफ़ॉर्म कॉन्फ़िग अपडेट (खुला छात्र लॉगिन: ${config.openStudentLogin ? 'चालू' : 'बंद'})`,
    target: 'platform',
    actor: user,
  })
  return config
}

function featureFlags(_user) {
  return store.getFeatureFlags()
}

function updateFeatureFlags(user, patch) {
  assertPlatformOperator(assertStaff(user))
  const flags = store.setFeatureFlags(patch || {})
  store.appendAudit({
    action: 'platform_config',
    summaryEn: 'Updated feature flags',
    summaryHi: 'फ़ीचर फ़्लैग अपडेट',
    target: 'feature_flags',
    actor: user,
  })
  return flags
}

function listNotificationTemplates(user) {
  assertStaff(user)
  return store.listNotificationTemplates()
}

function updateNotificationTemplate(user, patch) {
  assertPlatformOperator(assertStaff(user))
  const errors = []
  if (!String(patch.subjectEn || '').trim()) errors.push('English subject required')
  if (!String(patch.bodyEn || '').trim()) errors.push('English body required')
  if (!String(patch.subjectHi || '').trim()) errors.push('Hindi subject required')
  if (!String(patch.bodyHi || '').trim()) errors.push('Hindi body required')
  if (errors.length) {
    const err = new Error(errors[0])
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = errors
    throw err
  }
  const template = store.upsertNotificationTemplate(patch)
  if (!template) {
    const err = new Error('Template not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  store.appendAudit({
    action: 'platform_config',
    summaryEn: `Updated notification template ${template.id}`,
    summaryHi: `सूचना टेम्पलेट अपडेट ${template.id}`,
    target: template.id,
    actor: user,
  })
  return template
}

function previewNotificationTemplate(user, id, lang, draft) {
  assertStaff(user)
  const preview = store.previewNotificationTemplate(
    id,
    lang === 'hi' ? 'hi' : 'en',
    draft && typeof draft === 'object' ? draft : undefined
  )
  if (!preview) {
    const err = new Error('Template not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  return preview
}

function listCoupons(user) {
  assertStaff(user)
  return store.listCoupons()
}

function listCmsPages(user) {
  assertStaff(user)
  return store.listCmsPages()
}

function updateCmsPage(user, patch) {
  assertPlatformOperator(assertStaff(user))
  const errors = []
  if (!String(patch.titleEn || '').trim()) errors.push('English title required')
  if (!String(patch.titleHi || '').trim()) errors.push('Hindi title required')
  if (!String(patch.bodyEn || '').trim()) errors.push('English body required')
  if (!String(patch.bodyHi || '').trim()) errors.push('Hindi body required')
  if (!['about', 'faq', 'help', 'terms', 'privacy'].includes(patch.slug)) {
    errors.push('Invalid slug')
  }
  if (errors.length) {
    const err = new Error(errors[0])
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = errors
    throw err
  }
  const page = store.upsertCmsPage(patch)
  if (!page) {
    const err = new Error('Invalid slug')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Invalid slug']
    throw err
  }
  store.appendAudit({
    action: 'platform_config',
    summaryEn: `CMS page updated: ${page.slug}`,
    summaryHi: `CMS पेज अपडेट: ${page.slug}`,
    target: page.slug,
    actor: user,
  })
  return page
}

function listModerationFlags(user, { status } = {}) {
  const actor = assertStaff(user)
  return store
    .listModerationFlags({
      status: status || 'all',
      institutionId: staffInstitutionFilter(actor),
    })
    .map((flag) => {
      const paper = store.getPaper(flag.paperId)
      return {
        ...flag,
        paperTitleEn: flag.paperTitleEn || paper?.titleEn || flag.paperId,
        paperTitleHi: flag.paperTitleHi || paper?.titleHi || paper?.titleEn || flag.paperId,
        category: paper?.category || 'school',
        teacherName: paper?.teacherName || '',
        priceInr: paper?.priceInr ?? 0,
        questionCount: paper?.questionCount ?? paper?.questions?.length ?? 0,
        durationSec: paper?.durationSec,
        languages: paper?.languages || [],
        coverImageUrl: paper?.coverImageUrl,
        paperStatus: paper?.status || 'live',
      }
    })
}

function resolveModerationFlag(user, flagId, action, adminNote) {
  const actor = assertStaff(user)
  const existing = store.getModerationFlag(flagId)
  if (!existing) {
    const err = new Error('Flag not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  if (existing.status !== 'open') {
    const err = new Error('Already resolved')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Already resolved']
    throw err
  }
  const paper = store.getPaper(existing.paperId)
  if (paper && !canAccessOrg(actor, paper.orgId)) {
    const err = new Error('Cannot resolve flag outside your institution')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
  if (action !== 'dismiss' && action !== 'takedown') {
    const err = new Error('Invalid action')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Invalid action']
    throw err
  }
  const status = action === 'takedown' ? 'takedown' : 'dismissed'
  if (action === 'takedown') {
    store.hidePaper(existing.paperId)
    if (paper) {
      store.upsertPaper({
        ...paper,
        status: 'suspended',
        suspendReason: (adminNote || '').trim() || 'Moderation takedown',
        suspendedAt: Date.now(),
        suspendedBy: user.name || 'Admin',
      })
    }
  }
  const flag = store.upsertModerationFlag({
    ...existing,
    status,
    resolvedAt: Date.now(),
    adminNote: (adminNote || '').trim() || undefined,
  })
  store.appendAudit({
    action: 'moderation',
    summaryEn: `${action === 'takedown' ? 'Takedown' : 'Dismissed'} report on “${existing.paperTitleEn}”`,
    summaryHi: `“${existing.paperTitleHi || existing.paperTitleEn}” पर रिपोर्ट ${action === 'takedown' ? 'हटाई' : 'खारिज'}`,
    target: existing.paperId,
    actor: user,
  })
  return flag
}

function saveCoupon(user, input) {
  assertPlatformOperator(assertStaff(user))
  const errors = []
  const code = String(input.code || '')
    .trim()
    .toUpperCase()
  const kind = input.kind === 'flat' ? 'flat' : 'percent'
  const value = Number(input.value)
  const maxUses = Number(input.maxUses)
  if (!code) errors.push('Code required')
  if (kind === 'percent' && (value < 1 || value > 100)) errors.push('Percent must be 1–100')
  if (kind === 'flat' && value < 0) errors.push('Flat amount cannot be negative')
  if (!Number.isFinite(maxUses) || maxUses < 1) errors.push('Max uses must be at least 1')
  const existing = store.findCouponByCode(code)
  if (existing && existing.id !== input.id) errors.push('Code already exists')
  if (errors.length) {
    const err = new Error(errors[0])
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = errors
    throw err
  }
  const coupon = store.upsertCoupon({
    id: input.id,
    code,
    kind,
    value,
    active: input.active !== false,
    maxUses,
    usedCount: input.usedCount,
    labelEn: input.labelEn,
    labelHi: input.labelHi,
  })
  store.appendAudit({
    action: 'coupon',
    summaryEn: `Saved coupon ${coupon.code} (${coupon.kind} ${coupon.value})`,
    summaryHi: `कूपन सहेजा ${coupon.code} (${coupon.kind} ${coupon.value})`,
    target: coupon.code,
    actor: user,
  })
  return coupon
}

function requirePaper(user, paperId) {
  const actor = assertStaff(user)
  const paper = store.getPaper(paperId)
  if (!paper) {
    const err = new Error('Paper not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  if (!canAccessOrg(actor, paper.orgId)) {
    const err = new Error('Cannot access paper outside your institution')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
  return { actor, paper }
}

function getPaper(user, paperId) {
  const { paper } = requirePaper(user, paperId)
  return paper
}

function listPapers(user, { status, teacherId, q, page, pageSize } = {}) {
  const actor = assertStaff(user)
  const result = store.listAdminPapers({
    institutionId: staffInstitutionFilter(actor),
    status: status || 'all',
    teacherId: teacherId || undefined,
  })
  const paged = paginate(
    result.papers || [],
    { q, page, pageSize },
    { fields: ['titleEn', 'titleHi', 'teacherName', 'teacherId', 'id', 'status', 'category'] }
  )
  return {
    ...result,
    papers: paged.items,
    total: paged.total,
    page: paged.page,
    pageSize: paged.pageSize,
  }
}

function listPapersInReview(user) {
  const actor = assertStaff(user)
  return store.listInReviewPapers({ institutionId: staffInstitutionFilter(actor) })
}

function suspendPaper(user, paperId, reason) {
  const { paper } = requirePaper(user, paperId)
  const trimmed = String(reason || '').trim()
  if (!trimmed) {
    const err = new Error('Suspend reason required')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Suspend reason required']
    throw err
  }
  const status = paper.status || 'live'
  if (status !== 'live' && status !== 'suspended') {
    const err = new Error('Only live papers can be suspended')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Only live papers can be suspended']
    throw err
  }
  const next = store.upsertPaper({
    ...paper,
    status: 'suspended',
    suspendReason: trimmed,
    suspendedAt: Date.now(),
    suspendedBy: user.name || 'Admin',
  })
  store.appendAudit({
    action: 'paper_suspend',
    summaryEn: `Suspended paper “${next.titleEn}”: ${trimmed.slice(0, 80)}`,
    summaryHi: `पेपर निलंबित “${next.titleHi || next.titleEn}”: ${trimmed.slice(0, 80)}`,
    target: paperId,
    actor: user,
  })
  return next
}

function reinstatePaper(user, paperId) {
  const { paper } = requirePaper(user, paperId)
  if (paper.status !== 'suspended') {
    const err = new Error('Paper is not suspended')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Paper is not suspended']
    throw err
  }
  const ownerId = paper.ownerTeacherId || paper.teacherId
  const owner = ownerId ? store.getTeacher(ownerId) : null
  if (owner?.status === 'suspended') {
    const err = new Error(
      'Teacher account is suspended — reinstate the teacher first, or leave paper suspended'
    )
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = [
      'Teacher account is suspended — reinstate the teacher first, or leave paper suspended',
    ]
    throw err
  }
  const next = {
    ...paper,
    status: 'live',
  }
  delete next.suspendReason
  delete next.suspendedAt
  delete next.suspendedBy
  const saved = store.upsertPaper(next)
  store.appendAudit({
    action: 'paper_suspend',
    summaryEn: `Reinstated paper “${saved.titleEn}”`,
    summaryHi: `पेपर बहाल “${saved.titleHi || saved.titleEn}”`,
    target: paperId,
    actor: user,
  })
  return saved
}

function approvePaper(user, paperId) {
  const { paper } = requirePaper(user, paperId)
  if (paper.status !== 'in_review') {
    const err = new Error('Paper is not in review')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Paper is not in review']
    throw err
  }
  const ownerId = paper.ownerTeacherId || paper.teacherId
  const owner = ownerId ? store.getTeacher(ownerId) : null
  if (owner?.status === 'suspended') {
    const err = new Error('Teacher account is suspended — cannot approve')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Teacher account is suspended — cannot approve']
    throw err
  }
  if (owner) {
    const live = store.countLivePapersForTeacher(owner.id)
    const max = Math.max(1, Number(owner.maxActiveTests) || 1)
    if (live >= max) {
      const err = new Error(`Teacher live limit reached (${max}).`)
      err.status = 400
      err.code = 'VALIDATION'
      err.errors = [`Teacher live limit reached (${max}).`]
      throw err
    }
  }
  const next = {
    ...paper,
    status: 'live',
    questionCount: Array.isArray(paper.questions) ? paper.questions.length || paper.questionCount : paper.questionCount,
  }
  delete next.reviewNote
  const saved = store.upsertPaper(next)
  store.appendAudit({
    action: 'editorial',
    summaryEn: `Approved paper “${saved.titleEn}”`,
    summaryHi: `पेपर स्वीकृत “${saved.titleHi || saved.titleEn}”`,
    target: paperId,
    actor: user,
  })
  return saved
}

function rejectPaper(user, paperId, note) {
  const { paper } = requirePaper(user, paperId)
  if (paper.status !== 'in_review') {
    const err = new Error('Paper is not in review')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Paper is not in review']
    throw err
  }
  const trimmed = String(note || '').trim()
  if (!trimmed) {
    const err = new Error('Rejection note required')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Rejection note required']
    throw err
  }
  const saved = store.upsertPaper({
    ...paper,
    status: 'rejected',
    reviewNote: trimmed,
  })
  store.appendAudit({
    action: 'editorial',
    summaryEn: `Rejected paper “${saved.titleEn}”: ${trimmed.slice(0, 80)}`,
    summaryHi: `पेपर अस्वीकृत “${saved.titleHi || saved.titleEn}”: ${trimmed.slice(0, 80)}`,
    target: paperId,
    actor: user,
  })
  return saved
}

/** Support impersonation — Admin/Sub-admin only; never elevate to staff/SA */
function impersonate(user, target) {
  const actor = assertStaff(user)
  if (actor.role !== 'admin' && actor.role !== 'sub_admin') {
    forbid('Only Admin / Sub-admin can impersonate')
  }
  const flags = store.getFeatureFlags()
  if (!flags.impersonation) {
    forbid('Impersonation disabled')
  }
  const role = target.role || 'teacher'
  const allowedRoles = new Set(['teacher', 'student', 'parent'])
  if (!allowedRoles.has(role)) {
    forbid('Cannot impersonate Super Admin, Admin, or Sub-admin')
  }
  const phone = store.normalizePhone(target.phone || '')
  let resolvedOrgId = actor.institutionId
  let resolvedId = target.userId || ''
  let resolvedName = target.name || 'Impersonated'

  let resolvedPhone = phone

  if (role === 'teacher') {
    const byId = target.userId ? store.getTeacher(target.userId) : null
    const byPhone = !byId && phone ? store.findTeacherByPhone(phone) : null
    const teacher = byId || byPhone
    if (!teacher) forbid('Teacher not found')
    if (teacher.status === 'suspended') forbid('Cannot impersonate a suspended teacher')
    if (!canAccessOrg(actor, teacher.orgId)) forbid('Teacher is outside your institution')
    resolvedId = teacher.id
    resolvedName = teacher.name
    resolvedOrgId = teacher.orgId
    resolvedPhone = store.normalizePhone(teacher.phone || phone)
  } else {
    const memberships = store
      .getState()
      .memberships.filter(
        (m) =>
          m.active &&
          m.role === role &&
          (m.id === target.userId ||
            m.id === target.membershipId ||
            (phone && store.normalizePhone(m.phone) === phone))
      )
    const inOrg = memberships.find((m) => m.institutionId === actor.institutionId)
    if (!inOrg) forbid('User is outside your institution')
    resolvedId = inOrg.id
    resolvedName = inOrg.name
    resolvedOrgId = inOrg.institutionId
    resolvedPhone = store.normalizePhone(inOrg.phone || phone)
  }

  const next = {
    id: resolvedId || `imp-${Date.now()}`,
    phone: resolvedPhone || '',
    name: resolvedName,
    role,
    locale: user.locale || 'en',
    orgId: resolvedOrgId || actor.institutionId || user.orgId,
    impersonatorId: user.id,
  }
  store.appendAudit({
    action: 'impersonation',
    summaryEn: `Impersonation started as ${next.role} ${next.name || next.phone || next.id}`,
    summaryHi: `प्रतिरूपण शुरू: ${next.role} ${next.name || next.phone || next.id}`,
    target: next.id,
    actor: user,
  })
  const accessToken = store.createSession(next, config.sessionTtlMs)
  return { user: next, accessToken }
}

function listInvoices(user, { q, page, pageSize } = {}) {
  const actor = assertStaff(user)
  const rows = store.listInvoices({ institutionId: staffInstitutionFilter(actor) })
  return paginate(
    rows.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)),
    { q, page, pageSize },
    { fields: ['id', 'teacherName', 'paperTitle', 'userId', 'gstinDemo', 'payoutStatus'] }
  )
}

function getInvoice(user, invoiceId) {
  const { inv } = requireInvoice(user, invoiceId)
  return inv
}

function releasePayout(user, invoiceId) {
  const { inv } = requireInvoice(user, invoiceId)
  const next = store.upsertInvoice({
    ...inv,
    payoutStatus: 'released',
    payoutHoldReason: undefined,
  })
  store.appendAudit({
    action: 'payout_release',
    summaryEn: `Released payout for invoice ${next.id}`,
    summaryHi: `इनवॉइस ${next.id} का भुगतान जारी`,
    target: next.id,
    actor: user,
  })
  return next
}

function refundInvoice(user, invoiceId, reason) {
  const { inv } = requireInvoice(user, invoiceId)
  if (inv.refunded) {
    const err = new Error('Already refunded')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Already refunded']
    throw err
  }
  if ((inv.taxableInr || 0) <= 0 && (inv.totalInr || 0) <= 0) {
    const err = new Error('Nothing to refund')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Nothing to refund']
    throw err
  }
  const attempts = store.listAttempts({})
  const used = attempts.some(
    (a) => a.userId === inv.userId && a.paperId === inv.paperId && Boolean(a.submittedAt)
  )
  if (used) {
    const err = new Error('Cannot refund after a submitted attempt')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Cannot refund after a submitted attempt']
    throw err
  }
  const note = String(reason || '').trim() || 'Unused unlock refund'
  const next = store.upsertInvoice({
    ...inv,
    refunded: true,
    refundedAt: Date.now(),
    refundReason: note,
    teacherPayoutInr: 0,
    payoutStatus: 'held',
    payoutHoldReason: 'Refunded',
  })
  store.revokeEntitlement(inv.userId, inv.paperId)
  store.appendAudit({
    action: 'refund',
    summaryEn: `Refunded invoice ${next.id} — ${note}`,
    summaryHi: `इनवॉइस रिफंड ${next.id} — ${note}`,
    target: next.id,
    actor: user,
  })
  return next
}

function configInstitutionId(actor) {
  if (!actor?.institutionId || actor.institutionId === 'platform') return 'platform'
  return actor.institutionId
}

function getTeacherConfig(user) {
  const actor = assertStaff(user)
  const institutionId = configInstitutionId(actor)
  const resolved = store.resolveTeacherConfig(institutionId)
  return {
    config: resolved.effective,
    effective: resolved.effective,
    local: resolved.local,
    parent: resolved.parent,
    inheritedFrom: resolved.inheritedFrom,
    institutionId,
  }
}

function updateTeacherConfig(user, patch) {
  const actor = assertStaff(user)
  const institutionId = configInstitutionId(actor)
  const platform = store.getPlatformConfig()
  const parent = store.getTeacherConfigDefaults()
  const errors = []
  // SA writing platform defaults is the ceiling — do not clamp against current values.
  const merged =
    institutionId === 'platform'
      ? { ...parent, ...(patch || {}) }
      : store.clampTeacherConfig(patch || {}, parent)
  merged.priceMin = Number(merged.priceMin) || 0
  merged.priceMax = Number(merged.priceMax) || 0
  merged.maxActiveTests = Math.max(1, Number(merged.maxActiveTests) || 1)
  merged.allowPaidTests = Boolean(merged.allowPaidTests)
  if (!merged.allowPaidTests) {
    merged.priceMin = 0
    merged.priceMax = 0
  }
  if (merged.priceMin > merged.priceMax) errors.push('Price min cannot exceed price max')
  if (merged.maxActiveTests < 1) errors.push('Max active tests must be at least 1')
  if (!Array.isArray(merged.categories) || !merged.categories.length) {
    errors.push('Teacher needs at least one category')
  } else {
    const outside = merged.categories.filter((c) => !(platform.categories || []).includes(c))
    if (outside.length) errors.push(`Categories not on platform: ${outside.join(', ')}`)
  }
  if (errors.length) {
    const err = new Error(errors[0])
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = errors
    throw err
  }
  const saved =
    institutionId === 'platform'
      ? store.setTeacherConfigDefaults(merged)
      : store.setInstitutionTeacherConfig(institutionId, merged)
  const resolved = store.resolveTeacherConfig(institutionId)
  store.appendAudit({
    action: 'platform_config',
    summaryEn: `Updated teacher config defaults (${institutionId})`,
    summaryHi: `शिक्षक कॉन्फ़िग अपडेट (${institutionId})`,
    target: `teacher-config:${institutionId}`,
    actor: user,
  })
  return {
    config: resolved.effective,
    effective: resolved.effective,
    local: saved,
    parent: resolved.parent,
    inheritedFrom: resolved.inheritedFrom,
    institutionId,
  }
}

function getStudentConfig(user) {
  const actor = assertStaff(user)
  const institutionId = configInstitutionId(actor)
  const resolved = store.resolveStudentConfig(institutionId)
  return {
    config: resolved.effective,
    effective: resolved.effective,
    local: resolved.local,
    parent: resolved.parent,
    inheritedFrom: resolved.inheritedFrom,
    institutionId,
  }
}

function updateStudentConfig(user, patch) {
  const actor = assertStaff(user)
  const institutionId = configInstitutionId(actor)
  const parent = store.getStudentConfigDefaults()
  const errors = []
  const merged =
    institutionId === 'platform'
      ? { ...parent, ...(patch || {}) }
      : store.clampStudentConfig(patch || {}, parent)
  merged.allowPaidUnlocks = Boolean(merged.allowPaidUnlocks)
  merged.priceMin = Number(merged.priceMin) || 0
  merged.priceMax = Number(merged.priceMax) || 0
  if (!merged.allowPaidUnlocks) {
    merged.priceMin = 0
    merged.priceMax = 0
  }
  if (merged.priceMin > merged.priceMax) errors.push('Price min cannot exceed price max')
  if (errors.length) {
    const err = new Error(errors[0])
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = errors
    throw err
  }
  const saved =
    institutionId === 'platform'
      ? store.setStudentConfigDefaults(merged)
      : store.setInstitutionStudentConfig(institutionId, merged)
  const resolved = store.resolveStudentConfig(institutionId)
  store.appendAudit({
    action: 'platform_config',
    summaryEn: `Updated student config defaults (${institutionId})`,
    summaryHi: `छात्र कॉन्फ़िग अपडेट (${institutionId})`,
    target: `student-config:${institutionId}`,
    actor: user,
  })
  return {
    config: resolved.effective,
    effective: resolved.effective,
    local: saved,
    parent: resolved.parent,
    inheritedFrom: resolved.inheritedFrom,
    institutionId,
  }
}

function getTeacherStudentConfigForTeacher(user) {
  const { institutionId, teacherId } = requireSelfTeacher(user)
  adoptLegacyTeacherStudentConfig(user.id, teacherId)
  const resolved = store.resolveStudentConfig(institutionId, teacherId)
  return {
    config: resolved.effective,
    effective: resolved.effective,
    local: store.getTeacherStudentConfig(teacherId),
    parent: resolved.parent,
    inheritedFrom: resolved.inheritedFrom,
    institutionId,
    teacherId,
  }
}

function updateTeacherStudentConfigForTeacher(user, patch) {
  const { institutionId, teacherId } = requireSelfTeacher(user)
  adoptLegacyTeacherStudentConfig(user.id, teacherId)
  const parentResolved = store.resolveStudentConfig(institutionId)
  const parent = parentResolved.effective
  const errors = []
  const merged = store.clampStudentConfig(patch || {}, parent)
  if (merged.priceMin > merged.priceMax) errors.push('Price min cannot exceed price max')
  if (errors.length) {
    const err = new Error(errors[0])
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = errors
    throw err
  }
  const saved = store.setTeacherStudentConfig(teacherId, merged)
  const resolved = store.resolveStudentConfig(institutionId, teacherId)
  store.appendAudit({
    action: 'platform_config',
    summaryEn: `Teacher updated own student-config rails`,
    summaryHi: `शिक्षक ने स्वयं की छात्र-कॉन्फ़िग रेल अपडेट की`,
    target: `student-config:${teacherId}`,
    actor: user,
  })
  return {
    config: resolved.effective,
    effective: resolved.effective,
    local: saved,
    parent: resolved.parent,
    inheritedFrom: resolved.inheritedFrom,
    institutionId,
    teacherId,
  }
}

/** Admin: resolved teacher rails for one teacher (per-teacher limits). */
function getTeacherConfigForTeacher(user, teacherId) {
  const { teacher } = requireTeacher(user, teacherId)
  const institutionId = teacher.orgId || configInstitutionId(assertStaff(user))
  const resolved = store.resolveTeacherConfig(institutionId, teacherId)
  const effective = { ...resolved.effective, planId: teacher.plan || resolved.effective.planId }
  return {
    config: effective,
    effective,
    local: resolved.local,
    parent: resolved.parent,
    inheritedFrom: resolved.inheritedFrom,
    institutionId,
    teacherId: teacher.id,
    teacherName: teacher.name,
    planId: teacher.plan || null,
  }
}

/** Admin: save per-teacher teacher rails (clamped to institution/platform). */
function updateTeacherConfigForTeacher(user, teacherId, patch) {
  const planId = patch?.plan || patch?.planId
  // Plan checkbox seeds template defaults first; then apply any explicit field overrides.
  if (planId) {
    assignTeacherPlan(user, teacherId, planId)
  }
  const teacher = updateTeacherLimits(user, teacherId, patch || {})
  const institutionId = teacher.orgId || configInstitutionId(assertStaff(user))
  const resolved = store.resolveTeacherConfig(institutionId, teacherId)
  const effective = { ...resolved.effective, planId: teacher.plan || resolved.effective.planId }
  return {
    config: effective,
    effective,
    local: resolved.local,
    parent: resolved.parent,
    inheritedFrom: resolved.inheritedFrom,
    institutionId,
    teacherId: teacher.id,
    teacherName: teacher.name,
    planId: teacher.plan || null,
  }
}

/** Admin: resolved student unlock rails for one teacher (defaults for their students). */
function getStudentConfigForTeacher(user, teacherId) {
  const { teacher } = requireTeacher(user, teacherId)
  const institutionId = teacher.orgId || configInstitutionId(assertStaff(user))
  const resolved = store.resolveStudentConfig(institutionId, teacherId)
  return {
    config: resolved.effective,
    effective: resolved.effective,
    local: store.getTeacherStudentConfig(teacherId),
    parent: resolved.parent,
    inheritedFrom: resolved.inheritedFrom,
    institutionId,
    teacherId: teacher.id,
    teacherName: teacher.name,
  }
}

/** Admin: save one teacher's student unlock rails (clamped to Admin/SA). */
function updateStudentConfigForTeacher(user, teacherId, patch) {
  const { teacher } = requireTeacher(user, teacherId)
  const institutionId = teacher.orgId || configInstitutionId(assertStaff(user))
  const parentResolved = store.resolveStudentConfig(institutionId)
  const parent = parentResolved.effective
  const errors = []
  const merged = store.clampStudentConfig(patch || {}, parent)
  if (merged.priceMin > merged.priceMax) errors.push('Price min cannot exceed price max')
  if (errors.length) {
    const err = new Error(errors[0])
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = errors
    throw err
  }
  const saved = store.setTeacherStudentConfig(teacherId, merged)
  const resolved = store.resolveStudentConfig(institutionId, teacherId)
  store.appendAudit({
    action: 'platform_config',
    summaryEn: `Updated student config for teacher ${teacher.name}`,
    summaryHi: `शिक्षक ${teacher.name} के लिए छात्र कॉन्फ़िग अपडेट`,
    target: `student-config:${teacherId}`,
    actor: user,
  })
  return {
    config: resolved.effective,
    effective: resolved.effective,
    local: saved,
    parent: resolved.parent,
    inheritedFrom: resolved.inheritedFrom,
    institutionId,
    teacherId: teacher.id,
    teacherName: teacher.name,
  }
}

function requireStudentMembership(user, membershipId) {
  const actor = assertStaff(user)
  const membership = store.getMembership(membershipId)
  if (!membership || membership.role !== 'student') {
    const err = new Error('Student not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  if (!canAccessOrg(actor, membership.institutionId)) {
    const err = new Error('Cannot access student outside your institution')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
  return { actor, membership }
}

function teacherIdForMembership(membership) {
  if (!membership?.createdByPhone) return undefined
  const teacher = store.findTeacherByPhone(membership.createdByPhone)
  return teacher?.id
}

/** Admin: resolved unlock rails + features for one student membership. */
function getStudentConfigForMembership(user, membershipId) {
  const { membership } = requireStudentMembership(user, membershipId)
  const institutionId = membership.institutionId
  const teacherId = teacherIdForMembership(membership)
  const resolved = store.resolveStudentConfig(institutionId, { teacherId, membershipId })
  const local = store.getStudentUserConfig(membershipId)
  const features = store.mergeStudentFeatures(local?.features)
  const effective = { ...resolved.effective, features }
  return {
    config: effective,
    effective,
    local,
    parent: { ...resolved.parent, features: store.studentFeatureDefaults() },
    inheritedFrom: resolved.inheritedFrom,
    institutionId,
    membershipId: membership.id,
    studentName: membership.name,
    studentPhone: membership.phone,
    teacherId: teacherId || null,
  }
}

/** Admin: save one student's unlock rails + features. */
function updateStudentConfigForMembership(user, membershipId, patch) {
  const { membership } = requireStudentMembership(user, membershipId)
  const institutionId = membership.institutionId
  const teacherId = teacherIdForMembership(membership)
  const parentResolved = store.resolveStudentConfig(institutionId, { teacherId })
  const parent = parentResolved.effective
  const errors = []
  const merged = store.clampStudentConfig(patch || {}, parent)
  if (merged.priceMin > merged.priceMax) errors.push('Price min cannot exceed price max')
  if (errors.length) {
    const err = new Error(errors[0])
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = errors
    throw err
  }
  const features = {}
  const incoming = patch?.features || {}
  for (const id of store.STUDENT_FEATURE_IDS) {
    if (Object.prototype.hasOwnProperty.call(incoming, id)) {
      features[id] = Boolean(incoming[id])
    }
  }
  const existing = store.getStudentUserConfig(membershipId) || {}
  const saved = store.setStudentUserConfig(membershipId, {
    ...merged,
    features: { ...(existing.features || {}), ...features },
  })
  const resolved = store.resolveStudentConfig(institutionId, { teacherId, membershipId })
  const effectiveFeatures = store.mergeStudentFeatures(saved.features)
  const effective = { ...resolved.effective, features: effectiveFeatures }
  store.appendAudit({
    action: 'platform_config',
    summaryEn: `Updated student config for ${membership.name}`,
    summaryHi: `${membership.name} के लिए छात्र कॉन्फ़िग अपडेट`,
    target: `student-config:${membershipId}`,
    actor: user,
  })
  return {
    config: effective,
    effective,
    local: saved,
    parent: { ...resolved.parent, features: store.studentFeatureDefaults() },
    inheritedFrom: resolved.inheritedFrom,
    institutionId,
    membershipId: membership.id,
    studentName: membership.name,
    studentPhone: membership.phone,
    teacherId: teacherId || null,
  }
}

/** Fail-closed: student must be onboarded by this teacher (createdByPhone required). */
function assertTeacherOwnsOnboardedStudent(user, membership, institutionId) {
  if (!membership || membership.role !== 'student') {
    const err = new Error('Student not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  if (membership.institutionId !== institutionId) {
    const err = new Error('Student not in your institution')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
  const teacherPhone = store.normalizePhone(user.phone)
  const phones = new Set(
    [membership.createdByPhone, ...(membership.onboarderPhones || [])]
      .filter(Boolean)
      .map((p) => store.normalizePhone(p))
  )
  if (!teacherPhone || !phones.has(teacherPhone)) {
    const err = new Error('Student was not onboarded by you')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
}

/** Teacher: per-student unlock rails for an onboarded student. */
function getStudentConfigForTeacherStudent(user, membershipId) {
  const { institutionId, teacherId } = requireSelfTeacher(user)
  adoptLegacyTeacherStudentConfig(user.id, teacherId)
  const membership = store.getMembership(membershipId)
  assertTeacherOwnsOnboardedStudent(user, membership, institutionId)
  const resolved = store.resolveStudentConfig(institutionId, {
    teacherId,
    membershipId,
  })
  const local = store.getStudentUserConfig(membershipId)
  const features = store.mergeStudentFeatures(local?.features)
  const effective = { ...resolved.effective, features }
  return {
    config: effective,
    effective,
    local,
    parent: { ...resolved.parent, features: store.studentFeatureDefaults() },
    inheritedFrom: resolved.inheritedFrom,
    institutionId,
    membershipId: membership.id,
    studentName: membership.name,
    studentPhone: membership.phone,
    teacherId,
  }
}

function updateStudentConfigForTeacherStudent(user, membershipId, patch) {
  const preview = getStudentConfigForTeacherStudent(user, membershipId)
  const parent = preview.parent
  const errors = []
  const merged = store.clampStudentConfig(patch || {}, parent)
  if (merged.priceMin > merged.priceMax) errors.push('Price min cannot exceed price max')
  if (errors.length) {
    const err = new Error(errors[0])
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = errors
    throw err
  }
  const features = {}
  const incoming = patch?.features || {}
  for (const id of store.STUDENT_FEATURE_IDS) {
    if (Object.prototype.hasOwnProperty.call(incoming, id)) {
      features[id] = Boolean(incoming[id])
    }
  }
  const existing = store.getStudentUserConfig(membershipId) || {}
  const saved = store.setStudentUserConfig(membershipId, {
    ...merged,
    features: { ...(existing.features || {}), ...features },
  })
  const resolved = store.resolveStudentConfig(preview.institutionId, {
    teacherId: preview.teacherId,
    membershipId,
  })
  const effectiveFeatures = store.mergeStudentFeatures(saved.features)
  const effective = { ...resolved.effective, features: effectiveFeatures }
  store.appendAudit({
    action: 'platform_config',
    summaryEn: `Teacher updated student-config for ${preview.studentName || membershipId}`,
    summaryHi: `शिक्षक ने छात्र-कॉन्फ़िग अपडेट की (${preview.studentName || membershipId})`,
    target: `student-config:${membershipId}`,
    actor: user,
  })
  return {
    config: effective,
    effective,
    local: saved,
    parent: { ...preview.parent },
    inheritedFrom: resolved.inheritedFrom,
    institutionId: preview.institutionId,
    membershipId: preview.membershipId,
    studentName: preview.studentName,
    studentPhone: preview.studentPhone,
    teacherId: preview.teacherId,
  }
}

module.exports = {
  listOrgs,
  getOrg,
  updateOrg,
  toggleWhitelist,
  listTeachers,
  listUsers,
  getCapacity,
  assignMembership,
  deactivateMembership,
  listUsersOnboardedByTeacher,
  listStudentsForTeacher,
  onboardUser,
  onboardTeacher,
  listPlanTemplates,
  updatePlanTemplate,
  listSignupFields,
  updateSignupFields,
  listSupportTickets,
  updateSupportTicket,
  setTeacherKyc,
  assignTeacherPlan,
  updateTeacherLimits,
  suspendTeacher,
  reinstateTeacher,
  getPaper,
  listPapers,
  listPapersInReview,
  suspendPaper,
  reinstatePaper,
  approvePaper,
  rejectPaper,
  listLoginConfigs,
  getLoginConfig,
  saveLoginConfig,
  publishLoginConfig,
  restoreLoginConfig,
  listAudit,
  platformConfig,
  updatePlatformConfig,
  featureFlags,
  listInvoices,
  getInvoice,
  releasePayout,
  refundInvoice,
  getTeacherConfig,
  updateTeacherConfig,
  getStudentConfig,
  updateStudentConfig,
  getTeacherConfigForTeacher,
  updateTeacherConfigForTeacher,
  getStudentConfigForTeacher,
  updateStudentConfigForTeacher,
  getStudentConfigForMembership,
  updateStudentConfigForMembership,
  getStudentConfigForTeacherStudent,
  updateStudentConfigForTeacherStudent,
  getTeacherStudentConfigForTeacher,
  updateTeacherStudentConfigForTeacher,
  updateFeatureFlags,
  listNotificationTemplates,
  updateNotificationTemplate,
  previewNotificationTemplate,
  impersonate,
  listCoupons,
  saveCoupon,
  listCmsPages,
  updateCmsPage,
  listModerationFlags,
  resolveModerationFlag,
}
