/**
 * Student learning hub: one aggregation for /catalog/dashboard.
 */
const store = require('../../store/memoryStore')
const attemptsSvc = require('./attempts.service')
const social = require('./social.service')
const seriesSvc = require('./series.service')
const studyPlansSvc = require('./studyPlans.service')
const flashcardsSvc = require('./flashcards.service')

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

function requireStudent(user) {
  if (!user || user.role !== 'student') {
    const err = new Error('Students only')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
}

function startOfDay(ts = Date.now()) {
  const d = new Date(ts)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

function endOfDay(ts = Date.now()) {
  return startOfDay(ts) + 86400000 - 1
}

function listStudentInvoices(user) {
  requireStudent(user)
  const idSet = new Set(studentUserIds(user))
  return store
    .listInvoices({})
    .filter((inv) => idSet.has(inv.userId))
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
}

function mapInProgress(user) {
  return attemptsSvc.listInProgressForStudent(user).map((row) => {
    const answers = row.attempt?.answers || {}
    const answeredCount = Object.keys(answers).filter((k) => {
      const v = answers[k]
      return v != null && String(v).trim() !== ''
    }).length
    const questionCount =
      row.paper?.questionCount ||
      (Array.isArray(row.paper?.questions) ? row.paper.questions.length : 0) ||
      0
    return {
      attempt: row.attempt,
      paper: row.paper,
      remainingMs: row.remainingMs,
      answeredCount,
      questionCount,
    }
  })
}

function mapRecentAttempts(idSet) {
  return store
    .listAttempts({})
    .filter((a) => idSet.has(a.userId) && a.status === 'submitted')
    .sort((a, b) => (b.submittedAt || b.startedAt || 0) - (a.submittedAt || a.startedAt || 0))
    .slice(0, 5)
    .map((a) => {
      const paper = store.getPaper(a.paperId)
      const percent = a.result?.percent ?? a.percent ?? null
      const durationSec =
        a.submittedAt && a.startedAt
          ? Math.max(0, Math.round((a.submittedAt - a.startedAt) / 1000))
          : null
      return {
        attemptId: a.id,
        paperId: a.paperId,
        titleEn: paper?.titleEn || a.paperId,
        titleHi: paper?.titleHi || paper?.titleEn || a.paperId,
        percent,
        score: a.result?.score ?? null,
        maxScore: a.result?.maxScore ?? null,
        submittedAt: a.submittedAt || null,
        durationSec,
      }
    })
}

function mapStudyPlan(user, idSet, flags) {
  if (flags.studyPlans === false) return null
  const enrollments = store.listStudyPlanEnrollments({ userIds: [...idSet] })
  if (!enrollments.length) return null

  const enrollment = enrollments
    .slice()
    .sort((a, b) => (b.enrolledAt || 0) - (a.enrolledAt || 0))[0]

  let plan
  try {
    plan = studyPlansSvc.getPublicStudyPlan(enrollment.planId, user)
  } catch {
    return null
  }

  const progress = studyPlansSvc.getStudyPlanProgress(user, enrollment.planId)
  const now = Date.now()
  const todayStart = startOfDay(now)
  const todayEnd = endOfDay(now)
  const today = []
  const upcoming = []
  const overdue = []

  for (const row of progress.papers || []) {
    const meta = (progress.items || []).find((i) => i.paperId === row.paperId) || {}
    const task = {
      paperId: row.paperId,
      titleEn: meta.titleEn || row.paperId,
      titleHi: meta.titleHi || meta.titleEn || row.paperId,
      state: row.state,
      unlockAt: row.unlockAt || meta.unlockAt || null,
      dueAt: row.dueAt || meta.dueAt || null,
      attemptId: row.attemptId || null,
      percent: row.percent ?? null,
    }

    if (row.state === 'completed') continue
    if (row.state === 'upcoming') {
      upcoming.push(task)
      continue
    }
    if (row.state === 'available') {
      const due = task.dueAt
      if (due != null && due < now) {
        overdue.push(task)
      } else if (
        (task.unlockAt != null && task.unlockAt >= todayStart && task.unlockAt <= todayEnd) ||
        (due != null && due >= todayStart && due <= todayEnd) ||
        due == null ||
        due >= now
      ) {
        today.push(task)
      } else {
        today.push(task)
      }
      continue
    }
  }

  return {
    plan: {
      id: plan.id,
      titleEn: plan.titleEn,
      titleHi: plan.titleHi || plan.titleEn,
      descriptionEn: plan.descriptionEn,
      descriptionHi: plan.descriptionHi || plan.descriptionEn,
    },
    percent: progress.percent || 0,
    completed: progress.completed || 0,
    total: progress.total || 0,
    today,
    upcoming,
    overdue,
    completedThisWeek: progress.completedThisWeek || 0,
  }
}

function mapSeriesProgress(user, idSet) {
  const enrollments = store.listSeriesEnrollments({ userIds: [...idSet] })
  const rows = []
  for (const en of enrollments) {
    let series
    try {
      series = seriesSvc.getPublicSeries(en.seriesId, user)
    } catch {
      continue
    }
    const progress = seriesSvc.getSeriesProgress(user, en.seriesId)
    const total = progress.total || (series.paperIds || []).length || 0
    const completed = progress.completed || 0
    const percent = total ? Math.min(100, Math.round((completed / total) * 100)) : 0
    rows.push({
      id: series.id,
      titleEn: series.titleEn,
      titleHi: series.titleHi || series.titleEn,
      percent,
      completed,
      total,
    })
  }
  return rows
}

function mapPlanProgress(user, idSet, flags) {
  if (flags.studyPlans === false) return []
  const enrollments = store.listStudyPlanEnrollments({ userIds: [...idSet] })
  const rows = []
  for (const en of enrollments) {
    let plan
    try {
      plan = studyPlansSvc.getPublicStudyPlan(en.planId, user)
    } catch {
      continue
    }
    const progress = studyPlansSvc.getStudyPlanProgress(user, en.planId)
    rows.push({
      id: plan.id,
      titleEn: plan.titleEn,
      titleHi: plan.titleHi || plan.titleEn,
      percent: progress.percent || 0,
      completed: progress.completed || 0,
      total: progress.total || 0,
    })
  }
  return rows
}

function mapPurchases(idSet, { limit = 8 } = {}) {
  const purchases = []

  for (const e of store.listEntitlements({ userIds: idSet })) {
    const paper = store.getPaper(e.paperId)
    purchases.push({
      kind: e.source === 'series' ? 'series' : 'paper',
      id: e.source === 'series' && e.seriesId ? e.seriesId : e.paperId,
      paperId: e.paperId,
      titleEn: paper?.titleEn || e.paperId,
      titleHi: paper?.titleHi || paper?.titleEn || e.paperId,
      amountInr: Number(e.amountInr) || 0,
      purchasedAt: e.unlockedAt || 0,
      status: e.status || 'unlocked',
      validUntil: e.validUntil || null,
      invoiceId: null,
    })
  }

  for (const en of store.listSeriesEnrollments({ userIds: [...idSet] })) {
    if (!(Number(en.amountInr) > 0)) continue
    const seriesRow = store.getSeries(en.seriesId)
    purchases.push({
      kind: 'series',
      id: en.seriesId,
      titleEn: seriesRow?.titleEn || en.seriesId,
      titleHi: seriesRow?.titleHi || seriesRow?.titleEn || en.seriesId,
      amountInr: Number(en.amountInr) || 0,
      purchasedAt: en.enrolledAt || 0,
      status: 'enrolled',
      validUntil: null,
      invoiceId: null,
    })
  }

  for (const inv of store.listInvoices({}).filter((i) => idSet.has(i.userId))) {
    const hit = purchases.find((p) => p.kind === 'paper' && (p.paperId === inv.paperId || p.id === inv.paperId))
    if (hit) {
      hit.invoiceId = inv.id
      if (Number(inv.taxableInr) > 0) hit.amountInr = Number(inv.taxableInr)
      hit.status = inv.refunded ? 'refunded' : hit.status || 'paid'
      if ((inv.createdAt || 0) > (hit.purchasedAt || 0)) hit.purchasedAt = inv.createdAt
      continue
    }
    purchases.push({
      kind: 'paper',
      id: inv.paperId,
      paperId: inv.paperId,
      titleEn: inv.paperTitleEn || inv.paperId,
      titleHi: inv.paperTitleHi || inv.paperTitleEn || inv.paperId,
      amountInr: Number(inv.taxableInr) || 0,
      purchasedAt: inv.createdAt || 0,
      status: inv.refunded ? 'refunded' : 'paid',
      validUntil: null,
      invoiceId: inv.id,
    })
  }

  const sorted = purchases.sort((a, b) => (b.purchasedAt || 0) - (a.purchasedAt || 0))
  if (limit == null || limit <= 0) return sorted
  return sorted.slice(0, limit)
}

function listStudentPurchases(user) {
  requireStudent(user)
  const idSet = new Set(studentUserIds(user))
  return mapPurchases(idSet, { limit: 0 })
}

function getCatalogDashboard(user) {
  requireStudent(user)
  const ids = studentUserIds(user)
  const idSet = new Set(ids)
  const flags = store.getFeatureFlags()

  const inProgress = mapInProgress(user)
  const attempts = mapRecentAttempts(idSet)
  const allSubmitted = store
    .listAttempts({})
    .filter((a) => idSet.has(a.userId) && a.status === 'submitted')
  const percents = allSubmitted
    .map((a) => a.result?.percent ?? a.percent)
    .filter((n) => Number.isFinite(Number(n)))
    .map(Number)
  const avgPercent = percents.length
    ? Math.round(percents.reduce((s, n) => s + n, 0) / percents.length)
    : null

  const certificates = social.listMyCertificates(user).slice(0, 3)
  const studyPlan = mapStudyPlan(user, idSet, flags)
  const seriesProgress = mapSeriesProgress(user, idSet)
  const planProgress = mapPlanProgress(user, idSet, flags)
  const purchases = mapPurchases(idSet)
  let flashcards = { total: 0, pending: 0, wrong: 0, skipped: 0, reviewed: 0, enabled: false }
  try {
    flashcards = flashcardsSvc.getFlashcardStats(user)
  } catch {
    flashcards = { total: 0, pending: 0, wrong: 0, skipped: 0, reviewed: 0, enabled: false }
  }

  return {
    stats: {
      inProgress: inProgress.length,
      submitted: allSubmitted.length,
      avgPercent,
      certificates: social.listMyCertificates(user).length,
      purchases: purchases.length,
    },
    inProgress,
    studyPlan,
    progress: {
      series: seriesProgress,
      plans: planProgress,
    },
    attempts,
    certificates,
    purchases,
    flashcards,
  }
}

module.exports = {
  getCatalogDashboard,
  listStudentInvoices,
  listStudentPurchases,
  studentUserIds,
}
