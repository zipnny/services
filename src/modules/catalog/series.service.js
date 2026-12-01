/**
 * Test series: teacher CRUD (draft + live papers OK) + student catalog enroll/progress.
 */
const store = require('../../store/memoryStore')
const reports = require('../admin/adminReports.service')

/** Teachers may pack draft / live / in_review / rejected — not suspended. */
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

function seriesStatus(s) {
  return s?.status || 'draft'
}

function resolveTeacher(user) {
  return reports.getTeacherSelfPapers(user, { status: 'all' }).teacher
}

function assertOwnsSeries(teacher, series) {
  if (!series) {
    const err = new Error('Series not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  const owns = series.ownerTeacherId === teacher.id || series.teacherId === teacher.id
  if (!owns) {
    const err = new Error('Not your series')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
  if (teacher.orgId && series.orgId && series.orgId !== teacher.orgId) {
    const err = new Error('Not your series')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
}

function normalizePaperIds(paperIds) {
  const seen = new Set()
  const out = []
  for (const raw of Array.isArray(paperIds) ? paperIds : []) {
    const id = String(raw || '').trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

function validateOwnedPapersForTeacher(teacher, paperIds) {
  const errors = []
  const ok = []
  for (const id of paperIds) {
    const paper = store.getPaper(id)
    if (!paper) {
      errors.push(`Paper not found: ${id}`)
      continue
    }
    const owns = paper.ownerTeacherId === teacher.id || paper.teacherId === teacher.id
    if (!owns || (teacher.orgId && paper.orgId && paper.orgId !== teacher.orgId)) {
      errors.push(`Not your paper: ${id}`)
      continue
    }
    const st = paper.status || 'draft'
    if (st === 'suspended') {
      errors.push(`Suspended papers cannot be added: ${id}`)
      continue
    }
    if (!PICKABLE_STATUSES.has(st)) {
      errors.push(`Cannot add paper status “${st}”: ${id}`)
      continue
    }
    ok.push(id)
  }
  return { paperIds: ok, errors }
}

function listTeacherSeries(user, { status } = {}) {
  const teacher = resolveTeacher(user)
  const all = store.listSeries({ ownerTeacherId: teacher.id })
  let rows = all
  if (status && status !== 'all') {
    rows = rows.filter((s) => seriesStatus(s) === status)
  }
  return {
    series: rows,
    counts: {
      all: all.length,
      draft: all.filter((s) => seriesStatus(s) === 'draft').length,
      live: all.filter((s) => seriesStatus(s) === 'live').length,
    },
    teacher,
  }
}

function getTeacherSeries(user, seriesId) {
  const teacher = resolveTeacher(user)
  const series = store.getSeries(seriesId)
  assertOwnsSeries(teacher, series)
  return { series, teacher }
}

function createTeacherSeries(user) {
  const teacher = resolveTeacher(user)
  const now = Date.now()
  const series = store.upsertSeries({
    id: `series-${now}`,
    titleEn: 'Untitled series',
    titleHi: '',
    descriptionEn: '',
    descriptionHi: '',
    category: 'school',
    paperIds: [],
    priceInr: 0,
    teacherName: teacher.name,
    teacherId: teacher.id,
    ownerTeacherId: teacher.id,
    orgId: teacher.orgId,
    status: 'draft',
    createdAt: now,
    updatedAt: now,
  })
  store.appendAudit({
    action: 'series_create',
    summaryEn: `Created series draft “${series.titleEn}”`,
    summaryHi: `सीरीज़ ड्राफ्ट “${series.titleHi || series.titleEn}”`,
    target: series.id,
    actor: user,
  })
  return series
}

function saveTeacherSeries(user, seriesId, patch = {}) {
  const teacher = resolveTeacher(user)
  const existing = store.getSeries(seriesId)
  assertOwnsSeries(teacher, existing)

  const paperIds = normalizePaperIds(patch.paperIds != null ? patch.paperIds : existing.paperIds)
  const { paperIds: validIds, errors } = validateOwnedPapersForTeacher(teacher, paperIds)
  if (errors.length) {
    const err = new Error(errors[0])
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = errors
    throw err
  }

  const priceInr = Math.max(0, Number(patch.priceInr != null ? patch.priceInr : existing.priceInr) || 0)
  return store.upsertSeries({
    ...existing,
    titleEn: String(patch.titleEn != null ? patch.titleEn : existing.titleEn || '').trim() || 'Untitled series',
    titleHi: String(patch.titleHi != null ? patch.titleHi : existing.titleHi || '').trim(),
    descriptionEn: String(patch.descriptionEn != null ? patch.descriptionEn : existing.descriptionEn || ''),
    descriptionHi: String(patch.descriptionHi != null ? patch.descriptionHi : existing.descriptionHi || ''),
    category: patch.category || existing.category || 'school',
    paperIds: validIds,
    priceInr,
    teacherName: teacher.name,
    teacherId: teacher.id,
    ownerTeacherId: teacher.id,
    orgId: teacher.orgId || existing.orgId,
    status: seriesStatus(existing) === 'live' ? 'live' : 'draft',
    updatedAt: Date.now(),
  })
}

function publishTeacherSeries(user, seriesId) {
  const teacher = resolveTeacher(user)
  const existing = store.getSeries(seriesId)
  assertOwnsSeries(teacher, existing)
  if (!existing.paperIds?.length) {
    const err = new Error('Add at least one paper (draft or live) before publishing')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Add at least one paper (draft or live) before publishing']
    throw err
  }
  const { errors } = validateOwnedPapersForTeacher(teacher, existing.paperIds)
  if (errors.length) {
    const err = new Error(errors[0])
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = errors
    throw err
  }
  const title = String(existing.titleEn || '').trim()
  if (!title || title === 'Untitled series') {
    const err = new Error('Set a series title before publishing')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Set a series title before publishing']
    throw err
  }
  const saved = store.upsertSeries({
    ...existing,
    status: 'live',
    updatedAt: Date.now(),
  })
  store.appendAudit({
    action: 'series_publish',
    summaryEn: `Published series “${saved.titleEn}”`,
    summaryHi: `सीरीज़ प्रकाशित “${saved.titleHi || saved.titleEn}”`,
    target: saved.id,
    actor: user,
  })
  return saved
}

function withdrawTeacherSeries(user, seriesId) {
  const teacher = resolveTeacher(user)
  const existing = store.getSeries(seriesId)
  assertOwnsSeries(teacher, existing)
  const saved = store.upsertSeries({
    ...existing,
    status: 'draft',
    updatedAt: Date.now(),
  })
  store.appendAudit({
    action: 'series_withdraw',
    summaryEn: `Withdrew series “${saved.titleEn}”`,
    summaryHi: `सीरीज़ वापस “${saved.titleHi || saved.titleEn}”`,
    target: saved.id,
    actor: user,
  })
  return saved
}

/** Papers teacher can add to a series — includes drafts. */
function listPickablePapers(user) {
  const { papers, teacher } = reports.getTeacherSelfPapers(user, { status: 'all' })
  return {
    papers: papers.filter((p) => PICKABLE_STATUSES.has(p.status || 'draft')),
    teacher,
  }
}

function listPublicSeries(user) {
  const { studentCanSeeOwnedContent } = require('./studentScope')
  return store
    .listSeries({})
    .filter((s) => seriesStatus(s) === 'live')
    .filter((s) => studentCanSeeOwnedContent(user, s))
}

function getPublicSeries(seriesId, user) {
  const { studentCanSeeOwnedContent } = require('./studentScope')
  const series = store.getSeries(seriesId)
  if (!series || seriesStatus(series) !== 'live') {
    const err = new Error('Series not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  if (!studentCanSeeOwnedContent(user, series)) {
    const err = new Error('Series not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  return series
}

function enrichSeriesPapers(series) {
  return (series.paperIds || []).map((paperId) => {
    const paper = store.getPaper(paperId)
    if (!paper) {
      return {
        paperId,
        titleEn: paperId,
        titleHi: paperId,
        status: 'missing',
        priceInr: 0,
        live: false,
      }
    }
    const st = paper.status || 'draft'
    return {
      paperId,
      titleEn: paper.titleEn,
      titleHi: paper.titleHi || paper.titleEn,
      status: st,
      priceInr: paper.priceInr || 0,
      live: st === 'live' && !store.isPaperHidden(paperId),
    }
  })
}

function checkEnrollment(user, seriesId) {
  requireStudent(user)
  getPublicSeries(seriesId, user)
  const enrollment = store.findSeriesEnrollment(studentUserIds(user), seriesId)
  return { enrolled: Boolean(enrollment), enrollment }
}

function enrollSeries(user, seriesId, { outcome = 'success' } = {}) {
  requireStudent(user)
  const platform = store.getPlatformConfig()
  if (platform.maintenanceMode) {
    const err = new Error('Maintenance mode — enrollments are paused.')
    err.status = 503
    err.code = 'MAINTENANCE'
    err.errors = ['Maintenance mode — enrollments are paused.']
    throw err
  }
  const series = getPublicSeries(seriesId, user)
  const ids = studentUserIds(user)
  const existing = store.findSeriesEnrollment(ids, seriesId)
  if (existing) return { enrollment: existing, errors: [] }

  const price = Number(series.priceInr) || 0
  if (price > 0 && outcome === 'failed') {
    const err = new Error('Payment failed. Retry to enroll.')
    err.status = 400
    err.code = 'PAYMENT_FAILED'
    err.errors = ['Payment failed. Retry to enroll.']
    throw err
  }

  const userId = primaryStudentId(user)
  const enrollment = store.upsertSeriesEnrollment({
    id: `sen-${userId}-${seriesId}`,
    userId,
    seriesId,
    enrolledAt: Date.now(),
    amountInr: price,
  })

  for (const paperId of series.paperIds || []) {
    const paper = store.getPaper(paperId)
    if (!paper || (paper.status || 'draft') !== 'live') continue
    if (store.isPaperHidden(paperId)) continue
    if (Number(paper.priceInr) > 0) {
      store.upsertEntitlement({
        userId,
        paperId,
        amountInr: 0,
        status: 'unlocked',
        source: 'series',
        seriesId,
      })
    }
  }

  store.appendAudit({
    action: 'series_enroll',
    summaryEn: `Enrolled in “${series.titleEn}”`,
    summaryHi: `“${series.titleHi || series.titleEn}” में नामांकन`,
    target: seriesId,
    actor: user,
  })

  return { enrollment, errors: [] }
}

function getSeriesProgress(user, seriesId) {
  requireStudent(user)
  const series = getPublicSeries(seriesId, user)
  const idSet = new Set(studentUserIds(user))
  const enrolled = Boolean(store.findSeriesEnrollment(idSet, seriesId))
  const attempts = store.listAttempts({}).filter((a) => idSet.has(a.userId) && a.status === 'submitted')
  const papers = []
  let priorDone = true
  for (const paperId of series.paperIds || []) {
    const paper = store.getPaper(paperId)
    const live = Boolean(paper && (paper.status || 'draft') === 'live' && !store.isPaperHidden(paperId))
    const done = attempts
      .filter((a) => a.paperId === paperId)
      .sort((a, b) => (b.submittedAt || b.startedAt || 0) - (a.submittedAt || a.startedAt || 0))[0]

    if (!enrolled) {
      papers.push({ paperId, state: 'locked', paperStatus: paper?.status || 'missing' })
      priorDone = false
      continue
    }
    if (done) {
      papers.push({
        paperId,
        state: 'completed',
        attemptId: done.id,
        percent: done.result?.percent ?? done.percent,
        paperStatus: paper?.status || 'live',
      })
      priorDone = true
    } else if (priorDone && live) {
      papers.push({ paperId, state: 'available', paperStatus: 'live' })
      priorDone = false
    } else {
      papers.push({
        paperId,
        state: 'locked',
        paperStatus: paper?.status || 'missing',
      })
      priorDone = false
    }
  }
  const completed = papers.filter((p) => p.state === 'completed').length
  return {
    enrolled,
    completed,
    total: (series.paperIds || []).length,
    papers,
    paperMeta: enrichSeriesPapers(series),
  }
}

module.exports = {
  listTeacherSeries,
  getTeacherSeries,
  createTeacherSeries,
  saveTeacherSeries,
  publishTeacherSeries,
  withdrawTeacherSeries,
  listPickablePapers,
  listPublicSeries,
  getPublicSeries,
  enrichSeriesPapers,
  checkEnrollment,
  enrollSeries,
  getSeriesProgress,
}
