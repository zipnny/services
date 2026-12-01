/**
 * Teacher study plans: schedule draft/live papers; students enroll + progress by unlock time.
 * Safer default: available only when unlockAt <= now AND paper is live.
 * Optional autoPublishOnUnlock: when unlock time hits, draft → live.
 */
const store = require('../../store/memoryStore')
const reports = require('../admin/adminReports.service')

const PICKABLE_STATUSES = new Set(['draft', 'live', 'in_review', 'rejected'])

function requireStudent(user) {
  if (!user || user.role !== 'student') {
    const err = new Error('Students only')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
}

function studentUserIds(user) {
  const digits = String(user.phone || '').replace(/\D/g, '')
  const membership = store
    .listInstitutionMemberships({ role: 'student', activeOnly: false })
    .find((m) => store.normalizePhone(m.phone) === store.normalizePhone(user.phone))
  const ids = new Set([
    user.id,
    user.membershipId,
    membership?.id,
    digits ? `student-${digits.slice(-4)}` : null,
    digits ? `student-${digits}` : null,
    digits || null,
  ])
  return [...ids].filter(Boolean)
}

function primaryStudentId(user) {
  return user.membershipId || studentUserIds(user)[0] || user.id
}

function planStatus(p) {
  return p?.status || 'draft'
}

function resolveTeacher(user) {
  return reports.getTeacherSelfPapers(user, { status: 'all' }).teacher
}

function assertOwnsPlan(teacher, plan) {
  if (!plan) {
    const err = new Error('Study plan not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  const owns = plan.ownerTeacherId === teacher.id || plan.teacherId === teacher.id
  if (!owns) {
    const err = new Error('Not your study plan')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
  if (teacher.orgId && plan.orgId && plan.orgId !== teacher.orgId) {
    const err = new Error('Not your study plan')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
}

function validateOwnedPaper(teacher, paperId) {
  const paper = store.getPaper(paperId)
  if (!paper) return { ok: false, error: `Paper not found: ${paperId}` }
  const owns = paper.ownerTeacherId === teacher.id || paper.teacherId === teacher.id
  if (!owns || (teacher.orgId && paper.orgId && paper.orgId !== teacher.orgId)) {
    return { ok: false, error: `Not your paper: ${paperId}` }
  }
  const st = paper.status || 'draft'
  if (st === 'suspended') return { ok: false, error: `Suspended papers cannot be added: ${paperId}` }
  if (!PICKABLE_STATUSES.has(st)) return { ok: false, error: `Cannot add paper status “${st}”: ${paperId}` }
  return { ok: true, paper }
}

function normalizeItems(items) {
  const seen = new Set()
  const out = []
  for (const raw of Array.isArray(items) ? items : []) {
    const paperId = String(raw?.paperId || '').trim()
    if (!paperId || seen.has(paperId)) continue
    seen.add(paperId)
    const unlockAt = Number(raw.unlockAt) || Date.now()
    const dueAt = raw.dueAt != null && raw.dueAt !== '' ? Number(raw.dueAt) : null
    out.push({
      paperId,
      unlockAt,
      dueAt: dueAt && !Number.isNaN(dueAt) ? dueAt : null,
      order: out.length,
    })
  }
  return out
}

function listTeacherStudyPlans(user, { status } = {}) {
  const teacher = resolveTeacher(user)
  const all = store.listStudyPlans({ ownerTeacherId: teacher.id })
  let rows = all
  if (status && status !== 'all') rows = rows.filter((p) => planStatus(p) === status)
  return {
    plans: rows,
    counts: {
      all: all.length,
      draft: all.filter((p) => planStatus(p) === 'draft').length,
      live: all.filter((p) => planStatus(p) === 'live').length,
    },
    teacher,
  }
}

function getTeacherStudyPlan(user, planId) {
  const teacher = resolveTeacher(user)
  const plan = store.getStudyPlan(planId)
  assertOwnsPlan(teacher, plan)
  return { plan, teacher }
}

function createTeacherStudyPlan(user) {
  const teacher = resolveTeacher(user)
  const now = Date.now()
  const plan = store.upsertStudyPlan({
    id: `splan-${now}`,
    titleEn: 'Untitled study plan',
    titleHi: '',
    descriptionEn: '',
    descriptionHi: '',
    teacherName: teacher.name,
    teacherId: teacher.id,
    ownerTeacherId: teacher.id,
    orgId: teacher.orgId,
    status: 'draft',
    autoPublishOnUnlock: true,
    items: [],
    createdAt: now,
    updatedAt: now,
  })
  store.appendAudit({
    action: 'study_plan_create',
    summaryEn: `Created study plan “${plan.titleEn}”`,
    summaryHi: `अध्ययन योजना “${plan.titleHi || plan.titleEn}”`,
    target: plan.id,
    actor: user,
  })
  return plan
}

function saveTeacherStudyPlan(user, planId, patch = {}) {
  const teacher = resolveTeacher(user)
  const existing = store.getStudyPlan(planId)
  assertOwnsPlan(teacher, existing)

  const items = normalizeItems(patch.items != null ? patch.items : existing.items)
  const errors = []
  for (const item of items) {
    const v = validateOwnedPaper(teacher, item.paperId)
    if (!v.ok) errors.push(v.error)
  }
  if (errors.length) {
    const err = new Error(errors[0])
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = errors
    throw err
  }

  return store.upsertStudyPlan({
    ...existing,
    titleEn:
      String(patch.titleEn != null ? patch.titleEn : existing.titleEn || '').trim() ||
      'Untitled study plan',
    titleHi: String(patch.titleHi != null ? patch.titleHi : existing.titleHi || '').trim(),
    descriptionEn: String(
      patch.descriptionEn != null ? patch.descriptionEn : existing.descriptionEn || ''
    ),
    descriptionHi: String(
      patch.descriptionHi != null ? patch.descriptionHi : existing.descriptionHi || ''
    ),
    items,
    autoPublishOnUnlock:
      patch.autoPublishOnUnlock != null
        ? Boolean(patch.autoPublishOnUnlock)
        : existing.autoPublishOnUnlock !== false,
    teacherName: teacher.name,
    teacherId: teacher.id,
    ownerTeacherId: teacher.id,
    orgId: teacher.orgId || existing.orgId,
    status: planStatus(existing) === 'live' ? 'live' : 'draft',
    updatedAt: Date.now(),
  })
}

function publishTeacherStudyPlan(user, planId) {
  const teacher = resolveTeacher(user)
  const existing = store.getStudyPlan(planId)
  assertOwnsPlan(teacher, existing)
  if (!existing.items?.length) {
    const err = new Error('Add at least one scheduled paper before publishing')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Add at least one scheduled paper before publishing']
    throw err
  }
  const title = String(existing.titleEn || '').trim()
  if (!title || title === 'Untitled study plan') {
    const err = new Error('Set a study plan title before publishing')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Set a study plan title before publishing']
    throw err
  }
  for (const item of existing.items) {
    const v = validateOwnedPaper(teacher, item.paperId)
    if (!v.ok) {
      const err = new Error(v.error)
      err.status = 400
      err.code = 'VALIDATION'
      err.errors = [v.error]
      throw err
    }
  }
  const saved = store.upsertStudyPlan({
    ...existing,
    status: 'live',
    updatedAt: Date.now(),
  })
  applySchedule(saved)
  store.appendAudit({
    action: 'study_plan_publish',
    summaryEn: `Published study plan “${saved.titleEn}”`,
    summaryHi: `अध्ययन योजना प्रकाशित “${saved.titleHi || saved.titleEn}”`,
    target: saved.id,
    actor: user,
  })
  return store.getStudyPlan(saved.id)
}

function withdrawTeacherStudyPlan(user, planId) {
  const teacher = resolveTeacher(user)
  const existing = store.getStudyPlan(planId)
  assertOwnsPlan(teacher, existing)
  return store.upsertStudyPlan({
    ...existing,
    status: 'draft',
    updatedAt: Date.now(),
  })
}

function listPickablePapers(user) {
  const { papers, teacher } = reports.getTeacherSelfPapers(user, { status: 'all' })
  return {
    papers: papers.filter((p) => PICKABLE_STATUSES.has(p.status || 'draft')),
    teacher,
  }
}

/** Publish due drafts when unlock time has passed (if autoPublishOnUnlock). */
function applySchedule(plan) {
  if (!plan || planStatus(plan) !== 'live') return plan
  if (plan.autoPublishOnUnlock === false) return plan
  const now = Date.now()
  let changed = false
  for (const item of plan.items || []) {
    if ((item.unlockAt || 0) > now) continue
    const paper = store.getPaper(item.paperId)
    if (!paper) continue
    const st = paper.status || 'draft'
    if (st === 'draft' || st === 'rejected') {
      store.upsertPaper({
        ...paper,
        status: 'live',
        publishedAt: paper.publishedAt || now,
      })
      changed = true
    }
  }
  return changed ? store.getStudyPlan(plan.id) : plan
}

function listPublicStudyPlans(user) {
  const { studentCanSeeOwnedContent } = require('./studentScope')
  return store
    .listStudyPlans({})
    .filter((p) => planStatus(p) === 'live')
    .filter((p) => studentCanSeeOwnedContent(user, p))
    .map((p) => applySchedule(p))
}

function getPublicStudyPlan(planId, user) {
  const { studentCanSeeOwnedContent } = require('./studentScope')
  let plan = store.getStudyPlan(planId)
  if (!plan || planStatus(plan) !== 'live') {
    const err = new Error('Study plan not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  if (!studentCanSeeOwnedContent(user, plan)) {
    const err = new Error('Study plan not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  plan = applySchedule(plan) || plan
  return plan
}

function enrichItems(plan) {
  const now = Date.now()
  return (plan.items || [])
    .slice()
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.unlockAt || 0) - (b.unlockAt || 0))
    .map((item) => {
      const paper = store.getPaper(item.paperId)
      const st = paper?.status || 'missing'
      const live = Boolean(paper && st === 'live' && !store.isPaperHidden(item.paperId))
      const unlockedByTime = (item.unlockAt || 0) <= now
      return {
        paperId: item.paperId,
        unlockAt: item.unlockAt,
        dueAt: item.dueAt || null,
        order: item.order ?? 0,
        titleEn: paper?.titleEn || item.paperId,
        titleHi: paper?.titleHi || paper?.titleEn || item.paperId,
        paperStatus: st,
        live,
        unlockedByTime,
      }
    })
}

function checkEnrollment(user, planId) {
  requireStudent(user)
  getPublicStudyPlan(planId, user)
  const enrollment = store.findStudyPlanEnrollment(studentUserIds(user), planId)
  return { enrolled: Boolean(enrollment), enrollment }
}

function enrollStudyPlan(user, planId) {
  requireStudent(user)
  const platform = store.getPlatformConfig()
  if (platform.maintenanceMode) {
    const err = new Error('Maintenance mode — enrollments are paused.')
    err.status = 503
    err.code = 'MAINTENANCE'
    err.errors = ['Maintenance mode — enrollments are paused.']
    throw err
  }
  const plan = getPublicStudyPlan(planId, user)
  const ids = studentUserIds(user)
  const existing = store.findStudyPlanEnrollment(ids, planId)
  if (existing) return { enrollment: existing, errors: [] }

  const userId = primaryStudentId(user)
  const enrollment = store.upsertStudyPlanEnrollment({
    id: `spen-${userId}-${planId}`,
    userId,
    planId,
    enrolledAt: Date.now(),
  })

  const now = Date.now()
  for (const item of plan.items || []) {
    if ((item.unlockAt || 0) > now) continue
    const paper = store.getPaper(item.paperId)
    if (!paper || (paper.status || 'draft') !== 'live') continue
    if (store.isPaperHidden(item.paperId)) continue
    if (Number(paper.priceInr) > 0) {
      store.upsertEntitlement({
        userId,
        paperId: item.paperId,
        amountInr: 0,
        status: 'unlocked',
      })
    }
  }

  store.appendAudit({
    action: 'study_plan_enroll',
    summaryEn: `Enrolled in study plan “${plan.titleEn}”`,
    summaryHi: `अध्ययन योजना “${plan.titleHi || plan.titleEn}” में नामांकन`,
    target: planId,
    actor: user,
  })
  return { enrollment, errors: [] }
}

function getStudyPlanProgress(user, planId) {
  requireStudent(user)
  const plan = getPublicStudyPlan(planId, user)
  const idSet = new Set(studentUserIds(user))
  const enrolled = Boolean(store.findStudyPlanEnrollment(idSet, planId))
  const attempts = store.listAttempts({}).filter((a) => idSet.has(a.userId) && a.status === 'submitted')
  const now = Date.now()
  const weekStart = now - 7 * 24 * 60 * 60 * 1000
  const items = enrichItems(plan)
  const papers = items.map((item) => {
    const done = attempts
      .filter((a) => a.paperId === item.paperId)
      .sort((a, b) => (b.submittedAt || b.startedAt || 0) - (a.submittedAt || a.startedAt || 0))[0]

    if (!enrolled) {
      return {
        paperId: item.paperId,
        state: 'locked',
        paperStatus: item.paperStatus,
        unlockAt: item.unlockAt,
        dueAt: item.dueAt,
      }
    }
    if (done) {
      return {
        paperId: item.paperId,
        state: 'completed',
        attemptId: done.id,
        percent: done.result?.percent ?? done.percent,
        paperStatus: item.paperStatus,
        unlockAt: item.unlockAt,
        dueAt: item.dueAt,
      }
    }
    if (item.unlockedByTime && item.live) {
      return {
        paperId: item.paperId,
        state: 'available',
        paperStatus: 'live',
        unlockAt: item.unlockAt,
        dueAt: item.dueAt,
      }
    }
    if (!item.unlockedByTime) {
      return {
        paperId: item.paperId,
        state: 'upcoming',
        paperStatus: item.paperStatus,
        unlockAt: item.unlockAt,
        dueAt: item.dueAt,
      }
    }
    return {
      paperId: item.paperId,
      state: 'locked',
      paperStatus: item.paperStatus,
      unlockAt: item.unlockAt,
      dueAt: item.dueAt,
    }
  })

  const completed = papers.filter((p) => p.state === 'completed').length
  const completedThisWeek = attempts.filter((a) => {
    const inPlan = (plan.items || []).some((i) => i.paperId === a.paperId)
    return inPlan && (a.submittedAt || 0) >= weekStart
  }).length
  const targetTests = (plan.items || []).length
  const percent = targetTests ? Math.min(100, Math.round((completed / targetTests) * 100)) : 0

  return {
    enrolled,
    completed,
    total: targetTests,
    completedThisWeek,
    targetTests,
    percent,
    papers,
    items,
  }
}

module.exports = {
  listTeacherStudyPlans,
  getTeacherStudyPlan,
  createTeacherStudyPlan,
  saveTeacherStudyPlan,
  publishTeacherStudyPlan,
  withdrawTeacherStudyPlan,
  listPickablePapers,
  listPublicStudyPlans,
  getPublicStudyPlan,
  enrichItems,
  checkEnrollment,
  enrollStudyPlan,
  getStudyPlanProgress,
  applySchedule,
}
