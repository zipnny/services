const store = require('../../store/memoryStore')
const { resolveSelfTeacher, requireSelfTeacher } = require('../teacher/teacherAuth')

function actorMembership(user) {
  if (!user) return null
  if (user.membershipId) {
    const byId = store.getState().memberships.find((m) => m.id === user.membershipId)
    if (!byId || !byId.active) return null
    return byId
  }
  const role = user.role
  return (
    store.membershipsForPhone(user.phone).find((m) => m.active && m.role === role) || null
  )
}

function assertStaff(user) {
  const actor = actorMembership(user)
  if (!actor || !['admin', 'sub_admin', 'super_admin'].includes(actor.role)) {
    const err = new Error('Not authorized')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
  return actor
}

function canAccessOrg(actor, orgId) {
  if (actor.role === 'super_admin') return true
  return actor.institutionId === orgId
}

function staffInstitutionFilter(actor) {
  if (actor.role === 'super_admin') return undefined
  return actor.institutionId
}

function earningsRange(period, customFrom, customTo) {
  const toAt = customTo && period === 'custom' ? customTo : Date.now()
  if (period === 'all') return { fromAt: null, toAt }
  if (period === 'custom') {
    return { fromAt: customFrom ?? toAt - 30 * 86400000, toAt }
  }
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  if (period === 'today') return { fromAt: start.getTime(), toAt }
  if (period === '7d') return { fromAt: toAt - 7 * 86400000, toAt }
  return { fromAt: toAt - 30 * 86400000, toAt }
}

function round2(n) {
  return Math.round(n * 100) / 100
}

function attemptPercent(attempt) {
  if (attempt.percent != null) return Number(attempt.percent)
  return null
}

function buildEarningsReport({
  period = '30d',
  fromAt: customFrom,
  toAt: customTo,
  teacherName,
  institutionId,
  paperIds,
} = {}) {
  const { fromAt, toAt } = earningsRange(period, customFrom, customTo)
  const teacherFilter = String(teacherName || '').trim()
  const paperIdSet = paperIds ? (paperIds instanceof Set ? paperIds : new Set(paperIds)) : null

  const all = store.listInvoices({ institutionId })
  const teachers = [...new Set(all.map((i) => i.teacherName).filter(Boolean))].sort()

  let invoices = all.filter((i) => i.taxableInr > 0)
  if (fromAt != null) invoices = invoices.filter((i) => i.createdAt >= fromAt)
  invoices = invoices.filter((i) => i.createdAt <= toAt)
  if (teacherFilter) invoices = invoices.filter((i) => i.teacherName === teacherFilter)
  if (paperIdSet) invoices = invoices.filter((i) => paperIdSet.has(i.paperId))
  invoices = [...invoices].sort((a, b) => b.createdAt - a.createdAt)

  const byMap = new Map()
  for (const inv of invoices) {
    const name = inv.teacherName || 'Unknown'
    const row = byMap.get(name) || {
      teacherName: name,
      salesCount: 0,
      gmvInr: 0,
      commissionInr: 0,
      tdsInr: 0,
      teacherEarningInr: 0,
      refundedInr: 0,
      refundedCount: 0,
      heldCount: 0,
    }
    if (inv.refunded) {
      row.refundedCount += 1
      row.refundedInr += inv.totalInr
    } else {
      row.salesCount += 1
      row.gmvInr += inv.taxableInr
      row.commissionInr += inv.platformFeeInr
      row.tdsInr += inv.tdsAmountInr ?? 0
      row.teacherEarningInr += inv.teacherPayoutInr ?? inv.teacherNetInr
      if (inv.payoutStatus === 'held') row.heldCount += 1
    }
    byMap.set(name, row)
  }

  const byTeacher = [...byMap.values()]
    .map((r) => ({
      ...r,
      gmvInr: round2(r.gmvInr),
      commissionInr: round2(r.commissionInr),
      tdsInr: round2(r.tdsInr),
      teacherEarningInr: round2(r.teacherEarningInr),
      refundedInr: round2(r.refundedInr),
    }))
    .sort((a, b) => b.teacherEarningInr - a.teacherEarningInr)

  const byTestMap = new Map()
  for (const inv of invoices) {
    const key = inv.paperId || inv.id
    const row =
      byTestMap.get(key) ||
      {
        paperId: inv.paperId,
        paperTitleEn: inv.paperTitleEn,
        paperTitleHi: inv.paperTitleHi,
        teacherName: inv.teacherName || 'Unknown',
        participantCount: 0,
        attemptParticipantCount: 0,
        salesCount: 0,
        gmvInr: 0,
        commissionInr: 0,
        tdsInr: 0,
        teacherEarningInr: 0,
        refundedInr: 0,
        refundedCount: 0,
        heldCount: 0,
        buyerIds: new Set(),
      }
    if (inv.refunded) {
      row.refundedCount += 1
      row.refundedInr += inv.totalInr
    } else {
      row.salesCount += 1
      row.gmvInr += inv.taxableInr
      row.commissionInr += inv.platformFeeInr
      row.tdsInr += inv.tdsAmountInr ?? 0
      row.teacherEarningInr += inv.teacherPayoutInr ?? inv.teacherNetInr
      if (inv.payoutStatus === 'held') row.heldCount += 1
      if (inv.userId) row.buyerIds.add(inv.userId)
    }
    byTestMap.set(key, row)
  }

  const attemptUsersByPaper = new Map()
  for (const attempt of store.listAttempts({ institutionId, paperIds: paperIdSet || undefined })) {
    if (fromAt != null && attempt.startedAt < fromAt) continue
    if (attempt.startedAt > toAt) continue
    if (paperIdSet && !paperIdSet.has(attempt.paperId)) continue
    const set = attemptUsersByPaper.get(attempt.paperId) || new Set()
    set.add(attempt.userId)
    attemptUsersByPaper.set(attempt.paperId, set)
  }

  const byTest = [...byTestMap.values()]
    .map((r) => {
      const { buyerIds, ...rest } = r
      return {
        ...rest,
        participantCount: buyerIds.size,
        attemptParticipantCount: attemptUsersByPaper.get(r.paperId)?.size ?? 0,
        gmvInr: round2(r.gmvInr),
        commissionInr: round2(r.commissionInr),
        tdsInr: round2(r.tdsInr),
        teacherEarningInr: round2(r.teacherEarningInr),
        refundedInr: round2(r.refundedInr),
      }
    })
    .sort((a, b) => b.teacherEarningInr - a.teacherEarningInr)

  const totals = byTeacher.reduce(
    (acc, r) => ({
      salesCount: acc.salesCount + r.salesCount,
      gmvInr: acc.gmvInr + r.gmvInr,
      commissionInr: acc.commissionInr + r.commissionInr,
      tdsInr: acc.tdsInr + r.tdsInr,
      teacherEarningInr: acc.teacherEarningInr + r.teacherEarningInr,
      refundedInr: acc.refundedInr + r.refundedInr,
      refundedCount: acc.refundedCount + r.refundedCount,
      heldCount: acc.heldCount + r.heldCount,
    }),
    {
      salesCount: 0,
      gmvInr: 0,
      commissionInr: 0,
      tdsInr: 0,
      teacherEarningInr: 0,
      refundedInr: 0,
      refundedCount: 0,
      heldCount: 0,
    }
  )
  totals.gmvInr = round2(totals.gmvInr)
  totals.commissionInr = round2(totals.commissionInr)
  totals.tdsInr = round2(totals.tdsInr)
  totals.teacherEarningInr = round2(totals.teacherEarningInr)
  totals.refundedInr = round2(totals.refundedInr)

  return {
    period,
    fromAt,
    toAt,
    teacherName: teacherFilter || null,
    totals,
    byTeacher,
    byTest,
    invoices,
    teachers,
    generatedAt: Date.now(),
  }
}

function getAdminEarnings(user, input = {}) {
  const actor = assertStaff(user)
  return buildEarningsReport({
    period: input.period || '30d',
    fromAt: input.fromAt,
    toAt: input.toAt,
    teacherName: input.teacherName,
    institutionId: staffInstitutionFilter(actor),
  })
}

/** Logged-in teacher: earnings only for their own tests. */
function getTeacherSelfEarnings(user, input = {}) {
  const teacher = resolveSelfTeacher(user)
  const papers = papersOwnedByTeacher(teacher)
  const paperIds = new Set(papers.map((p) => p.id))
  return buildEarningsReport({
    period: input.period || '30d',
    fromAt: input.fromAt,
    toAt: input.toAt,
    teacherName: teacher.name,
    institutionId: teacher.orgId,
    paperIds,
  })
}

function getTeacherSelfInvoices(user) {
  const teacher = resolveSelfTeacher(user)
  const papers = papersOwnedByTeacher(teacher)
  const paperIds = new Set(papers.map((p) => p.id))
  // Prefer paper ownership / teacherId — never teacher-name-only (cross-tenant collision).
  return store
    .listInvoices({})
    .filter(
      (i) =>
        (i.paperId && paperIds.has(i.paperId)) ||
        (i.teacherId && i.teacherId === teacher.id)
    )
    .sort((a, b) => b.createdAt - a.createdAt)
}

function papersOwnedByTeacher(teacher) {
  const all = store.listAdminPapers({}).papers
  return all.filter((p) => {
    const owns = p.ownerTeacherId === teacher.id || p.teacherId === teacher.id
    if (!owns) return false
    // Keep tenant boundary when org is set on both sides
    if (teacher.orgId && p.orgId && p.orgId !== teacher.orgId) return false
    return true
  })
}

function buildTeacherDashboard(teacher) {
  const papers = papersOwnedByTeacher(teacher)
  const paperIds = new Set(papers.map((p) => p.id))
  const attempts = store.listAttempts({ paperIds })
  const submitted = attempts.filter((a) => a.status === 'submitted')
  const inProgress = attempts.filter((a) => a.status === 'in_progress')
  const entitlements = store.listEntitlements({ paperIds }).filter((e) => e.status === 'unlocked')
  const invoices = store.listInvoices({}).filter((i) => paperIds.has(i.paperId))
  const gmvInr = invoices.filter((i) => !i.refunded).reduce((s, i) => s + i.taxableInr, 0)
  const refundedInr = invoices.filter((i) => i.refunded).reduce((s, i) => s + i.totalInr, 0)

  const percents = submitted.map((a) => attemptPercent(a)).filter((n) => n != null)
  const avgSubmitPercent = percents.length
    ? Math.round((percents.reduce((s, n) => s + n, 0) / percents.length) * 10) / 10
    : null

  const paperRows = papers.map((paper) => {
    const paperAttempts = attempts.filter((a) => a.paperId === paper.id)
    const paperSubmitted = paperAttempts.filter((a) => a.status === 'submitted')
    const paperPercents = paperSubmitted.map((a) => attemptPercent(a)).filter((n) => n != null)
    const paperGmv = invoices
      .filter((i) => i.paperId === paper.id && !i.refunded)
      .reduce((s, i) => s + i.taxableInr, 0)
    return {
      paperId: paper.id,
      titleEn: paper.titleEn,
      titleHi: paper.titleHi,
      category: paper.category,
      status: paper.status ?? 'live',
      priceInr: paper.priceInr,
      questionCount: paper.questionCount,
      attemptsTotal: paperAttempts.length,
      attemptsInProgress: paperAttempts.filter((a) => a.status === 'in_progress').length,
      attemptsSubmitted: paperSubmitted.length,
      unlocks: entitlements.filter((e) => e.paperId === paper.id).length,
      avgPercent: paperPercents.length
        ? Math.round((paperPercents.reduce((s, n) => s + n, 0) / paperPercents.length) * 10) / 10
        : null,
      gmvInr: round2(paperGmv),
    }
  })

  const studentMap = new Map()
  for (const a of attempts) {
    const row = studentMap.get(a.userId) || {
      userId: a.userId,
      name: a.studentName || a.userId,
      attempts: 0,
      submitted: 0,
      inProgress: 0,
      papersTouched: 0,
      lastActivityAt: 0,
    }
    row.attempts += 1
    if (a.status === 'submitted') row.submitted += 1
    else row.inProgress += 1
    if (a.studentName) row.name = a.studentName
    const at = a.submittedAt || a.startedAt
    if (at > row.lastActivityAt) row.lastActivityAt = at
    studentMap.set(a.userId, row)
  }
  for (const [userId, row] of studentMap) {
    row.papersTouched = new Set(attempts.filter((a) => a.userId === userId).map((a) => a.paperId)).size
  }

  const paperById = new Map(papers.map((p) => [p.id, p]))
  const attemptRows = attempts
    .map((a) => {
      const paper = paperById.get(a.paperId)
      return {
        attemptId: a.id,
        paperId: a.paperId,
        paperTitleEn: paper?.titleEn || a.paperId,
        paperTitleHi: paper?.titleHi || paper?.titleEn || a.paperId,
        userId: a.userId,
        studentName: a.studentName || a.userId,
        status: a.status,
        startedAt: a.startedAt,
        submittedAt: a.submittedAt,
        percent: a.status === 'submitted' ? attemptPercent(a) : null,
      }
    })
    .sort((a, b) => b.startedAt - a.startedAt)

  const timeline = []
  for (const p of papers) {
    if (p.submittedForReviewAt) {
      timeline.push({
        id: `pub-${p.id}`,
        at: p.submittedForReviewAt,
        kind: 'publish',
        labelEn: `Submitted for review: ${p.titleEn || p.id}`,
        labelHi: `समीक्षा हेतु: ${p.titleHi || p.titleEn || p.id}`,
        paperId: p.id,
      })
    }
    if ((p.status ?? 'live') === 'live') {
      timeline.push({
        id: `live-${p.id}`,
        at: p.submittedForReviewAt || p.suspendedAt || Date.now() - 86400000,
        kind: 'publish',
        labelEn: `Live test: ${p.titleEn || p.id}`,
        labelHi: `लाइव टेस्ट: ${p.titleHi || p.titleEn || p.id}`,
        paperId: p.id,
      })
    }
  }
  for (const a of attempts.slice(0, 40)) {
    const paper = paperById.get(a.paperId)
    const title = paper?.titleEn || a.paperId
    timeline.push({
      id: `start-${a.id}`,
      at: a.startedAt,
      kind: 'attempt_start',
      labelEn: `${a.studentName || a.userId} started “${title}”`,
      labelHi: `${a.studentName || a.userId} ने “${paper?.titleHi || title}” शुरू किया`,
      paperId: a.paperId,
    })
    if (a.submittedAt) {
      timeline.push({
        id: `sub-${a.id}`,
        at: a.submittedAt,
        kind: 'attempt_submit',
        labelEn: `${a.studentName || a.userId} submitted “${title}”`,
        labelHi: `${a.studentName || a.userId} ने “${paper?.titleHi || title}” जमा किया`,
        paperId: a.paperId,
      })
    }
  }
  for (const inv of invoices.slice(0, 20)) {
    timeline.push({
      id: `pay-${inv.id}`,
      at: inv.createdAt || Date.now(),
      kind: 'payment',
      labelEn: `Payment ₹${inv.taxableInr} — ${inv.paperTitleEn}`,
      labelHi: `भुगतान ₹${inv.taxableInr} — ${inv.paperTitleHi || inv.paperTitleEn}`,
      paperId: inv.paperId,
    })
  }
  timeline.sort((a, b) => b.at - a.at)

  return {
    teacher,
    counts: {
      papersTotal: papers.length,
      draft: papers.filter((p) => p.status === 'draft' || !p.status).length,
      in_review: papers.filter((p) => p.status === 'in_review').length,
      live: papers.filter((p) => (p.status ?? 'live') === 'live').length,
      suspended: papers.filter((p) => p.status === 'suspended').length,
      rejected: papers.filter((p) => p.status === 'rejected').length,
      attemptsTotal: attempts.length,
      attemptsInProgress: inProgress.length,
      attemptsSubmitted: submitted.length,
      uniqueStudents: studentMap.size,
      unlocks: entitlements.length,
      gmvInr: round2(gmvInr),
      refundedInr: round2(refundedInr),
      avgSubmitPercent,
    },
    funnel: {
      unlocks: entitlements.length,
      starts: attempts.length,
      submits: submitted.length,
    },
    papers: paperRows.sort((a, b) => b.attemptsTotal - a.attemptsTotal),
    students: [...studentMap.values()].sort((a, b) => b.lastActivityAt - a.lastActivityAt),
    attempts: attemptRows,
    timeline: timeline.slice(0, 40),
    generatedAt: Date.now(),
  }
}

function getTeacherAdminDashboard(user, teacherId) {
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
  return buildTeacherDashboard(teacher)
}

/** Logged-in teacher: performance for students on their papers only. */
function getTeacherSelfDashboard(user) {
  return buildTeacherDashboard(resolveSelfTeacher(user))
}

/** Rails for teacher home / editor (resolved config + live usage + account). */
function getTeacherSelfRails(user) {
  const { teacher, institutionId } = requireSelfTeacher(user, { requireActive: false })
  const resolved = store.resolveTeacherConfig(institutionId, teacher.id)
  const usedTests = store.countLivePapersForTeacher(teacher.id)
  const platform = store.getPlatformConfig()
  const effective = {
    ...resolved.effective,
    usedTests,
    planId: teacher.plan || resolved.effective.planId,
  }
  return {
    teacher,
    config: effective,
    effective,
    local: resolved.local,
    parent: resolved.parent,
    inheritedFrom: resolved.inheritedFrom,
    institutionId,
    teacherId: teacher.id,
    platform: {
      requireEditorialReview: platform.requireEditorialReview !== false,
      languages: platform.languages || [],
      categories: platform.categories || [],
    },
  }
}

function paperStatusOf(p) {
  return p.status || 'draft'
}

function assertOwnsPaper(teacher, paper) {
  if (!paper) {
    const err = new Error('Paper not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  const owns = paper.ownerTeacherId === teacher.id || paper.teacherId === teacher.id
  if (!owns) {
    const err = new Error('Not your paper')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
  if (teacher.orgId && paper.orgId && paper.orgId !== teacher.orgId) {
    const err = new Error('Not your paper')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
}

function getTeacherSelfPaper(user, paperId) {
  const teacher = resolveSelfTeacher(user)
  const paper = store.getPaper(paperId)
  assertOwnsPaper(teacher, paper)
  return paper
}

function remapCloneIds(paper, newPaperId) {
  const idMap = new Map()
  const questions = (paper.questions || []).map((q, qi) => {
    const nqid = `${newPaperId}-q${qi + 1}`
    idMap.set(q.id, nqid)
    const options = (q.options || []).map((o, oi) => {
      const noid = `${nqid}-o${oi}`
      idMap.set(o.id, noid)
      return { ...o, id: noid }
    })
    const correctOptionId = idMap.get(q.correctOptionId) || options[0]?.id
    const correctOptionIds = Array.isArray(q.correctOptionIds)
      ? q.correctOptionIds.map((id) => idMap.get(id) || id)
      : undefined
    return {
      ...q,
      id: nqid,
      options,
      correctOptionId,
      correctOptionIds,
    }
  })
  const blocks = (paper.blocks || []).map((b, bi) => ({
    ...b,
    id: `${newPaperId}-blk${bi + 1}`,
  }))
  const sections = (paper.sections || []).map((s, si) => ({
    ...s,
    id: `${newPaperId}-sec${si + 1}`,
    questionIds: (s.questionIds || []).map((qid) => idMap.get(qid) || qid),
  }))
  return { questions, blocks, sections }
}

/** Clone own paper into a new draft the teacher can edit. */
function cloneTeacherPaper(user, paperId) {
  const teacher = resolveSelfTeacher(user)
  if (teacher.status === 'suspended') {
    const err = new Error('Your account is suspended — cannot clone tests')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
  const source = store.getPaper(paperId)
  assertOwnsPaper(teacher, source)
  const newId = `p-clone-${Date.now()}`
  const { questions, blocks, sections } = remapCloneIds(source, newId)
  const draft = {
    ...source,
    id: newId,
    titleEn: `${source.titleEn || 'Untitled'} (copy)`,
    titleHi: source.titleHi ? `${source.titleHi} (प्रतिलिपि)` : source.titleHi,
    status: 'draft',
    questions,
    blocks,
    sections: sections.length ? sections : undefined,
    questionCount: questions.length,
    ownerTeacherId: teacher.id,
    teacherId: teacher.id,
    teacherName: teacher.name,
    orgId: teacher.orgId || source.orgId,
    reviewNote: undefined,
    submittedForReviewAt: undefined,
    suspendReason: undefined,
    suspendedAt: undefined,
    suspendedBy: undefined,
    clonedFromId: source.id,
  }
  const saved = store.upsertPaper(draft)
  store.appendAudit({
    action: 'teacher_plan',
    summaryEn: `Cloned paper “${source.titleEn}” → draft ${newId}`,
    summaryHi: `पेपर क्लोन “${source.titleHi || source.titleEn}” → ड्राफ्ट ${newId}`,
    target: newId,
    actor: user,
  })
  return saved
}

function emptyMcqQuestion(paperId, index = 0) {
  const id = `${paperId}-q${index + 1}`
  const options = [0, 1, 2, 3].map((i) => ({ id: `${id}-o${i}`, en: '', hi: '' }))
  return {
    id,
    type: 'mcq',
    stemEn: '',
    stemHi: '',
    options,
    correctOptionId: options[0].id,
    marks: 1,
    topicEn: 'General',
    topicHi: 'सामान्य',
  }
}

function normalizePyqOnPaper(paper) {
  if (!paper) return paper
  const isPyq = Boolean(paper.isPyq) || (paper.pyqYear != null && Number(paper.pyqYear) > 0)
  if (!isPyq) {
    return { ...paper, isPyq: false, pyqYear: undefined, pyqSession: undefined }
  }
  const year = Number(paper.pyqYear)
  return {
    ...paper,
    isPyq: true,
    pyqYear: Number.isFinite(year) ? year : undefined,
    pyqSession: String(paper.pyqSession || '').trim() || undefined,
  }
}

function pyqValidationErrors(paper, { publishing } = {}) {
  const errors = []
  if (!paper.isPyq) return errors
  const year = Number(paper.pyqYear)
  const maxYear = new Date().getFullYear() + 1
  if (!Number.isFinite(year) || year < 1990 || year > maxYear) {
    errors.push(`PYQ year must be between 1990 and ${maxYear}`)
  }
  if (publishing && !Number.isFinite(year)) {
    errors.push('PYQ year required before publishing')
  }
  const session = String(paper.pyqSession || '')
  if (session.length > 40) errors.push('PYQ session must be at most 40 characters')
  return errors
}

function normalizeCertificateOnPaper(paper) {
  if (!paper) return paper
  if (!paper.isCertificateTest) {
    return {
      ...paper,
      isCertificateTest: false,
      certificateTitleEn: undefined,
      certificateTitleHi: undefined,
      certificateMinPercent: undefined,
      certificateOnlyOnce: undefined,
    }
  }
  const min = Number(paper.certificateMinPercent)
  return {
    ...paper,
    isCertificateTest: true,
    certificateTitleEn: String(paper.certificateTitleEn || '').trim() || undefined,
    certificateTitleHi: String(paper.certificateTitleHi || '').trim() || undefined,
    certificateMinPercent: Number.isFinite(min) ? Math.max(0, Math.min(100, min)) : 0,
    certificateOnlyOnce: paper.certificateOnlyOnce !== false,
  }
}

function certificateValidationErrors(paper) {
  const errors = []
  if (!paper.isCertificateTest) return errors
  const min = Number(paper.certificateMinPercent)
  if (!Number.isFinite(min) || min < 0 || min > 100) {
    errors.push('Certificate min percent must be between 0 and 100')
  }
  return errors
}

/** Create a blank draft owned by the logged-in teacher (API catalog — not mock). */
function createTeacherPaper(user, opts = {}) {
  const teacher = resolveSelfTeacher(user)
  if (teacher.status === 'suspended') {
    const err = new Error('Your account is suspended — cannot create tests')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
  const cfg = store.resolveTeacherConfig(teacher.orgId, teacher.id).effective
  const categories = Array.isArray(cfg.categories) && cfg.categories.length ? cfg.categories : ['school']
  const languages =
    Array.isArray(cfg.languages) && cfg.languages.length ? [...cfg.languages] : ['en', 'hi']
  const newId = `p-draft-${Date.now()}`
  const questions = [emptyMcqQuestion(newId, 0)]
  const wantPyq = Boolean(opts.isPyq)
  const wantCert = Boolean(opts.isCertificateTest)
  let draft = normalizePyqOnPaper({
    id: newId,
    titleEn: wantCert ? 'Certificate test' : wantPyq ? 'Previous year paper' : '',
    titleHi: wantCert ? 'प्रमाणपत्र परीक्षा' : wantPyq ? 'पिछले वर्ष का पेपर' : '',
    category: opts.category && categories.includes(opts.category) ? opts.category : categories[0],
    languages,
    durationSec: 10 * 60,
    priceInr: Math.max(0, Number(cfg.priceMin) || 0),
    teacherName: teacher.name,
    teacherId: teacher.id,
    ownerTeacherId: teacher.id,
    orgId: teacher.orgId,
    questionCount: 1,
    questions,
    blocks: [],
    markingScheme: { wrongPenalty: 0 },
    status: 'draft',
    isPyq: wantPyq,
    pyqYear: wantPyq ? Number(opts.pyqYear) || new Date().getFullYear() - 1 : undefined,
    pyqSession: wantPyq ? String(opts.pyqSession || '').trim() || undefined : undefined,
    isCertificateTest: wantCert,
    certificateMinPercent: wantCert
      ? Number.isFinite(Number(opts.certificateMinPercent))
        ? Number(opts.certificateMinPercent)
        : 0
      : undefined,
    certificateOnlyOnce: wantCert ? opts.certificateOnlyOnce !== false : undefined,
    certificateTitleEn: wantCert ? String(opts.certificateTitleEn || '').trim() || undefined : undefined,
    certificateTitleHi: wantCert ? String(opts.certificateTitleHi || '').trim() || undefined : undefined,
  })
  draft = normalizeCertificateOnPaper(draft)
  const saved = store.upsertPaper(draft)
  const tags = [wantPyq ? 'PYQ' : null, wantCert ? 'Certificate' : null].filter(Boolean).join('+')
  store.appendAudit({
    action: 'teacher_plan',
    summaryEn: `Created draft paper ${newId}${tags ? ` (${tags})` : ''}`,
    summaryHi: `ड्राफ्ट पेपर बनाया ${newId}${tags ? ` (${tags})` : ''}`,
    target: newId,
    actor: user,
  })
  return saved
}

function teacherPaperValidationErrors(paper, cfg, { publishing } = {}) {
  const errors = []
  const titleEn = String(paper.titleEn || '').trim()
  const titleHi = String(paper.titleHi || '').trim()
  if (!titleEn) errors.push('English title required')
  if (cfg.forceBilingual && !titleHi) errors.push('Hindi title required (force bilingual)')
  const categories = Array.isArray(cfg.categories) ? cfg.categories : []
  if (categories.length && !categories.includes(paper.category)) {
    errors.push('Category not allowed in your plan')
  }
  const price = Number(paper.priceInr)
  const priceMin = Math.max(0, Number(cfg.priceMin) || 0)
  const priceMax = Math.max(priceMin, Number(cfg.priceMax) || 0)
  if (!Number.isFinite(price) || price < priceMin || price > priceMax) {
    errors.push(`Price must be ₹${priceMin}–${priceMax}`)
  }
  if (!cfg.allowPaidTests && price > 0) {
    errors.push('Paid tests are not allowed on your plan')
  }
  if (!paper.durationSec || Number(paper.durationSec) < 60) {
    errors.push('Duration must be at least 1 minute')
  }
  const questions = Array.isArray(paper.questions) ? paper.questions : []
  if (!questions.length) errors.push('Add at least one question')
  questions.forEach((q, i) => {
    const n = i + 1
    if (!String(q.stemEn || '').trim()) errors.push(`Q${n}: English stem required`)
    if (cfg.forceBilingual && !String(q.stemHi || '').trim()) errors.push(`Q${n}: Hindi stem required`)
    if (!q.marks || Number(q.marks) <= 0) errors.push(`Q${n}: marks must be > 0`)
    const opts = Array.isArray(q.options) ? q.options : []
    if (opts.length >= 2) {
      if (!opts.some((o) => o.id === q.correctOptionId) && !(q.correctOptionIds || []).length) {
        if (q.correctNumeric == null && !(q.correctFillEn || q.correctFillHi)) {
          errors.push(`Q${n}: select a correct option`)
        }
      }
    }
  })
  if (publishing && errors.length === 0 && questions.some((q) => !String(q.stemEn || '').trim())) {
    errors.push('Fill all question stems before publishing')
  }
  errors.push(...pyqValidationErrors(paper, { publishing }))
  errors.push(...certificateValidationErrors(paper))
  return errors
}

function saveTeacherPaper(user, paperId, patch) {
  const teacher = resolveSelfTeacher(user)
  if (teacher.status === 'suspended') {
    const err = new Error('Your account is suspended — cannot edit tests')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
  const existing = store.getPaper(paperId)
  assertOwnsPaper(teacher, existing)
  const status = existing.status || 'draft'
  if (status === 'live' || status === 'in_review' || status === 'suspended') {
    const err = new Error('Cannot edit while live, in review, or suspended')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Cannot edit while live, in review, or suspended']
    throw err
  }
  const questions = Array.isArray(patch.questions) ? patch.questions : existing.questions || []
  const next = normalizeCertificateOnPaper(
    normalizePyqOnPaper({
      ...existing,
      ...patch,
      id: existing.id,
      status: existing.status === 'rejected' ? 'draft' : existing.status || 'draft',
      ownerTeacherId: teacher.id,
      teacherId: teacher.id,
      teacherName: teacher.name,
      orgId: teacher.orgId || existing.orgId,
      questions,
      questionCount: questions.length,
      reviewNote: undefined,
    })
  )
  const cfg = store.resolveTeacherConfig(teacher.orgId, teacher.id).effective
  const errors = teacherPaperValidationErrors(next, cfg, { publishing: false })
  // Soft-save: allow incomplete drafts; only enforce hard clamps (price/category/duration when set)
  const hard = errors.filter(
    (e) =>
      e.startsWith('Price must') ||
      e.startsWith('Category not') ||
      e.startsWith('Paid tests') ||
      e.startsWith('Duration must') ||
      e.startsWith('PYQ year') ||
      e.startsWith('PYQ session') ||
      e.startsWith('Certificate min')
  )
  if (hard.length) {
    const err = new Error(hard[0])
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = hard
    throw err
  }
  const saved = store.upsertPaper(next)
  store.appendAudit({
    action: 'teacher_plan',
    summaryEn: `Saved draft paper “${saved.titleEn || saved.id}”`,
    summaryHi: `ड्राफ्ट पेपर सेव “${saved.titleHi || saved.titleEn || saved.id}”`,
    target: saved.id,
    actor: user,
  })
  return saved
}

/** Submit draft/rejected paper for review (or go live if editorial review off). */
function publishTeacherPaper(user, paperId) {
  const teacher = resolveSelfTeacher(user)
  if (teacher.status === 'suspended') {
    const err = new Error('Your account is suspended — cannot publish')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
  const existing = store.getPaper(paperId)
  assertOwnsPaper(teacher, existing)
  const status = existing.status || 'draft'
  if (status === 'suspended') {
    const err = new Error('Paper is suspended by admin — ask them to reinstate')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Paper is suspended by admin — ask them to reinstate']
    throw err
  }
  if (status === 'live') {
    const err = new Error('Paper is already live')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Paper is already live']
    throw err
  }
  if (status === 'in_review') {
    const err = new Error('Already awaiting editorial review')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Already awaiting editorial review']
    throw err
  }
  if (status !== 'draft' && status !== 'rejected') {
    const err = new Error('Only draft or rejected papers can be published')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Only draft or rejected papers can be published']
    throw err
  }
  const cfg = store.resolveTeacherConfig(teacher.orgId, teacher.id).effective
  const errors = teacherPaperValidationErrors(existing, cfg, { publishing: true })
  if (errors.length) {
    const err = new Error(errors[0])
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = errors
    throw err
  }
  const platform = store.getPlatformConfig()
  const requireReview = platform.requireEditorialReview !== false
  if (requireReview) {
    const reviewed = {
      ...existing,
      status: 'in_review',
      questionCount: (existing.questions || []).length,
      reviewNote: undefined,
      submittedForReviewAt: Date.now(),
      ownerTeacherId: teacher.id,
      teacherId: teacher.id,
      teacherName: teacher.name,
      orgId: teacher.orgId || existing.orgId,
    }
    const saved = store.upsertPaper(reviewed)
    store.appendAudit({
      action: 'teacher_plan',
      summaryEn: `Submitted paper “${saved.titleEn}” for review`,
      summaryHi: `पेपर समीक्षा के लिए भेजा “${saved.titleHi || saved.titleEn}”`,
      target: paperId,
      actor: user,
    })
    return saved
  }
  const live = store.countLivePapersForTeacher(teacher.id)
  const max = Math.max(1, Number(cfg.maxActiveTests) || Number(teacher.maxActiveTests) || 1)
  if (live >= max) {
    const err = new Error(`Live test limit reached (${max}). Unpublish another or ask admin.`)
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = [`Live test limit reached (${max}). Unpublish another or ask admin.`]
    throw err
  }
  const livePaper = {
    ...existing,
    status: 'live',
    questionCount: (existing.questions || []).length,
    reviewNote: undefined,
    ownerTeacherId: teacher.id,
    teacherId: teacher.id,
    teacherName: teacher.name,
    orgId: teacher.orgId || existing.orgId,
  }
  const saved = store.upsertPaper(livePaper)
  store.appendAudit({
    action: 'teacher_plan',
    summaryEn: `Published paper “${saved.titleEn}” live`,
    summaryHi: `पेपर लाइव “${saved.titleHi || saved.titleEn}”`,
    target: paperId,
    actor: user,
  })
  return saved
}

function withdrawTeacherPaper(user, paperId) {
  const teacher = resolveSelfTeacher(user)
  const existing = store.getPaper(paperId)
  assertOwnsPaper(teacher, existing)
  if ((existing.status || 'draft') !== 'in_review') {
    const err = new Error('Not in review')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Not in review']
    throw err
  }
  const draft = {
    ...existing,
    status: 'draft',
    reviewNote: undefined,
    submittedForReviewAt: undefined,
  }
  const saved = store.upsertPaper(draft)
  store.appendAudit({
    action: 'teacher_plan',
    summaryEn: `Withdrew paper “${saved.titleEn}” from review`,
    summaryHi: `पेपर समीक्षा से वापस “${saved.titleHi || saved.titleEn}”`,
    target: paperId,
    actor: user,
  })
  return saved
}

/** Logged-in teacher: own papers (live / draft / review / …). */
function getTeacherSelfPapers(user, { status, pyq, certificate } = {}) {
  const teacher = resolveSelfTeacher(user)
  let papers = papersOwnedByTeacher(teacher).map((p) =>
    p.pyqYear != null && !p.isPyq ? { ...p, isPyq: true } : p
  )
  if (pyq === true || pyq === '1' || pyq === 'true') {
    papers = papers.filter((p) => p.isPyq)
  } else if (pyq === false || pyq === '0' || pyq === 'false') {
    papers = papers.filter((p) => !p.isPyq)
  }
  if (certificate === true || certificate === '1' || certificate === 'true') {
    papers = papers.filter((p) => p.isCertificateTest)
  } else if (certificate === false || certificate === '0' || certificate === 'false') {
    papers = papers.filter((p) => !p.isCertificateTest)
  }
  const counts = {
    all: papers.length,
    live: papers.filter((p) => paperStatusOf(p) === 'live').length,
    draft: papers.filter((p) => paperStatusOf(p) === 'draft').length,
    in_review: papers.filter((p) => paperStatusOf(p) === 'in_review').length,
    rejected: papers.filter((p) => paperStatusOf(p) === 'rejected').length,
    suspended: papers.filter((p) => paperStatusOf(p) === 'suspended').length,
  }
  const filter = status === 'published' ? 'live' : status
  if (filter && filter !== 'all') {
    papers = papers.filter((p) => paperStatusOf(p) === filter)
  }
  papers = papers
    .slice()
    .sort((a, b) => String(a.titleEn || '').localeCompare(String(b.titleEn || '')))
  return { papers, counts, teacher }
}

function studentUserIdCandidates(phone, membershipId) {
  const digits = String(phone || '').replace(/\D/g, '')
  const ids = new Set([membershipId, `student-${digits.slice(-4)}`, `student-${digits}`, digits])
  return [...ids].filter(Boolean)
}

function getStudentAdminDashboard(user, input = {}) {
  const actor = assertStaff(user)
  const phone = String(input.phone || '').replace(/\D/g, '')
  if (!phone || phone.length < 10) {
    const err = new Error('Student phone required')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Student phone required']
    throw err
  }

  const membership =
    (input.membershipId && store.getMembership(input.membershipId)) ||
    store
      .listInstitutionMemberships({
        role: 'student',
        activeOnly: false,
        institutionId: staffInstitutionFilter(actor),
      })
      .find((m) => store.normalizePhone(m.phone) === phone) ||
    null

  if (!membership) {
    const err = new Error('Student not found in your institution')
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

  const userIds = studentUserIdCandidates(phone, membership.id)
  const name = membership.name
  const inst = membership.institutionId
  const allAttempts = store.listAttempts({})
  const attempts = allAttempts.filter((a) => {
    if (!userIds.includes(a.userId)) return false
    const paper = store.getPaper(a.paperId)
    // Keep attempts only when paper is in-org (or paper missing but userIds are membership-scoped)
    return !paper || paper.orgId === inst || actor.role === 'super_admin'
  })
  const matchedUserIds = new Set(attempts.map((a) => a.userId))
  matchedUserIds.add(membership.id)

  const entitlements = store
    .listEntitlements({ userIds: matchedUserIds })
    .filter((e) => {
      if (e.status !== 'unlocked') return false
      const paper = store.getPaper(e.paperId)
      return !paper || paper.orgId === inst || actor.role === 'super_admin'
    })
  const invoices = store
    .listInvoices({ institutionId: staffInstitutionFilter(actor) || inst })
    .filter((i) => matchedUserIds.has(i.userId))

  const submitted = attempts.filter((a) => a.status === 'submitted')
  const inProgress = attempts.filter((a) => a.status === 'in_progress')
  const percents = submitted.map((a) => attemptPercent(a)).filter((n) => n != null)
  const avgSubmitPercent = percents.length
    ? Math.round((percents.reduce((s, n) => s + n, 0) / percents.length) * 10) / 10
    : null

  const paperIds = new Set([
    ...attempts.map((a) => a.paperId),
    ...entitlements.map((e) => e.paperId),
    ...invoices.map((i) => i.paperId),
  ])
  const paperRows = [...paperIds].map((paperId) => {
    const paper = store.getPaper(paperId)
    const paperAttempts = attempts.filter((a) => a.paperId === paperId)
    const paperSubmitted = paperAttempts.filter((a) => a.status === 'submitted')
    const bestVals = paperSubmitted.map((a) => attemptPercent(a)).filter((n) => n != null)
    const best = bestVals.length ? Math.max(...bestVals) : null
    const lastActivityAt = Math.max(
      0,
      ...paperAttempts.map((a) => a.submittedAt || a.startedAt),
      ...entitlements.filter((e) => e.paperId === paperId).map((e) => e.unlockedAt || 0)
    )
    return {
      paperId,
      titleEn: paper?.titleEn || paperId,
      titleHi: paper?.titleHi || paper?.titleEn || paperId,
      teacherName: paper?.teacherName || '—',
      category: paper?.category || 'school',
      status: paper?.status ?? 'live',
      priceInr: paper?.priceInr ?? 0,
      attempts: paperAttempts.length,
      submitted: paperSubmitted.length,
      inProgress: paperAttempts.filter((a) => a.status === 'in_progress').length,
      unlocked: entitlements.some((e) => e.paperId === paperId),
      bestPercent: best,
      lastActivityAt,
    }
  })

  const attemptRows = attempts
    .map((a) => {
      const paper = store.getPaper(a.paperId)
      return {
        attemptId: a.id,
        paperId: a.paperId,
        paperTitleEn: paper?.titleEn || a.paperId,
        paperTitleHi: paper?.titleHi || paper?.titleEn || a.paperId,
        teacherName: paper?.teacherName || '—',
        status: a.status,
        startedAt: a.startedAt,
        submittedAt: a.submittedAt,
        percent: a.status === 'submitted' ? attemptPercent(a) : null,
      }
    })
    .sort((a, b) => b.startedAt - a.startedAt)

  const payments = invoices
    .map((inv) => ({
      invoiceId: inv.id,
      paperId: inv.paperId,
      paperTitleEn: inv.paperTitleEn,
      paperTitleHi: inv.paperTitleHi,
      amountInr: inv.totalInr,
      refunded: Boolean(inv.refunded),
      createdAt: inv.createdAt,
    }))
    .sort((a, b) => b.createdAt - a.createdAt)

  const timeline = []
  for (const a of attempts) {
    const paper = store.getPaper(a.paperId)
    const title = paper?.titleEn || a.paperId
    timeline.push({
      id: `start-${a.id}`,
      at: a.startedAt,
      kind: 'attempt_start',
      labelEn: `Started “${title}”`,
      labelHi: `शुरू “${paper?.titleHi || title}”`,
      paperId: a.paperId,
    })
    if (a.submittedAt) {
      timeline.push({
        id: `sub-${a.id}`,
        at: a.submittedAt,
        kind: 'attempt_submit',
        labelEn: `Submitted “${title}”`,
        labelHi: `जमा “${paper?.titleHi || title}”`,
        paperId: a.paperId,
      })
    }
  }
  for (const inv of invoices) {
    timeline.push({
      id: `pay-${inv.id}`,
      at: inv.createdAt,
      kind: 'payment',
      labelEn: `Paid ₹${inv.totalInr} — ${inv.paperTitleEn}`,
      labelHi: `भुगतान ₹${inv.totalInr} — ${inv.paperTitleHi || inv.paperTitleEn}`,
      paperId: inv.paperId,
    })
  }
  for (const e of entitlements) {
    timeline.push({
      id: `unlock-${e.id}`,
      at: e.unlockedAt || 0,
      kind: 'unlock',
      labelEn: `Unlocked ${e.paperId}`,
      labelHi: `अनलॉक ${e.paperId}`,
      paperId: e.paperId,
    })
  }
  timeline.sort((a, b) => b.at - a.at)

  const spentInr = invoices.filter((i) => !i.refunded).reduce((s, i) => s + i.totalInr, 0)
  const refundedInr = invoices.filter((i) => i.refunded).reduce((s, i) => s + i.totalInr, 0)

  return {
    student: {
      membershipId: membership?.id || input.membershipId || `student-${phone.slice(-4)}`,
      phone,
      name,
      active: membership ? membership.active : input.active !== false,
      institutionId: membership?.institutionId || input.institutionId,
      institutionName: membership?.institutionName || input.institutionName,
      userIds: [...matchedUserIds],
    },
    profile: null,
    counts: {
      attemptsTotal: attempts.length,
      attemptsInProgress: inProgress.length,
      attemptsSubmitted: submitted.length,
      papersTouched: paperIds.size,
      unlocks: entitlements.length,
      wishlist: 0,
      spentInr: round2(spentInr),
      refundedInr: round2(refundedInr),
      avgSubmitPercent,
    },
    funnel: {
      unlocks: entitlements.length,
      starts: attempts.length,
      submits: submitted.length,
    },
    papers: paperRows.sort((a, b) => b.lastActivityAt - a.lastActivityAt),
    attempts: attemptRows,
    payments,
    timeline: timeline.slice(0, 40),
    generatedAt: Date.now(),
  }
}

function getPlatformAnalytics(user) {
  const actor = assertStaff(user)
  const institutionId = staffInstitutionFilter(actor)
  const papers = store.listAdminPapers({ institutionId }).papers
  const paperById = new Map(papers.map((p) => [p.id, p]))
  const paperIds = new Set(papers.map((p) => p.id))

  const livePapers = papers.filter((p) => (p.status ?? 'live') === 'live').length
  const draftPapers = papers.filter(
    (p) => p.status === 'draft' || p.status === 'in_review' || p.status === 'rejected'
  ).length
  const teachers = store.listTeachers({ institutionId }).length
  const attempts = store.listAttempts({ paperIds })
  const submitted = attempts.filter((a) => a.status === 'submitted')
  const inProgress = attempts.filter((a) => a.status === 'in_progress')
  const unlocks = store.listEntitlements({ paperIds }).filter((e) => e.status === 'unlocked').length

  const invoices = store.listInvoices({ institutionId })
  const activeInv = invoices.filter((i) => !i.refunded)
  const gmvInr = activeInv.reduce((s, i) => s + i.taxableInr, 0)
  const refundedInr = invoices.filter((i) => i.refunded).reduce((s, i) => s + i.totalInr, 0)

  const percents = submitted.map((a) => attemptPercent(a)).filter((n) => n != null)
  const avgSubmitPercent = percents.length
    ? Math.round((percents.reduce((s, n) => s + n, 0) / percents.length) * 10) / 10
    : null

  const byCatMap = new Map()
  for (const a of attempts) {
    const paper = paperById.get(a.paperId)
    if (!paper) continue
    const row = byCatMap.get(paper.category) || { attempts: 0, submitted: 0, percents: [] }
    row.attempts += 1
    if (a.status === 'submitted') {
      row.submitted += 1
      const pct = attemptPercent(a)
      if (pct != null) row.percents.push(pct)
    }
    byCatMap.set(paper.category, row)
  }
  const byCategory = [...byCatMap.entries()]
    .map(([category, row]) => ({
      category,
      attempts: row.attempts,
      submitted: row.submitted,
      avgPercent: row.percents.length
        ? Math.round((row.percents.reduce((s, n) => s + n, 0) / row.percents.length) * 10) / 10
        : null,
    }))
    .sort((a, b) => b.attempts - a.attempts)

  const byPaper = new Map()
  for (const a of submitted) {
    const paper = paperById.get(a.paperId)
    if (!paper) continue
    const row = byPaper.get(paper.id) || { submitted: 0, percents: [], paper }
    row.submitted += 1
    const pct = attemptPercent(a)
    if (pct != null) row.percents.push(pct)
    byPaper.set(paper.id, row)
  }
  const topPapers = [...byPaper.values()]
    .map((row) => ({
      paperId: row.paper.id,
      titleEn: row.paper.titleEn,
      titleHi: row.paper.titleHi,
      category: row.paper.category,
      submitted: row.submitted,
      avgPercent: row.percents.length
        ? Math.round((row.percents.reduce((s, n) => s + n, 0) / row.percents.length) * 10) / 10
        : null,
    }))
    .sort((a, b) => b.submitted - a.submitted)
    .slice(0, 5)

  return {
    livePapers,
    draftPapers,
    teachers,
    attemptsTotal: attempts.length,
    attemptsInProgress: inProgress.length,
    attemptsSubmitted: submitted.length,
    unlocks,
    gmvInr: round2(gmvInr),
    refundedInr: round2(refundedInr),
    avgSubmitPercent,
    funnel: {
      unlocks,
      starts: attempts.length,
      submits: submitted.length,
    },
    byCategory,
    topPapers,
    generatedAt: Date.now(),
  }
}

function reassignPaperTeacher(user, paperId, toTeacherId) {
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
  const target = store.getTeacher(toTeacherId)
  if (!target) {
    const err = new Error('Target teacher not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  if (target.status === 'suspended') {
    const err = new Error('Cannot reassign to a suspended teacher')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Cannot reassign to a suspended teacher']
    throw err
  }
  if (!canAccessOrg(actor, target.orgId)) {
    const err = new Error('Target teacher outside your institution')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
  const next = store.upsertPaper({
    ...paper,
    teacherName: target.name,
    ownerTeacherId: target.id,
    teacherId: target.id,
    orgId: target.orgId || paper.orgId,
  })
  store.appendAudit({
    action: 'teacher_plan',
    summaryEn: `Reassigned paper “${next.titleEn}” → ${target.name}`,
    summaryHi: `पेपर “${next.titleHi || next.titleEn}” → ${target.name}`,
    target: paperId,
    actor: user,
  })
  return next
}

function listTeacherObjections(user) {
  const teacher = resolveSelfTeacher(user)
  const paperIds = new Set(papersOwnedByTeacher(teacher).map((p) => p.id))
  const rows = []
  for (const objection of store.listObjections({ paperIds })) {
    const paper = store.getPaper(objection.paperId)
    if (!paper) continue
    const q = (paper.questions || []).find((x) => x.id === objection.questionId)
    rows.push({
      objection,
      paper,
      questionStemEn: q?.stemEn || objection.questionId,
      questionStemHi: q?.stemHi || objection.questionId,
    })
  }
  return rows.sort((a, b) => (b.objection.createdAt || 0) - (a.objection.createdAt || 0))
}

function resolveTeacherObjection(user, objectionId, action, opts = {}) {
  requireSelfTeacher(user, { requireActive: true })
  const teacher = resolveSelfTeacher(user)
  const objection = store.getObjection(objectionId)
  if (!objection) {
    const err = new Error('Objection not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  if (objection.status !== 'pending') {
    const err = new Error('Already resolved')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Already resolved']
    throw err
  }
  const paper = store.getPaper(objection.paperId)
  assertOwnsPaper(teacher, paper)
  const question = (paper.questions || []).find((q) => q.id === objection.questionId)
  if (!question) {
    const err = new Error('Question missing')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Question missing']
    throw err
  }

  if (action === 'reject') {
    const updated = store.upsertObjection({
      ...objection,
      status: 'rejected',
      resolvedAt: Date.now(),
      resolverNote: opts.note || 'Rejected',
    })
    store.appendAudit({
      action: 'answer_key',
      summaryEn: `Rejected objection ${objectionId}`,
      summaryHi: `आपत्ति अस्वीकृत ${objectionId}`,
      target: objectionId,
      actor: user,
    })
    return { objection: updated, rescored: 0 }
  }

  const nextCorrect =
    opts.correctOptionId ||
    objection.suggestedOptionId ||
    question.correctOptionId
  if (!(question.options || []).some((o) => o.id === nextCorrect)) {
    const err = new Error('Invalid correct option')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Invalid correct option']
    throw err
  }

  const questions = (paper.questions || []).map((q) =>
    q.id === question.id ? { ...q, correctOptionId: nextCorrect } : q
  )
  const savedPaper = store.upsertPaper({ ...paper, questions })

  const { scoreAttempt } = require('../catalog/attempts.service')
  const { syncCertificateAfterRescore } = require('../catalog/social.service')
  let rescored = 0
  const attempts = store.listAttempts({ paperIds: [paper.id] }).filter((a) => a.status === 'submitted')
  for (const a of attempts) {
    const answers = a.answers || {}
    if (!Object.prototype.hasOwnProperty.call(answers, objection.questionId)) continue
    const result = scoreAttempt(savedPaper, a)
    const nextAttempt = store.upsertAttempt({
      ...a,
      result,
      percent: result.percent,
    })
    syncCertificateAfterRescore(savedPaper, nextAttempt, result)
    rescored += 1
  }

  const updated = store.upsertObjection({
    ...objection,
    status: 'accepted',
    resolvedAt: Date.now(),
    resolverNote: opts.note || 'Accepted — key updated',
  })
  store.appendAudit({
    action: 'answer_key',
    summaryEn: `Accepted objection ${objectionId}; key updated (${rescored} attempts touched)`,
    summaryHi: `आपत्ति स्वीकृत ${objectionId}; कुंजी अपडेट`,
    target: objectionId,
    actor: user,
  })
  return { objection: updated, rescored }
}

module.exports = {
  getAdminEarnings,
  getTeacherSelfEarnings,
  getTeacherSelfInvoices,
  getTeacherAdminDashboard,
  getTeacherSelfDashboard,
  getTeacherSelfRails,
  getTeacherSelfPapers,
  getTeacherSelfPaper,
  createTeacherPaper,
  cloneTeacherPaper,
  saveTeacherPaper,
  publishTeacherPaper,
  withdrawTeacherPaper,
  listTeacherObjections,
  resolveTeacherObjection,
  getStudentAdminDashboard,
  getPlatformAnalytics,
  reassignPaperTeacher,
}
