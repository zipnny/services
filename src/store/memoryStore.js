const fs = require('fs')
const path = require('path')
const {
  createSeed,
  createMinimalSeed,
  FULL_ADMIN_PERMS,
  SUPER_PERMS,
  SUB_ADMIN_PERMS,
  DEFAULT_ADMIN_LIMITS,
  SUPER_ADMIN_PHONE,
} = require('../data/seed')
const config = require('../config')

const RUNTIME_PATH = path.join(__dirname, '../data/runtime.json')

/** @type {ReturnType<typeof createSeed>} */
let state = createMinimalSeed(config.superAdminPhone)
let dbSaveTimer = null
let dbSaveChain = Promise.resolve()

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function load() {
  // Demo / JSON mode only. Postgres mode uses async init().
  if (config.useDatabase) return
  if (!config.persistJson) {
    state = createSeed()
    return
  }
  try {
    if (fs.existsSync(RUNTIME_PATH)) {
      state = JSON.parse(fs.readFileSync(RUNTIME_PATH, 'utf8'))
      return
    }
  } catch {
    // fall through to seed
  }
  state = createSeed()
  persist()
}

function scheduleDbSave() {
  if (!config.useDatabase) return
  if (dbSaveTimer) clearTimeout(dbSaveTimer)
  dbSaveTimer = setTimeout(() => {
    dbSaveTimer = null
    const snapshot = clone(state)
    dbSaveChain = dbSaveChain
      .then(async () => {
        const appState = require('../db/appState')
        await appState.saveState(snapshot)
      })
      .catch((err) => {
        console.error('[store] failed to persist app_state', err.message || err)
      })
  }, 50)
}

function persist() {
  if (config.useDatabase) {
    scheduleDbSave()
    return
  }
  if (!config.persistJson) return
  fs.mkdirSync(path.dirname(RUNTIME_PATH), { recursive: true })
  fs.writeFileSync(RUNTIME_PATH, JSON.stringify(state, null, 2))
}

/** Boot hook: hydrate from Postgres when DATABASE_URL is set. */
async function init() {
  if (!config.useDatabase) {
    load()
    ensureCollections()
    return { mode: config.persistJson ? 'json' : 'memory-demo' }
  }
  const appState = require('../db/appState')
  await appState.ensureSchema()
  const loaded = await appState.loadState()
  if (loaded && loaded.memberships) {
    state = loaded
  } else {
    state = createMinimalSeed(config.superAdminPhone)
    await appState.saveState(state)
  }
  ensureCollections()
  await appState.syncSuperAdmin(config.superAdminPhone)
  return { mode: 'postgres', superAdminPhone: config.superAdminPhone }
}

async function flush() {
  if (!config.useDatabase) return
  if (dbSaveTimer) {
    clearTimeout(dbSaveTimer)
    dbSaveTimer = null
  }
  const appState = require('../db/appState')
  await appState.saveState(clone(state))
}

function getState() {
  return state
}

function normalizePhone(phone) {
  const raw = String(phone || '').replace(/\D/g, '')
  const digits = raw.slice(-10)
  if (raw === '783819655' || digits === '783819655') return SUPER_ADMIN_PHONE
  return digits.length === 10 ? digits : raw
}

function normalizeMembership(m) {
  if (m.role !== 'admin' && m.role !== 'sub_admin' && m.role !== 'super_admin') return m
  const base =
    m.role === 'super_admin' ? SUPER_PERMS : m.role === 'sub_admin' ? SUB_ADMIN_PERMS : FULL_ADMIN_PERMS
  return {
    ...m,
    permissions: { ...base, ...(m.permissions || {}), ...(m.role !== 'super_admin' ? { createAdmins: false } : {}) },
    limits: {
      ...DEFAULT_ADMIN_LIMITS,
      ...(m.limits || {}),
      ...(m.role === 'super_admin' ? { teacherLimit: null, userLimit: null } : {}),
    },
  }
}

function membershipsForPhone(phone) {
  const digits = normalizePhone(phone)
  const alt = String(phone || '').replace(/\D/g, '')
  return state.memberships.filter(
    (m) =>
      m.active &&
      (m.phone === digits || m.phone === alt || (alt.length >= 9 && m.phone.endsWith(alt)))
  )
}

function getPublishedLoginConfig(tenant) {
  const key = (tenant || '').trim().toLowerCase() || '_platform'
  const row = state.loginConfigs[key] || (key !== '_platform' ? null : state.loginConfigs._platform)
  if (!row) return { error: 'Unknown tenant subdomain', code: 'TENANT_NOT_FOUND' }
  if (!row.active) return { error: 'Tenant is inactive or suspended', code: 'TENANT_INACTIVE' }
  return { ...clone(row), configVersion: row.version }
}

function findOrg(tenantId, tenant) {
  return state.orgs.find((o) => o.id === tenantId || o.id === `org-${tenant}`)
}

function membershipsForLoginTenant(phone, cfg, tenant) {
  const all = membershipsForPhone(phone)
  if (!tenant || cfg.tenantId === 'platform') return all
  const sub = tenant.toLowerCase()
  return all.filter(
    (m) =>
      m.institutionId === cfg.tenantId ||
      m.institutionId === `org-${sub}` ||
      m.institutionName.toLowerCase().includes(sub)
  )
}

function assertMappedLoginAllowed(phone, tenant) {
  const digits = normalizePhone(phone)
  const sub = (tenant || '').trim().toLowerCase()
  const cfg = getPublishedLoginConfig(sub)
  if (cfg.error) {
    const err = new Error(cfg.error)
    err.code = cfg.code
    err.status = 404
    throw err
  }

  const org = cfg.tenantId !== 'platform' ? findOrg(cfg.tenantId, sub) : undefined
  const enforceTenantMap = Boolean(sub) && cfg.tenantId !== 'platform' && Boolean(org?.whitelisted)

  if (enforceTenantMap) {
    const tenantMems = membershipsForLoginTenant(digits, cfg, sub)
    if (!tenantMems.length) {
      const err = new Error('LOGIN_NOT_MAPPED_TENANT')
      err.code = 'LOGIN_NOT_MAPPED_TENANT'
      err.status = 403
      throw err
    }
    return { digits, cfg, memberships: tenantMems }
  }

  const all = membershipsForPhone(digits)
  if (!all.length) {
    const err = new Error('LOGIN_NOT_MAPPED')
    err.code = 'LOGIN_NOT_MAPPED'
    err.status = 403
    throw err
  }
  return { digits, cfg, memberships: all }
}

/** Auto-enroll unmapped phone as student when Admin enabled openStudentLogin. Never creates teachers. */
function ensureOpenStudentMembership(phone, tenant) {
  ensureCollections()
  const digits = normalizePhone(phone)
  const sub = (tenant || '').trim().toLowerCase()
  const cfg = getPublishedLoginConfig(sub)
  if (cfg.error) {
    const err = new Error(cfg.error)
    err.code = cfg.code
    err.status = 404
    throw err
  }

  let institutionId = cfg.tenantId || 'platform'
  let institutionName = cfg.tenantName || cfg.branding?.header?.fallbackText || 'Platform'
  let subdomain = sub || undefined

  if (institutionId !== 'platform') {
    const org = findOrg(institutionId, sub)
    if (org) {
      institutionId = org.id
      institutionName = org.name
      subdomain = org.subdomain || sub || undefined
    }
  }

  const existing = membershipsForPhone(digits).find(
    (m) => m.active && m.role === 'student' && m.institutionId === institutionId
  )
  if (existing) return clone(existing)

  const staff = state.memberships.find(
    (m) =>
      m.active &&
      m.institutionId === institutionId &&
      (m.role === 'admin' || m.role === 'sub_admin')
  )
  if (staff) {
    const usage = adminUsage(staff)
    if (usage.userLimit != null && usage.users >= usage.userLimit) {
      const err = new Error(`Student limit reached (${usage.users}/${usage.userLimit})`)
      err.status = 400
      err.code = 'LIMIT_REACHED'
      throw err
    }
  }

  return upsertMembership({
    phone: digits,
    name: `Student ${digits.slice(-4)}`,
    institutionId,
    institutionName,
    subdomain,
    role: 'student',
    active: true,
  })
}

function resolveLoginMemberships(phone, tenant, { preferredRole, allowOpenStudent } = {}) {
  try {
    return assertMappedLoginAllowed(phone, tenant)
  } catch (e) {
    const canOpen =
      allowOpenStudent &&
      (e.code === 'LOGIN_NOT_MAPPED' || e.code === 'LOGIN_NOT_MAPPED_TENANT') &&
      (!preferredRole || preferredRole === 'student')
    if (!canOpen) throw e
    const membership = ensureOpenStudentMembership(phone, tenant)
    const digits = normalizePhone(phone)
    const sub = (tenant || '').trim().toLowerCase()
    const cfg = getPublishedLoginConfig(sub)
    if (cfg.error) {
      const err = new Error(cfg.error)
      err.code = cfg.code
      err.status = 404
      throw err
    }
    return { digits, cfg, memberships: [membership] }
  }
}

function appendAudit({ action, summaryEn, summaryHi, target, actor }) {
  const row = {
    id: `aud-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    at: Date.now(),
    actorId: actor?.id || 'system',
    actorName: actor?.name || 'System',
    actorRole: actor?.role || 'system',
    action,
    summaryEn,
    summaryHi,
    target,
  }
  state.audit.unshift(row)
  if (state.audit.length > 200) state.audit = state.audit.slice(0, 200)
  persist()
  return row
}

function upsertMembership(row) {
  const digits = normalizePhone(row.phone)
  const next = normalizeMembership({
    id: row.id || `mem-${Date.now()}`,
    phone: digits.length === 10 ? digits : String(row.phone).replace(/\D/g, ''),
    name: row.name,
    institutionId: row.institutionId,
    institutionName: row.institutionName,
    subdomain: row.subdomain,
    role: row.role,
    active: row.active !== false,
    permissions: row.permissions,
    limits: row.limits,
    createdAt: row.createdAt || Date.now(),
    createdByPhone: row.createdByPhone ? normalizePhone(row.createdByPhone) : undefined,
    onboarderPhones: Array.isArray(row.onboarderPhones)
      ? [...new Set(row.onboarderPhones.map((p) => normalizePhone(p)).filter(Boolean))]
      : undefined,
  })
  const i = state.memberships.findIndex(
    (m) => m.phone === next.phone && m.institutionId === next.institutionId && m.role === next.role
  )
  if (i >= 0) {
    const prev = state.memberships[i]
    next.id = prev.id
    next.createdAt = prev.createdAt
    // Accumulate onboarders so a second teacher can also unlock their content.
    const phones = new Set([
      ...(prev.onboarderPhones || []),
      ...(next.onboarderPhones || []),
      prev.createdByPhone,
      next.createdByPhone,
    ].filter(Boolean).map((p) => normalizePhone(p)))
    next.onboarderPhones = [...phones]
    if (!next.createdByPhone) next.createdByPhone = prev.createdByPhone
    state.memberships[i] = next
  } else {
    if (next.createdByPhone) {
      next.onboarderPhones = [...new Set([...(next.onboarderPhones || []), next.createdByPhone])]
    }
    state.memberships.unshift(next)
  }
  persist()
  return clone(next)
}

function updateMembershipPolicy(id, patch) {
  const i = state.memberships.findIndex((m) => m.id === id)
  if (i < 0) return null
  const cur = state.memberships[i]
  const mergedPerms = {
    ...FULL_ADMIN_PERMS,
    ...(cur.permissions || {}),
    ...(patch.permissions || {}),
  }
  if (cur.role === 'admin' || cur.role === 'sub_admin') mergedPerms.createAdmins = false
  state.memberships[i] = normalizeMembership({
    ...cur,
    active: patch.active ?? cur.active,
    permissions: mergedPerms,
    limits: { ...DEFAULT_ADMIN_LIMITS, ...(cur.limits || {}), ...(patch.limits || {}) },
  })
  persist()
  return clone(state.memberships[i])
}

function deactivateMembership(id) {
  const i = state.memberships.findIndex((m) => m.id === id)
  if (i < 0) return null
  state.memberships[i] = { ...state.memberships[i], active: false }
  persist()
  return clone(state.memberships[i])
}

function createSession(user, ttlMs) {
  const token = `tok_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`
  state.sessions[token] = {
    user: clone(user),
    expiresAt: Date.now() + ttlMs,
  }
  persist()
  return token
}

function getSession(token) {
  if (!token) return null
  const row = state.sessions[token]
  if (!row) return null
  if (row.expiresAt < Date.now()) {
    delete state.sessions[token]
    persist()
    return null
  }
  return clone(row.user)
}

function countByRole() {
  const out = {}
  for (const m of state.memberships.filter((x) => x.active)) {
    out[m.role] = (out[m.role] || 0) + 1
  }
  return out
}

function defaultBlueprint() {
  return config.useDatabase
    ? createMinimalSeed(config.superAdminPhone)
    : createSeed()
}

function ensureCollections() {
  const blueprint = defaultBlueprint()
  if (!state.teachers) state.teachers = []
  if (!state.papers) state.papers = []
  if (!state.invoices) state.invoices = []
  if (!state.attempts) state.attempts = []
  if (!state.entitlements) state.entitlements = []
  if (!state.coupons) state.coupons = []
  if (!state.moderationFlags) state.moderationFlags = []
  if (!state.hiddenPaperIds) state.hiddenPaperIds = []
  if (!state.cmsPages) state.cmsPages = []
  if (!state.notificationTemplates) state.notificationTemplates = []
  if (!state.notificationTemplates.length && !config.useDatabase) {
    state.notificationTemplates = clone(blueprint.notificationTemplates || [])
  }
  if (!state.supportTickets) state.supportTickets = []
  if (!state.planTemplates) state.planTemplates = []
  if (!state.planTemplates.length && !config.useDatabase) {
    state.planTemplates = clone(blueprint.planTemplates || [])
  }
  if (!state.loginConfigDrafts) state.loginConfigDrafts = {}
  if (!state.platformConfig) state.platformConfig = blueprint.platformConfig
  if (!state.featureFlags) state.featureFlags = blueprint.featureFlags
  // One-time: hide mock-only student surfaces until catalog APIs exist.
  if (!state.featureFlagStudentMockOffV1) {
    state.featureFlags = {
      ...state.featureFlags,
      referrals: false,
      streaks: false,
      challenges: false,
    }
    state.featureFlagStudentMockOffV1 = true
    persist()
  }
  if ((!state.signupFields || !state.signupFields.length) && !config.useDatabase) {
    state.signupFields = clone(blueprint.signupFields || [])
  }
  if (!state.signupFields) state.signupFields = []
  if (!state.institutionConfigs) state.institutionConfigs = {}
  if (!state.teacherStudentConfigs) state.teacherStudentConfigs = {}
  if (!state.studentUserConfigs) state.studentUserConfigs = {}
  if (!state.studentConfigDefaults) {
    state.studentConfigDefaults = defaultStudentConfig()
  }
  if (!state.objections) state.objections = []
  if (!state.teacherRatings) state.teacherRatings = {}
  if (!state.wishlists) state.wishlists = {}
  if (!state.waitlists) state.waitlists = []
  if (!state.discussions) state.discussions = {}
  if (!state.series) state.series = []
  if (!state.seriesEnrollments) state.seriesEnrollments = []
  if (!state.studyPlans) state.studyPlans = []
  if (!state.studyPlanEnrollments) state.studyPlanEnrollments = []
  if (!state.flashcardReviews) state.flashcardReviews = []
}

const SIGNUP_FIELD_SEED = [
  { id: 'class', labelEn: 'Class / Grade', labelHi: 'कक्षा', enabled: true, required: true },
  { id: 'board', labelEn: 'Board', labelHi: 'बोर्ड', enabled: true, required: false },
  { id: 'city', labelEn: 'City', labelHi: 'शहर', enabled: true, required: false },
  {
    id: 'parentPhone',
    labelEn: 'Parent phone',
    labelHi: 'अभिभावक फ़ोन',
    enabled: true,
    required: false,
  },
]

function normalizeSignupFields(list) {
  const byId = Object.fromEntries(SIGNUP_FIELD_SEED.map((s) => [s.id, { ...s }]))
  if (Array.isArray(list)) {
    for (const row of list) {
      if (row?.id && byId[row.id]) {
        byId[row.id] = {
          ...byId[row.id],
          enabled: Boolean(row.enabled),
          required: Boolean(row.enabled) && Boolean(row.required),
          labelEn: String(row.labelEn || byId[row.id].labelEn),
          labelHi: String(row.labelHi || byId[row.id].labelHi),
        }
      }
    }
  }
  return SIGNUP_FIELD_SEED.map((s) => byId[s.id])
}

function listSignupFields() {
  ensureCollections()
  return clone(normalizeSignupFields(state.signupFields))
}

function listEnabledSignupFields() {
  return listSignupFields().filter((f) => f.enabled)
}

function setSignupFields(list) {
  ensureCollections()
  state.signupFields = normalizeSignupFields(list)
  persist()
  return clone(state.signupFields)
}

function listOrgs() {
  ensureCollections()
  return clone(state.orgs)
}

function getOrg(orgId) {
  return clone(state.orgs.find((o) => o.id === orgId) || null)
}

function updateOrg(orgId, patch) {
  const i = state.orgs.findIndex((o) => o.id === orgId)
  if (i < 0) return { org: null, errors: ['Org not found'] }
  if (patch.brand && !/^#[0-9A-Fa-f]{6}$/.test(String(patch.brand).trim())) {
    return { org: clone(state.orgs[i]), errors: ['Brand must be a hex color like #0F6B5C'] }
  }
  if (patch.logoText !== undefined && !String(patch.logoText).trim()) {
    return { org: clone(state.orgs[i]), errors: ['Logo text required'] }
  }
  if (patch.name !== undefined && !String(patch.name).trim()) {
    return { org: clone(state.orgs[i]), errors: ['Name required'] }
  }
  state.orgs[i] = {
    ...state.orgs[i],
    ...patch,
    brand: patch.brand?.trim?.() || patch.brand || state.orgs[i].brand,
    logoText: patch.logoText?.trim?.() || patch.logoText || state.orgs[i].logoText,
    name: patch.name?.trim?.() || patch.name || state.orgs[i].name,
    tagline: patch.tagline !== undefined ? String(patch.tagline).trim() : state.orgs[i].tagline,
  }
  persist()
  return { org: clone(state.orgs[i]), errors: [] }
}

function toggleOrgWhitelist(orgId) {
  const i = state.orgs.findIndex((o) => o.id === orgId)
  if (i < 0) return null
  state.orgs[i] = { ...state.orgs[i], whitelisted: !state.orgs[i].whitelisted }
  persist()
  return clone(state.orgs[i])
}

function ensureOrg(org) {
  if (!org?.id) return
  const i = state.orgs.findIndex((o) => o.id === org.id)
  if (i >= 0) {
    state.orgs[i] = {
      ...state.orgs[i],
      name: org.name || state.orgs[i].name,
      subdomain: org.subdomain || state.orgs[i].subdomain,
      whitelisted: org.whitelisted !== undefined ? org.whitelisted : state.orgs[i].whitelisted,
    }
    persist()
    return clone(state.orgs[i])
  }
  const row = {
    id: org.id,
    name: org.name || org.id,
    subdomain: org.subdomain || undefined,
    whitelisted: org.whitelisted !== false,
    brand: org.brand || '#0F6B5C',
    logoText: org.logoText || (org.name || 'ORG').slice(0, 3).toUpperCase(),
    tagline: org.tagline || '',
    hidePoweredBy: Boolean(org.hidePoweredBy),
  }
  state.orgs.push(row)
  persist()
  return clone(row)
}

function findOrgBySubdomain(subdomain) {
  const key = String(subdomain || '')
    .trim()
    .toLowerCase()
  if (!key) return null
  return clone(state.orgs.find((o) => (o.subdomain || '').toLowerCase() === key) || null)
}

function findLoginConfigKey(subdomain) {
  const key = String(subdomain || '')
    .trim()
    .toLowerCase()
  if (!key) return null
  if (state.loginConfigs[key]) return key
  return null
}

/** Create / refresh published login-config for a tenant subdomain (multi-tenant portal). */
function registerTenantLoginConfig({ subdomain, tenantId, tenantName }) {
  ensureCollections()
  const key = String(subdomain || '')
    .trim()
    .toLowerCase()
  if (!key) {
    const err = new Error('Subdomain required')
    err.status = 400
    err.code = 'INVALID_SUBDOMAIN'
    throw err
  }
  const reserved = ['_platform', 'www', 'api', 'admin', 'platform']
  if (reserved.includes(key)) {
    const err = new Error('Reserved subdomain')
    err.status = 400
    err.code = 'INVALID_SUBDOMAIN'
    throw err
  }
  const existing = state.loginConfigs[key]
  const platform = state.loginConfigs._platform || createSeed().loginConfigs._platform
  const next = {
    ...clone(platform),
    ...(existing || {}),
    subdomain: key,
    tenantId,
    tenantName: tenantName || key,
    status: 'published',
    active: true,
    version: existing ? existing.version : 1,
    updatedAt: Date.now(),
    branding: {
      header: {
        ...(platform.branding?.header || {}),
        ...(existing?.branding?.header || {}),
        fallbackText: (tenantName || key).slice(0, 8),
      },
    },
    loginContent: {
      leftSection: {
        ...(platform.loginContent?.leftSection || {}),
        ...(existing?.loginContent?.leftSection || {}),
        chip: tenantName || key,
        heading: `Welcome to ${tenantName || key}`,
        subheading: tenantName || key,
      },
      form: {
        ...(platform.loginContent?.form || {}),
        ...(existing?.loginContent?.form || {}),
        heading: 'Login with OTP',
        description: 'Use your registered mobile. Demo OTP: 123456',
      },
    },
    copyrightText: `© ${new Date().getFullYear()} ${tenantName || key}. All rights reserved.`,
  }
  state.loginConfigs[key] = next
  persist()
  return clone(next)
}

function countTeachersForInstitution(institutionId) {
  return state.memberships.filter(
    (m) => m.active && m.institutionId === institutionId && m.role === 'teacher'
  ).length
}

function countUsersForInstitution(institutionId) {
  return state.memberships.filter(
    (m) =>
      m.active &&
      m.institutionId === institutionId &&
      (m.role === 'student' || m.role === 'parent')
  ).length
}

function adminUsage(admin) {
  const institutionId = admin.institutionId
  return {
    teachers: countTeachersForInstitution(institutionId),
    users: countUsersForInstitution(institutionId),
    teacherLimit: admin.limits?.teacherLimit ?? null,
    userLimit: admin.limits?.userLimit ?? null,
  }
}

function listTeachers({ institutionId } = {}) {
  ensureCollections()
  let rows = state.teachers.map((t) => ({ ...t, ...normalizeTeacherLimits(t) }))
  if (institutionId && institutionId !== 'platform') {
    rows = rows.filter((t) => t.orgId === institutionId)
  }
  return clone(rows)
}

function listInstitutionMemberships({ institutionId, role, activeOnly = true } = {}) {
  let rows = state.memberships.slice()
  if (institutionId && institutionId !== 'platform') {
    rows = rows.filter((m) => m.institutionId === institutionId)
  }
  if (role) rows = rows.filter((m) => m.role === role)
  if (activeOnly) rows = rows.filter((m) => m.active)
  return rows.map(clone)
}

function findTeacherByPhone(phone) {
  ensureCollections()
  const digits = normalizePhone(phone)
  return state.teachers.find((t) => normalizePhone(t.phone) === digits) || null
}

function limitsFromPlan(plan) {
  ensureCollections()
  const platform = getPlatformConfig()
  const tpl = state.planTemplates.find((p) => p.id === plan)
  if (tpl) {
    const allowPaidTests = plan !== 'Free'
    const languages = Array.isArray(tpl.languages) && tpl.languages.length
      ? tpl.languages.filter((l) => (platform.languages || []).includes(l))
      : [...(platform.languages || ['en', 'hi'])]
    const categories = Array.isArray(tpl.categories) && tpl.categories.length
      ? tpl.categories.filter((c) => (platform.categories || []).includes(c))
      : [...(platform.categories || [])]
    return {
      allowPaidTests,
      maxActiveTests: Math.max(1, Number(tpl.maxActiveTests) || 1),
      priceMin: allowPaidTests ? Math.max(0, Number(tpl.priceMin) || 0) : 0,
      priceMax: allowPaidTests ? Math.max(0, Number(tpl.priceMax) || 0) : 0,
      forceBilingual: tpl.forceBilingual !== false,
      languages: languages.length ? languages : ['en'],
      categories: categories.length ? categories : [...(platform.categories || [])].slice(0, 1),
    }
  }
  if (plan === 'Free') {
    return {
      allowPaidTests: false,
      maxActiveTests: 3,
      priceMin: 0,
      priceMax: 0,
      forceBilingual: true,
      languages: [...(platform.languages || ['en', 'hi'])],
      categories: [...(platform.categories || [])].slice(0, 4),
    }
  }
  if (plan === 'Institute') {
    return {
      allowPaidTests: true,
      maxActiveTests: 50,
      priceMin: 0,
      priceMax: 4999,
      forceBilingual: true,
      languages: [...(platform.languages || ['en', 'hi'])],
      categories: [...(platform.categories || [])],
    }
  }
  return {
    allowPaidTests: true,
    maxActiveTests: 10,
    priceMin: 0,
    priceMax: 999,
    forceBilingual: true,
    languages: [...(platform.languages || ['en', 'hi'])],
    categories: [...(platform.categories || [])],
  }
}

function normalizeTeacherLimits(input = {}) {
  const fallback = limitsFromPlan(input.plan)
  const allowPaidTests =
    input.allowPaidTests != null ? Boolean(input.allowPaidTests) : fallback.allowPaidTests
  const maxActiveTests = Math.max(1, Number(input.maxActiveTests ?? fallback.maxActiveTests) || 1)
  let priceMin = Math.max(0, Number(input.priceMin ?? fallback.priceMin) || 0)
  let priceMax = Math.max(0, Number(input.priceMax ?? fallback.priceMax) || 0)
  if (!allowPaidTests) {
    priceMin = 0
    priceMax = 0
  } else if (priceMin > priceMax) {
    const t = priceMin
    priceMin = priceMax
    priceMax = t
  }
  const forceBilingual =
    input.forceBilingual != null ? Boolean(input.forceBilingual) : Boolean(fallback.forceBilingual)
  const languages =
    Array.isArray(input.languages) && input.languages.length
      ? [...input.languages]
      : [...(fallback.languages || ['en'])]
  const categories =
    Array.isArray(input.categories) && input.categories.length
      ? [...input.categories]
      : [...(fallback.categories || [])]
  return {
    allowPaidTests,
    maxActiveTests,
    priceMin,
    priceMax,
    forceBilingual,
    languages,
    categories,
  }
}

function upsertTeacher(row) {
  ensureCollections()
  const digits = normalizePhone(row.phone)
  const limits = normalizeTeacherLimits(row)
  const next = {
    // Preserve public profile / rating fields when provided
    ...row,
    id: row.id || `t-${Date.now()}`,
    name: row.name,
    phone: digits,
    plan: row.plan,
    orgId: row.orgId,
    kycVerified: Boolean(row.kycVerified),
    status: row.status || 'active',
    invitedAt: row.invitedAt,
    ...limits,
  }
  const i = state.teachers.findIndex((t) => t.id === next.id || normalizePhone(t.phone) === digits)
  if (i >= 0) {
    next.id = state.teachers[i].id
    state.teachers[i] = { ...state.teachers[i], ...next }
  } else {
    state.teachers.unshift(next)
  }
  persist()
  return clone(state.teachers.find((t) => t.id === next.id))
}

function setTeacherKyc(teacherId, verified) {
  ensureCollections()
  const i = state.teachers.findIndex((t) => t.id === teacherId)
  if (i < 0) return null
  state.teachers[i] = { ...state.teachers[i], kycVerified: Boolean(verified) }
  persist()
  return clone(state.teachers[i])
}

function setTeacherPlan(teacherId, plan) {
  ensureCollections()
  const i = state.teachers.findIndex((t) => t.id === teacherId)
  if (i < 0) return null
  const limits = limitsFromPlan(plan)
  state.teachers[i] = { ...state.teachers[i], plan, ...limits }
  persist()
  return clone(state.teachers[i])
}

function setTeacherLimits(teacherId, patch) {
  ensureCollections()
  const i = state.teachers.findIndex((t) => t.id === teacherId)
  if (i < 0) return null
  const current = state.teachers[i]
  const limits = normalizeTeacherLimits({
    ...current,
    ...patch,
    plan: patch.plan || patch.planId || current.plan,
  })
  state.teachers[i] = {
    ...current,
    ...limits,
    plan: patch.plan || patch.planId || current.plan,
  }
  persist()
  return clone(state.teachers[i])
}

function getTeacher(teacherId) {
  ensureCollections()
  return clone(state.teachers.find((t) => t.id === teacherId) || null)
}

function setTeacherStatus(teacherId, status, extra = {}) {
  ensureCollections()
  const i = state.teachers.findIndex((t) => t.id === teacherId)
  if (i < 0) return null
  const next = { ...state.teachers[i], status, ...extra }
  if (status !== 'suspended') {
    delete next.suspendReason
    delete next.suspendedAt
    delete next.suspendedBy
  }
  state.teachers[i] = next
  persist()
  return clone(state.teachers[i])
}

function getPaper(paperId) {
  ensureCollections()
  return clone(state.papers.find((p) => p.id === paperId) || null)
}

function upsertPaper(row) {
  ensureCollections()
  const i = state.papers.findIndex((p) => p.id === row.id)
  if (i >= 0) {
    state.papers[i] = { ...row }
  } else {
    state.papers.unshift({ ...row })
  }
  persist()
  return clone(state.papers.find((p) => p.id === row.id))
}

function paperStatus(p) {
  return p.status || 'live'
}

function listAdminPapers({ institutionId, status, teacherId } = {}) {
  ensureCollections()
  let all = state.papers.slice()
  if (institutionId && institutionId !== 'platform') {
    all = all.filter((p) => p.orgId === institutionId)
  }

  const counts = {
    all: all.length,
    live: all.filter((p) => paperStatus(p) === 'live').length,
    suspended: all.filter((p) => paperStatus(p) === 'suspended').length,
    draft: all.filter((p) => paperStatus(p) === 'draft').length,
    in_review: all.filter((p) => paperStatus(p) === 'in_review').length,
    rejected: all.filter((p) => paperStatus(p) === 'rejected').length,
  }

  const byTeacherMap = new Map()
  for (const p of all) {
    const tid = p.ownerTeacherId || p.teacherId || p.teacherName || 'unknown'
    const row = byTeacherMap.get(tid) || {
      teacherId: tid,
      teacherName: p.teacherName || 'Unknown',
      total: 0,
      live: 0,
      suspended: 0,
    }
    row.total += 1
    if (paperStatus(p) === 'live') row.live += 1
    if (paperStatus(p) === 'suspended') row.suspended += 1
    byTeacherMap.set(tid, row)
  }

  let papers = all
  if (status && status !== 'all') {
    papers = papers.filter((p) => paperStatus(p) === status)
  }
  if (teacherId) {
    papers = papers.filter(
      (p) => p.ownerTeacherId === teacherId || p.teacherId === teacherId || p.teacherName === teacherId
    )
  }

  papers = papers
    .slice()
    .sort((a, b) => String(a.teacherName || '').localeCompare(String(b.teacherName || '')))

  return {
    papers: papers.map(clone),
    counts,
    byTeacher: [...byTeacherMap.values()].sort((a, b) => a.teacherName.localeCompare(b.teacherName)),
  }
}

function listInReviewPapers({ institutionId } = {}) {
  ensureCollections()
  let rows = state.papers.filter((p) => paperStatus(p) === 'in_review')
  if (institutionId && institutionId !== 'platform') {
    rows = rows.filter((p) => p.orgId === institutionId)
  }
  return rows
    .slice()
    .sort((a, b) => (b.submittedForReviewAt || 0) - (a.submittedForReviewAt || 0))
    .map(clone)
}

function countLivePapersForTeacher(teacherId) {
  ensureCollections()
  return state.papers.filter(
    (p) =>
      paperStatus(p) === 'live' &&
      (p.ownerTeacherId === teacherId || p.teacherId === teacherId)
  ).length
}

function listInvoices({ institutionId } = {}) {
  ensureCollections()
  let rows = state.invoices.slice()
  if (institutionId && institutionId !== 'platform') {
    const paperIds = new Set(
      state.papers.filter((p) => p.orgId === institutionId).map((p) => p.id)
    )
    const teacherNames = new Set(
      state.teachers.filter((t) => t.orgId === institutionId).map((t) => t.name)
    )
    rows = rows.filter((i) => paperIds.has(i.paperId) || teacherNames.has(i.teacherName))
  }
  return rows.map(clone)
}

function getInvoice(id) {
  ensureCollections()
  const row = state.invoices.find((i) => i.id === id)
  return row ? clone(row) : null
}

function upsertInvoice(row) {
  ensureCollections()
  const i = state.invoices.findIndex((x) => x.id === row.id)
  if (i >= 0) state.invoices[i] = clone(row)
  else state.invoices.push(clone(row))
  persist()
  return clone(row)
}

function revokeEntitlement(userId, paperId) {
  ensureCollections()
  const before = state.entitlements.length
  state.entitlements = state.entitlements.filter(
    (e) => !(e.userId === userId && e.paperId === paperId)
  )
  if (state.entitlements.length !== before) persist()
}

function upsertEntitlement(row) {
  ensureCollections()
  const next = {
    id: row.id || `ent-${Date.now()}`,
    userId: row.userId,
    paperId: row.paperId,
    amountInr: Math.max(0, Number(row.amountInr) || 0),
    unlockedAt: row.unlockedAt || Date.now(),
    status: row.status || 'unlocked',
  }
  const i = state.entitlements.findIndex(
    (e) => e.userId === next.userId && e.paperId === next.paperId && e.status === 'unlocked'
  )
  if (i >= 0) {
    next.id = state.entitlements[i].id
    state.entitlements[i] = next
  } else {
    state.entitlements.unshift(next)
  }
  persist()
  return clone(next)
}

function incrementCouponUse(code) {
  ensureCollections()
  const c = String(code || '')
    .trim()
    .toUpperCase()
  const i = state.coupons.findIndex((x) => x.code === c)
  if (i < 0) return null
  state.coupons[i] = {
    ...state.coupons[i],
    usedCount: Math.max(0, Number(state.coupons[i].usedCount) || 0) + 1,
  }
  persist()
  return clone(state.coupons[i])
}

function listWishlistIds(userId) {
  ensureCollections()
  const row = state.wishlists[userId]
  return Array.isArray(row) ? [...row] : []
}

function toggleWishlistId(userId, paperId) {
  ensureCollections()
  const cur = listWishlistIds(userId)
  const i = cur.indexOf(paperId)
  let saved
  if (i >= 0) {
    cur.splice(i, 1)
    saved = false
  } else {
    cur.unshift(paperId)
    saved = true
  }
  state.wishlists[userId] = cur
  persist()
  return { saved, ids: [...cur] }
}

function listWaitlist(paperId) {
  ensureCollections()
  return state.waitlists.filter((w) => w.paperId === paperId).map(clone)
}

function findWaitlistEntry(userId, paperId) {
  ensureCollections()
  return clone(state.waitlists.find((w) => w.paperId === paperId && w.userId === userId) || null)
}

function joinWaitlist({ paperId, userId, userName }) {
  ensureCollections()
  const existing = findWaitlistEntry(userId, paperId)
  if (existing) return existing
  const entry = {
    id: `wl-${Date.now()}`,
    paperId,
    userId,
    userName: userName || 'Student',
    joinedAt: Date.now(),
  }
  state.waitlists.unshift(entry)
  persist()
  return clone(entry)
}

function leaveWaitlist(userId, paperId) {
  ensureCollections()
  const before = state.waitlists.length
  state.waitlists = state.waitlists.filter((w) => !(w.paperId === paperId && w.userId === userId))
  if (state.waitlists.length !== before) persist()
  return true
}

function listDiscussion(paperId) {
  ensureCollections()
  const rows = state.discussions[paperId] || []
  return rows.map(clone)
}

function addDiscussion(paperId, post) {
  ensureCollections()
  if (!state.discussions[paperId]) state.discussions[paperId] = []
  const row = {
    id: post.id || `disc-${Date.now()}`,
    userId: post.userId,
    userName: post.userName || 'Student',
    body: String(post.body || '').trim(),
    attemptId: post.attemptId,
    createdAt: post.createdAt || Date.now(),
  }
  state.discussions[paperId].unshift(row)
  if (state.discussions[paperId].length > 100) {
    state.discussions[paperId] = state.discussions[paperId].slice(0, 100)
  }
  persist()
  return clone(row)
}

function listSeries({ ownerTeacherId, status } = {}) {
  ensureCollections()
  let rows = state.series.slice()
  if (ownerTeacherId) {
    rows = rows.filter(
      (s) => s.ownerTeacherId === ownerTeacherId || s.teacherId === ownerTeacherId
    )
  }
  if (status && status !== 'all') {
    rows = rows.filter((s) => (s.status || 'draft') === status)
  }
  return rows
    .slice()
    .sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0))
    .map(clone)
}

function getSeries(id) {
  ensureCollections()
  return clone(state.series.find((s) => s.id === id) || null)
}

function upsertSeries(row) {
  ensureCollections()
  const next = { ...row }
  const i = state.series.findIndex((s) => s.id === next.id)
  if (i >= 0) state.series[i] = next
  else state.series.unshift(next)
  persist()
  return clone(state.series.find((s) => s.id === next.id))
}

function listSeriesEnrollments({ seriesId, userIds } = {}) {
  ensureCollections()
  let rows = state.seriesEnrollments.slice()
  if (seriesId) rows = rows.filter((e) => e.seriesId === seriesId)
  if (userIds?.length) {
    const set = new Set(userIds)
    rows = rows.filter((e) => set.has(e.userId))
  }
  return rows.map(clone)
}

function findSeriesEnrollment(userIds, seriesId) {
  ensureCollections()
  const set = userIds instanceof Set ? userIds : new Set(userIds || [])
  return clone(
    state.seriesEnrollments.find((e) => e.seriesId === seriesId && set.has(e.userId)) || null
  )
}

function upsertSeriesEnrollment(row) {
  ensureCollections()
  const i = state.seriesEnrollments.findIndex(
    (e) => e.seriesId === row.seriesId && e.userId === row.userId
  )
  if (i >= 0) state.seriesEnrollments[i] = { ...row }
  else state.seriesEnrollments.unshift({ ...row })
  persist()
  return clone(
    state.seriesEnrollments.find((e) => e.seriesId === row.seriesId && e.userId === row.userId)
  )
}

function listStudyPlans({ ownerTeacherId, status } = {}) {
  ensureCollections()
  let rows = state.studyPlans.slice()
  if (ownerTeacherId) {
    rows = rows.filter(
      (p) => p.ownerTeacherId === ownerTeacherId || p.teacherId === ownerTeacherId
    )
  }
  if (status && status !== 'all') {
    rows = rows.filter((p) => (p.status || 'draft') === status)
  }
  return rows
    .slice()
    .sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0))
    .map(clone)
}

function getStudyPlan(id) {
  ensureCollections()
  return clone(state.studyPlans.find((p) => p.id === id) || null)
}

function upsertStudyPlan(row) {
  ensureCollections()
  const next = { ...row }
  const i = state.studyPlans.findIndex((p) => p.id === next.id)
  if (i >= 0) state.studyPlans[i] = next
  else state.studyPlans.unshift(next)
  persist()
  return clone(state.studyPlans.find((p) => p.id === next.id))
}

function listStudyPlanEnrollments({ planId, userIds } = {}) {
  ensureCollections()
  let rows = state.studyPlanEnrollments.slice()
  if (planId) rows = rows.filter((e) => e.planId === planId)
  if (userIds?.length) {
    const set = new Set(userIds)
    rows = rows.filter((e) => set.has(e.userId))
  }
  return rows
    .slice()
    .sort((a, b) => (b.enrolledAt || 0) - (a.enrolledAt || 0))
    .map(clone)
}

function findStudyPlanEnrollment(userIds, planId) {
  ensureCollections()
  const set = userIds instanceof Set ? userIds : new Set(userIds || [])
  return clone(
    state.studyPlanEnrollments.find((e) => e.planId === planId && set.has(e.userId)) || null
  )
}

function upsertStudyPlanEnrollment(row) {
  ensureCollections()
  const i = state.studyPlanEnrollments.findIndex(
    (e) => e.planId === row.planId && e.userId === row.userId
  )
  if (i >= 0) state.studyPlanEnrollments[i] = { ...row }
  else state.studyPlanEnrollments.unshift({ ...row })
  persist()
  return clone(
    state.studyPlanEnrollments.find((e) => e.planId === row.planId && e.userId === row.userId)
  )
}

function listFlashcardReviews({ userIds } = {}) {
  ensureCollections()
  let rows = state.flashcardReviews.slice()
  if (userIds?.length) {
    const set = new Set(userIds)
    rows = rows.filter((r) => set.has(r.userId))
  }
  return rows.map(clone)
}

function getFlashcardReview(id) {
  ensureCollections()
  const row = state.flashcardReviews.find((r) => r.id === id)
  return row ? clone(row) : null
}

function upsertFlashcardReview(row) {
  ensureCollections()
  const i = state.flashcardReviews.findIndex((r) => r.id === row.id)
  if (i >= 0) state.flashcardReviews[i] = { ...row }
  else state.flashcardReviews.unshift({ ...row })
  persist()
  return clone(state.flashcardReviews.find((r) => r.id === row.id))
}

function defaultTeacherConfig() {
  const platform = getPlatformConfig()
  return {
    languages: [...(platform.languages || ['en', 'hi'])],
    forceBilingual: false,
    maxActiveTests: 10,
    usedTests: 0,
    categories: [...(platform.categories || [])],
    allowPaidTests: true,
    priceMin: 0,
    priceMax: 999,
    planId: 'Pro',
  }
}

const STUDENT_FEATURE_IDS = [
  'certificates',
  'leaderboards',
  'referrals',
  'guestAttempts',
  'studyPlans',
  'calculator',
  'midTestLang',
  'scratchPad',
  'streaks',
  'flashcards',
  'wallet',
  'pyqArchive',
  'cbtTutorial',
  'challenges',
  'discussion',
  'glossary',
]

function defaultStudentConfig() {
  return {
    allowPaidUnlocks: true,
    priceMin: 0,
    priceMax: 999,
    features: {},
  }
}

function studentFeatureDefaults() {
  ensureCollections()
  const flags = state.featureFlags || {}
  const out = {}
  for (const id of STUDENT_FEATURE_IDS) {
    out[id] = flags[id] !== false
  }
  return out
}

function getTeacherConfigDefaults() {
  ensureCollections()
  if (!state.teacherConfigDefaults) {
    state.teacherConfigDefaults = defaultTeacherConfig()
  }
  return clone(state.teacherConfigDefaults)
}

function setTeacherConfigDefaults(patch) {
  ensureCollections()
  const current = getTeacherConfigDefaults()
  const next = { ...current, ...(patch || {}) }
  state.teacherConfigDefaults = clone(next)
  persist()
  return clone(next)
}

function getStudentConfigDefaults() {
  ensureCollections()
  if (!state.studentConfigDefaults) {
    state.studentConfigDefaults = defaultStudentConfig()
  }
  return clone(state.studentConfigDefaults)
}

function setStudentConfigDefaults(patch) {
  ensureCollections()
  const current = getStudentConfigDefaults()
  const next = { ...current, ...(patch || {}) }
  state.studentConfigDefaults = clone(next)
  persist()
  return clone(next)
}

function getInstitutionConfig(institutionId) {
  ensureCollections()
  if (!institutionId || institutionId === 'platform') return { teacher: null, student: null }
  const row = state.institutionConfigs[institutionId] || {}
  return {
    teacher: row.teacher ? clone(row.teacher) : null,
    student: row.student ? clone(row.student) : null,
  }
}

function setInstitutionTeacherConfig(institutionId, patch) {
  ensureCollections()
  if (!institutionId || institutionId === 'platform') {
    return setTeacherConfigDefaults(patch)
  }
  const current = getInstitutionConfig(institutionId)
  const nextTeacher = { ...(current.teacher || {}), ...(patch || {}) }
  state.institutionConfigs[institutionId] = {
    teacher: clone(nextTeacher),
    student: current.student,
  }
  persist()
  return clone(nextTeacher)
}

function setInstitutionStudentConfig(institutionId, patch) {
  ensureCollections()
  if (!institutionId || institutionId === 'platform') {
    return setStudentConfigDefaults(patch)
  }
  const current = getInstitutionConfig(institutionId)
  const nextStudent = { ...(current.student || {}), ...(patch || {}) }
  state.institutionConfigs[institutionId] = {
    teacher: current.teacher,
    student: clone(nextStudent),
  }
  persist()
  return clone(nextStudent)
}

function getTeacherStudentConfig(teacherId) {
  ensureCollections()
  const row = state.teacherStudentConfigs[teacherId]
  return row ? clone(row) : null
}

function setTeacherStudentConfig(teacherId, patch) {
  ensureCollections()
  const current = getTeacherStudentConfig(teacherId) || {}
  const next = { ...current, ...(patch || {}) }
  state.teacherStudentConfigs[teacherId] = clone(next)
  persist()
  return clone(next)
}

function getStudentUserConfig(membershipId) {
  ensureCollections()
  const row = state.studentUserConfigs[membershipId]
  return row ? clone(row) : null
}

function setStudentUserConfig(membershipId, patch) {
  ensureCollections()
  const current = getStudentUserConfig(membershipId) || {}
  const next = { ...current, ...(patch || {}) }
  state.studentUserConfigs[membershipId] = clone(next)
  persist()
  return clone(next)
}

/** Clamp child teacher rails so they cannot loosen beyond parent ceilings. */
function clampTeacherConfig(local, parent) {
  const base = { ...parent, ...(local || {}) }
  const allowPaidTests =
    parent.allowPaidTests === false ? false : Boolean(base.allowPaidTests)
  let priceMin = Number(base.priceMin)
  let priceMax = Number(base.priceMax)
  let maxActiveTests = Math.max(1, Number(base.maxActiveTests) || 1)
  if (Number.isNaN(priceMin)) priceMin = parent.priceMin
  if (Number.isNaN(priceMax)) priceMax = parent.priceMax
  priceMin = Math.max(Number(parent.priceMin) || 0, priceMin)
  priceMax = Math.min(Number(parent.priceMax) || 0, Math.max(priceMin, priceMax))
  maxActiveTests = Math.min(Math.max(1, Number(parent.maxActiveTests) || 1), maxActiveTests)
  if (!allowPaidTests) {
    priceMin = 0
    priceMax = 0
  }
  const categories = Array.isArray(base.categories) && base.categories.length
    ? base.categories.filter((c) => (parent.categories || []).includes(c))
    : [...(parent.categories || [])]
  const languages = Array.isArray(base.languages) && base.languages.length
    ? base.languages.filter((l) => (parent.languages || []).includes(l))
    : [...(parent.languages || [])]
  return {
    ...parent,
    ...base,
    allowPaidTests,
    priceMin,
    priceMax,
    maxActiveTests,
    categories: categories.length ? categories : [...(parent.categories || [])],
    languages: languages.length ? languages : [...(parent.languages || [])],
    forceBilingual: Boolean(base.forceBilingual),
  }
}

function clampStudentConfig(local, parent) {
  const base = { ...parent, ...(local || {}) }
  const allowPaidUnlocks =
    parent.allowPaidUnlocks === false ? false : Boolean(base.allowPaidUnlocks)
  let priceMin = Number(base.priceMin)
  let priceMax = Number(base.priceMax)
  if (Number.isNaN(priceMin)) priceMin = parent.priceMin
  if (Number.isNaN(priceMax)) priceMax = parent.priceMax
  priceMin = Math.max(Number(parent.priceMin) || 0, priceMin)
  priceMax = Math.min(Number(parent.priceMax) || 0, Math.max(priceMin, priceMax))
  if (!allowPaidUnlocks) {
    priceMin = 0
    priceMax = 0
  }
  const features = {
    ...(parent.features || {}),
    ...((local && local.features) || {}),
  }
  return {
    allowPaidUnlocks,
    priceMin,
    priceMax,
    features,
  }
}

function mergeStudentFeatures(localFeatures) {
  return {
    ...studentFeatureDefaults(),
    ...(localFeatures || {}),
  }
}

/**
 * Resolve teacher rails for an institution (and optional per-teacher record).
 * Order: platform → institution → teacher record limits.
 */
function resolveTeacherConfig(institutionId, teacherId) {
  ensureCollections()
  const platform = getTeacherConfigDefaults()
  const inst = getInstitutionConfig(institutionId).teacher
  const afterInst = clampTeacherConfig(inst, platform)
  let source = inst ? 'institution' : 'platform'
  let local = inst
  let effective = afterInst
  let parent = platform

  if (teacherId) {
    const teacher = getTeacher(teacherId)
    if (teacher) {
      parent = afterInst
      local = {
        allowPaidTests: teacher.allowPaidTests,
        maxActiveTests: teacher.maxActiveTests,
        priceMin: teacher.priceMin,
        priceMax: teacher.priceMax,
        forceBilingual: teacher.forceBilingual,
        languages: teacher.languages,
        categories: teacher.categories,
        planId: teacher.plan,
      }
      effective = {
        ...clampTeacherConfig(local, afterInst),
        planId: teacher.plan || undefined,
      }
      source = 'teacher'
    }
  }

  return {
    effective: clone(effective),
    parent: clone(parent),
    local: local ? clone(local) : null,
    inheritedFrom: source,
    platform: clone(platform),
  }
}

/**
 * Resolve student unlock rails.
 * Order: platform → institution → teacher overlay → per-student overlay.
 * Second arg may be teacherId (legacy) or { teacherId, membershipId }.
 */
function resolveStudentConfig(institutionId, teacherIdOrOpts, maybeMembershipId) {
  ensureCollections()
  let teacherId
  let membershipId
  if (teacherIdOrOpts && typeof teacherIdOrOpts === 'object') {
    teacherId = teacherIdOrOpts.teacherId
    membershipId = teacherIdOrOpts.membershipId
  } else {
    teacherId = teacherIdOrOpts
    membershipId = maybeMembershipId
  }

  const platform = getStudentConfigDefaults()
  const inst = getInstitutionConfig(institutionId).student
  const afterInst = clampStudentConfig(inst, platform)
  let source = inst ? 'institution' : 'platform'
  let local = inst
  let effective = afterInst
  let parent = platform

  if (teacherId) {
    const teacherLocal = getTeacherStudentConfig(teacherId)
    if (teacherLocal) {
      parent = afterInst
      local = teacherLocal
      effective = clampStudentConfig(teacherLocal, afterInst)
      source = 'teacher'
    }
  }

  if (membershipId) {
    const studentLocal = getStudentUserConfig(membershipId)
    parent = effective
    if (studentLocal) {
      local = studentLocal
      effective = clampStudentConfig(studentLocal, parent)
      source = 'student'
    } else {
      local = null
    }
  }

  return {
    effective: clone(effective),
    parent: clone(parent),
    local: local ? clone(local) : null,
    inheritedFrom: source,
    platform: clone(platform),
  }
}

function listAttempts({ institutionId, paperIds, userIds } = {}) {
  ensureCollections()
  let rows = state.attempts.slice()
  if (paperIds) {
    const set = paperIds instanceof Set ? paperIds : new Set(paperIds)
    rows = rows.filter((a) => set.has(a.paperId))
  }
  if (userIds) {
    const set = userIds instanceof Set ? userIds : new Set(userIds)
    rows = rows.filter((a) => set.has(a.userId))
  }
  if (institutionId && institutionId !== 'platform' && !paperIds) {
    const orgPaperIds = new Set(
      state.papers.filter((p) => p.orgId === institutionId).map((p) => p.id)
    )
    rows = rows.filter((a) => orgPaperIds.has(a.paperId))
  }
  return rows.map(clone)
}

function getAttempt(id) {
  ensureCollections()
  return clone(state.attempts.find((a) => a.id === id) || null)
}

function upsertAttempt(row) {
  ensureCollections()
  const next = { ...row, id: row.id || `att-${Date.now()}` }
  const i = state.attempts.findIndex((a) => a.id === next.id)
  if (i >= 0) state.attempts[i] = next
  else state.attempts.unshift(next)
  persist()
  return clone(next)
}

function hasEntitlement(userIds, paperId) {
  ensureCollections()
  const ids = userIds instanceof Set ? userIds : new Set(userIds || [])
  return state.entitlements.some(
    (e) => e.paperId === paperId && e.status === 'unlocked' && ids.has(e.userId)
  )
}

function findOpenObjection(paperId, questionId, userId) {
  ensureCollections()
  return (
    clone(
      state.objections.find(
        (o) =>
          o.paperId === paperId &&
          o.questionId === questionId &&
          o.userId === userId &&
          (o.status === 'pending' || o.status === 'accepted')
      ) || null
    )
  )
}

function listObjections({ paperIds, status } = {}) {
  ensureCollections()
  let rows = state.objections.slice()
  if (paperIds) {
    const set = paperIds instanceof Set ? paperIds : new Set(paperIds)
    rows = rows.filter((o) => set.has(o.paperId))
  }
  if (status) rows = rows.filter((o) => o.status === status)
  return rows.map(clone)
}

function getObjection(id) {
  ensureCollections()
  return clone(state.objections.find((o) => o.id === id) || null)
}

function upsertObjection(row) {
  ensureCollections()
  const next = { ...row, id: row.id || `obj-${Date.now()}` }
  const i = state.objections.findIndex((o) => o.id === next.id)
  if (i >= 0) state.objections[i] = next
  else state.objections.unshift(next)
  persist()
  return clone(next)
}

function hasTeacherRating(userId, teacherId) {
  ensureCollections()
  return Boolean(state.teacherRatings[`${userId}:${teacherId}`])
}

function setTeacherRating(userId, teacherId, stars) {
  ensureCollections()
  state.teacherRatings[`${userId}:${teacherId}`] = stars
  persist()
}

function listEntitlements({ paperIds, userIds } = {}) {
  ensureCollections()
  let rows = state.entitlements.slice()
  if (paperIds) {
    const set = paperIds instanceof Set ? paperIds : new Set(paperIds)
    rows = rows.filter((e) => set.has(e.paperId))
  }
  if (userIds) {
    const set = userIds instanceof Set ? userIds : new Set(userIds)
    rows = rows.filter((e) => set.has(e.userId))
  }
  return rows.map(clone)
}

function getMembership(id) {
  return clone(state.memberships.find((m) => m.id === id) || null)
}

function listCoupons() {
  ensureCollections()
  return state.coupons
    .slice()
    .sort((a, b) => a.code.localeCompare(b.code))
    .map(clone)
}

function findCouponByCode(code) {
  ensureCollections()
  const c = String(code || '')
    .trim()
    .toUpperCase()
  return clone(state.coupons.find((x) => x.code === c) || null)
}

function upsertCoupon(row) {
  ensureCollections()
  const code = String(row.code || '')
    .trim()
    .toUpperCase()
  const normalized = {
    id: row.id || `cpn-${Date.now()}`,
    code,
    kind: row.kind === 'flat' ? 'flat' : 'percent',
    value: Number(row.value) || 0,
    active: row.active !== false,
    maxUses: Math.max(1, Number(row.maxUses) || 1),
    usedCount: Math.max(0, Number(row.usedCount) || 0),
    labelEn: String(row.labelEn || ''),
    labelHi: String(row.labelHi || ''),
  }
  const i = state.coupons.findIndex(
    (c) => c.id === normalized.id || c.code.toUpperCase() === normalized.code
  )
  if (i >= 0) {
    normalized.id = state.coupons[i].id
    normalized.usedCount = state.coupons[i].usedCount
    if (row.usedCount != null) normalized.usedCount = Math.max(0, Number(row.usedCount) || 0)
    state.coupons[i] = { ...state.coupons[i], ...normalized }
  } else {
    state.coupons.unshift(normalized)
  }
  persist()
  return clone(state.coupons.find((c) => c.id === normalized.id))
}

function listModerationFlags({ status, institutionId } = {}) {
  ensureCollections()
  let rows = state.moderationFlags.slice()
  if (institutionId && institutionId !== 'platform') {
    const paperIds = new Set(
      state.papers.filter((p) => p.orgId === institutionId).map((p) => p.id)
    )
    rows = rows.filter((f) => paperIds.has(f.paperId))
  }
  if (status && status !== 'all') {
    rows = rows.filter((f) => f.status === status)
  }
  return rows
    .slice()
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(clone)
}

function getModerationFlag(id) {
  ensureCollections()
  return clone(state.moderationFlags.find((f) => f.id === id) || null)
}

function upsertModerationFlag(row) {
  ensureCollections()
  const i = state.moderationFlags.findIndex((f) => f.id === row.id)
  if (i >= 0) state.moderationFlags[i] = { ...row }
  else state.moderationFlags.unshift({ ...row })
  persist()
  return clone(state.moderationFlags.find((f) => f.id === row.id))
}

function hidePaper(paperId) {
  ensureCollections()
  if (!state.hiddenPaperIds.includes(paperId)) {
    state.hiddenPaperIds.push(paperId)
    persist()
  }
}

function isPaperHidden(paperId) {
  ensureCollections()
  return state.hiddenPaperIds.includes(paperId)
}

const CMS_SLUGS = new Set(['about', 'faq', 'help', 'terms', 'privacy'])

function listCmsPages() {
  ensureCollections()
  const order = ['about', 'faq', 'help', 'terms', 'privacy']
  return order
    .map((slug) => state.cmsPages.find((p) => p.slug === slug))
    .filter(Boolean)
    .map(clone)
}

function getCmsPage(slug) {
  ensureCollections()
  return clone(state.cmsPages.find((p) => p.slug === slug) || null)
}

function upsertCmsPage(row) {
  ensureCollections()
  if (!CMS_SLUGS.has(row.slug)) return null
  const next = {
    slug: row.slug,
    titleEn: String(row.titleEn || '').trim(),
    titleHi: String(row.titleHi || '').trim(),
    bodyEn: String(row.bodyEn || '').trim(),
    bodyHi: String(row.bodyHi || '').trim(),
    published: Boolean(row.published),
    updatedAt: Date.now(),
  }
  const i = state.cmsPages.findIndex((p) => p.slug === next.slug)
  if (i >= 0) state.cmsPages[i] = next
  else state.cmsPages.push(next)
  persist()
  return clone(next)
}

function listPlanTemplates() {
  ensureCollections()
  return clone(state.planTemplates)
}

function getPlanById(id) {
  ensureCollections()
  return clone(state.planTemplates.find((p) => p.id === id) || null)
}

const PLAN_IDS = new Set(['Free', 'Pro', 'Institute'])

function upsertPlanTemplate(row) {
  ensureCollections()
  if (!PLAN_IDS.has(row.id)) return null
  const platform = state.platformConfig || createSeed().platformConfig
  const allowedCats = new Set(platform.categories || [])
  let categories = (row.categories || []).filter((c) => allowedCats.has(c))
  if (!categories.length) categories = (platform.categories || []).slice(0, 1)
  const languages =
    Array.isArray(row.languages) && row.languages.length
      ? row.languages.filter((l) => (platform.languages || []).includes(l))
      : [...(platform.languages || ['en'])]
  const next = {
    id: row.id,
    labelEn: String(row.labelEn || ''),
    labelHi: String(row.labelHi || ''),
    languages: languages.length ? languages : ['en'],
    forceBilingual: row.forceBilingual !== false,
    maxActiveTests: Math.max(1, Number(row.maxActiveTests) || 1),
    categories,
    priceMin: Math.max(0, Number(row.priceMin) || 0),
    priceMax: Math.max(0, Number(row.priceMax) || 0),
  }
  const i = state.planTemplates.findIndex((p) => p.id === next.id)
  if (i >= 0) state.planTemplates[i] = next
  else state.planTemplates.push(next)
  persist()
  return clone(next)
}

const TICKET_CATEGORIES = new Set(['payment', 'crash', 'wrong_key', 'other'])
const TICKET_STATUSES = new Set(['open', 'in_progress', 'resolved'])

function listSupportTickets({ userId } = {}) {
  ensureCollections()
  let rows = state.supportTickets.slice()
  if (userId) rows = rows.filter((t) => t.userId === userId)
  return rows.sort((a, b) => b.createdAt - a.createdAt).map(clone)
}

function getSupportTicket(id) {
  ensureCollections()
  return clone(state.supportTickets.find((t) => t.id === id) || null)
}

function createSupportTicket(input) {
  ensureCollections()
  const now = Date.now()
  const category = TICKET_CATEGORIES.has(input.category) ? input.category : 'other'
  const ticket = {
    id: `tkt-${now}`,
    userId: String(input.userId || ''),
    userName: String(input.userName || 'User'),
    userRole: String(input.userRole || 'student'),
    institutionId: input.institutionId || input.orgId || undefined,
    category,
    subject: String(input.subject || '').trim(),
    message: String(input.message || '').trim(),
    status: 'open',
    paperId: input.paperId || undefined,
    attemptId: input.attemptId || undefined,
    createdAt: now,
    updatedAt: now,
  }
  state.supportTickets.unshift(ticket)
  persist()
  return clone(ticket)
}

function updateSupportTicket(id, patch) {
  ensureCollections()
  const i = state.supportTickets.findIndex((t) => t.id === id)
  if (i < 0) return null
  const existing = state.supportTickets[i]
  const status = TICKET_STATUSES.has(patch.status) ? patch.status : existing.status
  const next = {
    ...existing,
    status,
    adminNote:
      patch.adminNote != null ? String(patch.adminNote).trim() || undefined : existing.adminNote,
    updatedAt: Date.now(),
  }
  state.supportTickets[i] = next
  persist()
  return clone(next)
}

function configKey(tenant) {
  const key = (tenant || '').trim().toLowerCase()
  return key || '_platform'
}

function getDraftOrPublished(tenant) {
  ensureCollections()
  const key = configKey(tenant)
  if (state.loginConfigDrafts[key]) {
    return { ...clone(state.loginConfigDrafts[key]), status: 'draft' }
  }
  const pub = state.loginConfigs[key]
  if (pub) return { ...clone(pub), status: 'published' }
  return null
}

function listLoginConfigs() {
  ensureCollections()
  return Object.values(state.loginConfigs).map(clone)
}

/**
 * Public tenant chips for login header.
 * Only tenants that have an active Admin / Sub-admin (matches Membership directory).
 */
function listPublicTenants() {
  ensureCollections()
  const adminTenants = state.memberships.filter(
    (m) => m.active && (m.role === 'admin' || m.role === 'sub_admin')
  )
  const allowed = new Set()
  for (const m of adminTenants) {
    if (m.subdomain) allowed.add(String(m.subdomain).toLowerCase())
    if (m.institutionId) allowed.add(String(m.institutionId).toLowerCase())
  }

  return Object.entries(state.loginConfigs)
    .filter(([key, row]) => {
      if (key === '_platform' || row?.active === false || row?.status !== 'published') return false
      const sub = String(row.subdomain || key).toLowerCase()
      const tid = String(row.tenantId || '').toLowerCase()
      return allowed.has(sub) || (tid && allowed.has(tid))
    })
    .map(([key, row]) => ({
      subdomain: row.subdomain || key,
      tenantId: row.tenantId,
      tenantName: row.tenantName || row.subdomain || key,
    }))
    .sort((a, b) => a.subdomain.localeCompare(b.subdomain))
}

function validateLoginConfig(config) {
  const errors = []
  const hex = (v) => /^#[0-9A-Fa-f]{6}$/.test(String(v || '').trim())
  if (!config?.loginContent?.leftSection?.heading?.trim()) errors.push('Left heading is required')
  if (!config?.loginContent?.form?.heading?.trim()) errors.push('Form heading is required')
  if (!config?.loginContent?.form?.loginButtonText?.trim()) errors.push('Login button text is required')
  if (!config?.roles?.enabledRoles?.length) errors.push('Enable at least one role')
  if (
    config?.roles?.enabledRoles?.length &&
    !config.roles.enabledRoles.includes(config.roles.defaultRole)
  ) {
    errors.push('Default role must be in enabled roles')
  }
  const colors = [
    config?.theme?.primary?.background,
    config?.theme?.primary?.text,
    config?.branding?.header?.backgroundColor,
    config?.branding?.header?.textColor,
  ]
  for (const c of colors) {
    if (c && !hex(c)) errors.push(`Invalid color: ${c}`)
  }
  if (config?.branding?.header?.logoUrl) {
    const url = config.branding.header.logoUrl
    if (!/^https?:\/\//i.test(url) && !url.startsWith('/')) {
      errors.push('Logo URL must be http(s) or path')
    }
  }
  return errors
}

function saveDraftLoginConfig(config) {
  ensureCollections()
  const errors = validateLoginConfig(config)
  if (errors.length) return { config, errors }
  const key = configKey(config.subdomain)
  const next = { ...clone(config), status: 'draft', updatedAt: Date.now() }
  state.loginConfigDrafts[key] = next
  persist()
  return { config: clone(next), errors: [] }
}

function publishLoginConfig(tenant) {
  ensureCollections()
  const draft = getDraftOrPublished(tenant)
  if (!draft) return { config: null, errors: ['Config not found'] }
  const errors = validateLoginConfig(draft)
  if (errors.length) return { config: null, errors }
  const key = configKey(tenant)
  const next = {
    ...draft,
    status: 'published',
    version: (state.loginConfigs[key]?.version || draft.version || 0) + 1,
    updatedAt: Date.now(),
  }
  state.loginConfigs[key] = next
  delete state.loginConfigDrafts[key]
  persist()
  return { config: clone(next), errors: [] }
}

function restoreLoginConfig(tenant) {
  ensureCollections()
  const key = configKey(tenant)
  const seed = createSeed().loginConfigs[key] || state.loginConfigs[key]
  if (!seed) {
    const err = new Error('Config not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  const draft = { ...clone(seed), status: 'draft', updatedAt: Date.now() }
  state.loginConfigDrafts[key] = draft
  persist()
  return clone(draft)
}

function getPlatformConfig() {
  ensureCollections()
  const cfg = state.platformConfig || createSeed().platformConfig
  return clone({
    ...cfg,
    openStudentLogin: Boolean(cfg.openStudentLogin),
  })
}

function setPlatformConfig(patch) {
  ensureCollections()
  const current = getPlatformConfig()
  const next = {
    ...current,
    ...patch,
    languages: [...(patch.languages || current.languages)],
    categories: [...(patch.categories || current.categories)],
    openStudentLogin: Boolean(patch.openStudentLogin ?? current.openStudentLogin),
  }
  const errors = []
  if (!next.languages?.length) errors.push('Enable at least one language')
  if (!next.categories?.length) errors.push('Enable at least one exam category')
  if (errors.length) return { config: current, errors }
  state.platformConfig = next
  persist()
  return { config: clone(next), errors: [] }
}

function getFeatureFlags() {
  ensureCollections()
  return clone(state.featureFlags)
}

function setFeatureFlags(patch) {
  ensureCollections()
  const next = { ...state.featureFlags }
  for (const [key, value] of Object.entries(patch || {})) {
    if (Object.prototype.hasOwnProperty.call(next, key)) {
      next[key] = Boolean(value)
    }
  }
  state.featureFlags = next
  persist()
  return clone(state.featureFlags)
}

const NOTIF_IDS = new Set(['result_ready', 'payment_success', 'reminder_start', 'objection_resolved'])
const DEMO_TEMPLATE_VARS = { name: 'Ananya', test: 'SSC CGL Tier-I Mock', score: '82' }

function renderTemplateText(text, vars = DEMO_TEMPLATE_VARS) {
  return String(text || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (_, key) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? vars[key] : `{{${key}}}`
  )
}

function listNotificationTemplates() {
  ensureCollections()
  const order = ['result_ready', 'payment_success', 'reminder_start', 'objection_resolved']
  return order
    .map((id) => state.notificationTemplates.find((t) => t.id === id))
    .filter(Boolean)
    .map(clone)
}

function getNotificationTemplate(id) {
  ensureCollections()
  return clone(state.notificationTemplates.find((t) => t.id === id) || null)
}

function upsertNotificationTemplate(row) {
  ensureCollections()
  if (!NOTIF_IDS.has(row.id)) return null
  const next = {
    id: row.id,
    labelEn: String(row.labelEn || ''),
    labelHi: String(row.labelHi || ''),
    enabled: row.enabled !== false,
    subjectEn: String(row.subjectEn || '').trim(),
    subjectHi: String(row.subjectHi || '').trim(),
    bodyEn: String(row.bodyEn || '').trim(),
    bodyHi: String(row.bodyHi || '').trim(),
    updatedAt: Date.now(),
  }
  const i = state.notificationTemplates.findIndex((t) => t.id === next.id)
  if (i >= 0) {
    next.labelEn = next.labelEn || state.notificationTemplates[i].labelEn
    next.labelHi = next.labelHi || state.notificationTemplates[i].labelHi
    state.notificationTemplates[i] = { ...state.notificationTemplates[i], ...next }
  } else {
    state.notificationTemplates.push(next)
  }
  persist()
  return clone(state.notificationTemplates.find((t) => t.id === next.id))
}

function previewNotificationTemplate(id, lang, draft) {
  const saved = getNotificationTemplate(id)
  const row = draft ? { ...(saved || {}), ...draft, id: id || draft.id } : saved
  if (!row) return null
  const hi = lang === 'hi'
  return {
    subject: renderTemplateText(hi ? row.subjectHi || row.subjectEn : row.subjectEn),
    body: renderTemplateText(hi ? row.bodyHi || row.bodyEn : row.bodyEn),
    channelHint: row.enabled !== false ? 'SMS / WhatsApp (mock)' : 'Disabled',
  }
}

function listAuditEntries({ action, actorRoles, institutionId } = {}) {
  let rows = state.audit.slice()
  if (actorRoles?.length) rows = rows.filter((r) => actorRoles.includes(r.actorRole))
  if (action && action !== 'all') rows = rows.filter((r) => r.action === action)
  if (institutionId && institutionId !== 'platform') {
    rows = rows.filter((r) => {
      if (!r.target) return true
      const mem = state.memberships.find((m) => m.id === r.target)
      if (mem) return mem.institutionId === institutionId
      const org = state.orgs.find((o) => o.id === r.target)
      if (org) return org.id === institutionId
      return true
    })
  }
  return rows.map(clone)
}

if (!config.useDatabase) {
  load()
  ensureCollections()
}

module.exports = {
  init,
  flush,
  load,
  persist,
  getState,
  clone,
  normalizePhone,
  membershipsForPhone,
  getPublishedLoginConfig,
  assertMappedLoginAllowed,
  ensureOpenStudentMembership,
  resolveLoginMemberships,
  appendAudit,
  upsertMembership,
  updateMembershipPolicy,
  deactivateMembership,
  createSession,
  getSession,
  countByRole,
  listOrgs,
  getOrg,
  updateOrg,
  toggleOrgWhitelist,
  ensureOrg,
  findOrgBySubdomain,
  findLoginConfigKey,
  registerTenantLoginConfig,
  adminUsage,
  listTeachers,
  listInstitutionMemberships,
  findTeacherByPhone,
  getTeacher,
  upsertTeacher,
  setTeacherKyc,
  setTeacherPlan,
  setTeacherLimits,
  setTeacherStatus,
  normalizeTeacherLimits,
  getPaper,
  upsertPaper,
  listAdminPapers,
  listInReviewPapers,
  countLivePapersForTeacher,
  listInvoices,
  getInvoice,
  upsertInvoice,
  revokeEntitlement,
  upsertEntitlement,
  incrementCouponUse,
  listWishlistIds,
  toggleWishlistId,
  listWaitlist,
  findWaitlistEntry,
  joinWaitlist,
  leaveWaitlist,
  listDiscussion,
  addDiscussion,
  listSeries,
  getSeries,
  upsertSeries,
  listSeriesEnrollments,
  findSeriesEnrollment,
  upsertSeriesEnrollment,
  listStudyPlans,
  getStudyPlan,
  upsertStudyPlan,
  listStudyPlanEnrollments,
  findStudyPlanEnrollment,
  upsertStudyPlanEnrollment,
  listFlashcardReviews,
  getFlashcardReview,
  upsertFlashcardReview,
  getTeacherConfigDefaults,
  setTeacherConfigDefaults,
  getStudentConfigDefaults,
  setStudentConfigDefaults,
  getInstitutionConfig,
  setInstitutionTeacherConfig,
  setInstitutionStudentConfig,
  getTeacherStudentConfig,
  setTeacherStudentConfig,
  getStudentUserConfig,
  setStudentUserConfig,
  studentFeatureDefaults,
  mergeStudentFeatures,
  STUDENT_FEATURE_IDS,
  clampTeacherConfig,
  clampStudentConfig,
  resolveTeacherConfig,
  resolveStudentConfig,
  listAttempts,
  getAttempt,
  upsertAttempt,
  hasEntitlement,
  findOpenObjection,
  listObjections,
  getObjection,
  upsertObjection,
  hasTeacherRating,
  setTeacherRating,
  listEntitlements,
  getMembership,
  listCoupons,
  findCouponByCode,
  upsertCoupon,
  listModerationFlags,
  getModerationFlag,
  upsertModerationFlag,
  hidePaper,
  isPaperHidden,
  listCmsPages,
  getCmsPage,
  upsertCmsPage,
  listPlanTemplates,
  getPlanById,
  upsertPlanTemplate,
  listSupportTickets,
  getSupportTicket,
  createSupportTicket,
  updateSupportTicket,
  getDraftOrPublished,
  listLoginConfigs,
  listPublicTenants,
  saveDraftLoginConfig,
  publishLoginConfig,
  restoreLoginConfig,
  getPlatformConfig,
  setPlatformConfig,
  getFeatureFlags,
  setFeatureFlags,
  listSignupFields,
  listEnabledSignupFields,
  setSignupFields,
  listNotificationTemplates,
  getNotificationTemplate,
  upsertNotificationTemplate,
  previewNotificationTemplate,
  listAuditEntries,
  FULL_ADMIN_PERMS,
  SUB_ADMIN_PERMS,
  DEFAULT_ADMIN_LIMITS,
  SUPER_ADMIN_PHONE,
}
