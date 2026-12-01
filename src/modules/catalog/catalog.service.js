/**
 * Public student catalog: live papers + teacher profiles.
 * Students only see papers from teachers who onboarded them.
 */
const store = require('../../store/memoryStore')
const {
  CBT_TUTORIAL_PAPER_ID,
  studentCanSeeOwnedContent,
  studentCanSeeTeacher,
} = require('./studentScope')

function paperStatus(p) {
  return p.status || 'live'
}

function isPubliclyAccessiblePaper(paper) {
  if (!paper) return false
  if (store.isPaperHidden(paper.id)) return false
  if (paperStatus(paper) !== 'live') return false
  const ownerId = paper.ownerTeacherId || paper.teacherId
  if (ownerId) {
    const teacher = store.getTeacher(ownerId)
    if (teacher?.status === 'suspended') return false
  }
  return true
}

/** Browse marketplace — excludes the dedicated CBT sample paper. */
function isBrowseablePaper(paper) {
  return isPubliclyAccessiblePaper(paper) && !paper.isCbtTutorial
}

function studentUserIds(user) {
  const digits = String(user?.phone || '').replace(/\D/g, '')
  const membership = store
    .listInstitutionMemberships({ role: 'student', activeOnly: false })
    .find((m) => store.normalizePhone(m.phone) === store.normalizePhone(user?.phone))
  const ids = new Set([
    user?.id,
    user?.membershipId,
    membership?.id,
    digits ? `student-${digits.slice(-4)}` : null,
    digits ? `student-${digits}` : null,
    digits || null,
  ])
  return [...ids].filter(Boolean)
}

/** Sample CBT paper for the tutorial — not listed in browse. */
function getCbtTutorial(user) {
  const flags = store.getFeatureFlags()
  if (flags.cbtTutorial === false) {
    return { enabled: false, paper: null, completed: false, inProgressAttemptId: null }
  }
  const paper = store.getPaper(CBT_TUTORIAL_PAPER_ID)
  if (!paper || paperStatus(paper) !== 'live') {
    return { enabled: true, paper: null, completed: false, inProgressAttemptId: null }
  }

  let completed = false
  let inProgressAttemptId = null
  if (user?.role === 'student') {
    const idSet = new Set(studentUserIds(user))
    const now = Date.now()
    const mine = store.listAttempts({}).filter((a) => idSet.has(a.userId) && a.paperId === paper.id)
    completed = mine.some((a) => a.status === 'submitted')
    const open = mine.find((a) => a.status === 'in_progress' && a.serverEndsAt > now)
    if (open) inProgressAttemptId = open.id
  }

  return {
    enabled: true,
    paper: stripAnswerKeys(paper),
    completed,
    inProgressAttemptId,
  }
}

function normalizePyqFlags(paper) {
  if (!paper) return paper
  if (paper.isPyq) return paper
  if (paper.pyqYear != null && Number(paper.pyqYear) > 0) {
    return { ...paper, isPyq: true }
  }
  return paper
}

function isPyqPaper(paper) {
  const p = normalizePyqFlags(paper)
  return Boolean(p?.isPyq)
}

function applyPaperFilters(papers, { category, pricing, language, teacherId, q } = {}) {
  let rows = papers
  if (category && category !== 'all') {
    rows = rows.filter((p) => p.category === category)
  }
  if (pricing === 'free') rows = rows.filter((p) => !(Number(p.priceInr) > 0))
  if (pricing === 'paid') rows = rows.filter((p) => Number(p.priceInr) > 0)
  if (language && language !== 'all') {
    rows = rows.filter((p) => Array.isArray(p.languages) && p.languages.includes(language))
  }
  if (teacherId && teacherId !== 'all') {
    rows = rows.filter((p) => (p.ownerTeacherId || p.teacherId) === teacherId)
  }
  const query = String(q || '')
    .trim()
    .toLowerCase()
  if (query) {
    rows = rows.filter((p) => {
      const hay = [p.titleEn, p.titleHi, p.teacherName, p.category, p.id]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      return hay.includes(query)
    })
  }
  return rows
    .slice()
    .sort((a, b) => String(a.titleEn || '').localeCompare(String(b.titleEn || '')))
}

/** Public browse list — live papers only (scoped to onboarder teachers for students). */
function listPublicPapers({ category, pricing, language, teacherId, q, user } = {}) {
  let papers = store.listAdminPapers({}).papers.filter(isBrowseablePaper)
  papers = papers.filter((p) => studentCanSeeOwnedContent(user, p))
  return applyPaperFilters(papers, { category, pricing, language, teacherId, q }).map(stripAnswerKeys)
}

/** Strip grading keys from questions — safe for browse / paper detail previews. */
function stripAnswerKeys(paper) {
  if (!paper) return paper
  const questions = (paper.questions || []).map((q) => {
    if (!q || typeof q !== 'object') return q
    const {
      correctOptionId: _c,
      correctOptionIds: _cs,
      numericAnswer: _n,
      numericTolerance: _t,
      answerKeyEn: _ake,
      answerKeyHi: _akh,
      explanationEn: _ee,
      explanationHi: _eh,
      ...rest
    } = q
    return rest
  })
  return { ...paper, questions }
}

/**
 * Marketplace is unauthenticated discovery — never ship stems, options, or answer keys.
 * Private catalog returns stems without keys; attempts load full paper server-side.
 */
function sanitizeMarketplacePaper(paper) {
  if (!paper) return paper
  const {
    questions: _questions,
    sections: _sections,
    markingScheme: _markingScheme,
    instructionsEn: _instructionsEn,
    instructionsHi: _instructionsHi,
    ...safe
  } = paper
  return {
    ...safe,
    questionCount: Number(paper.questionCount) || (Array.isArray(paper.questions) ? paper.questions.length : 0),
  }
}

/**
 * Public marketplace — all live teacher content (not scoped to onboarders).
 * Used for discovery + self-join; attempts/checkout still require join + private catalog rules.
 */
function listMarketplacePapers({ category, pricing, language, teacherId, q } = {}) {
  const papers = store.listAdminPapers({}).papers.filter(isBrowseablePaper)
  return applyPaperFilters(papers, { category, pricing, language, teacherId, q }).map(
    sanitizeMarketplacePaper
  )
}

function getMarketplacePaper(paperId) {
  const paper = store.getPaper(paperId)
  if (!paper || !isBrowseablePaper(paper)) {
    const err = new Error('Paper not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  return sanitizeMarketplacePaper(paper)
}

function listMarketplaceTeachers({ q } = {}) {
  const live = store.listAdminPapers({}).papers.filter(isBrowseablePaper)
  const countByTeacher = new Map()
  for (const p of live) {
    const tid = p.ownerTeacherId || p.teacherId
    if (!tid) continue
    countByTeacher.set(tid, (countByTeacher.get(tid) || 0) + 1)
  }

  const query = String(q || '')
    .trim()
    .toLowerCase()
  const teachers = store
    .listTeachers({})
    .map((t) => toPublicProfile(t))
    .filter(Boolean)
    .filter((t) => (countByTeacher.get(t.id) || 0) > 0)
    .filter((t) => {
      if (!query) return true
      const hay = [t.name, t.subjectsEn, t.subjectsHi, t.bioEn, t.bioHi].filter(Boolean).join(' ').toLowerCase()
      return hay.includes(query)
    })
    .map((t) => ({
      ...t,
      livePaperCount: countByTeacher.get(t.id) || 0,
    }))
    .sort((a, b) => b.livePaperCount - a.livePaperCount || a.name.localeCompare(b.name))

  return { teachers }
}

function studentJoinedTeacher(user, teacher) {
  if (!user || user.role !== 'student' || !teacher?.phone) return false
  const teacherPhone = store.normalizePhone(teacher.phone)
  const phone = store.normalizePhone(user.phone)
  return store
    .listInstitutionMemberships({ role: 'student', activeOnly: true })
    .some((m) => {
      if (store.normalizePhone(m.phone) !== phone) return false
      if (m.institutionId !== teacher.orgId) return false
      return [m.createdByPhone, ...(m.onboarderPhones || [])]
        .filter(Boolean)
        .map((p) => store.normalizePhone(p))
        .includes(teacherPhone)
    })
}

function getMarketplaceTeacher(teacherId, user) {
  const teacher = store.getTeacher(teacherId)
  const profile = toPublicProfile(teacher)
  if (!profile) {
    const err = new Error('Teacher not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  const papers = listMarketplacePapers({ teacherId: profile.id })
  return {
    profile: { ...profile, livePaperCount: papers.length },
    papers,
    joined: studentJoinedTeacher(user, teacher),
  }
}

/** Student self-onboards under a teacher so that teacher's content unlocks in private browse. */
function joinTeacher(user, teacherId) {
  if (!user) {
    const err = new Error('Unauthorized')
    err.status = 401
    err.code = 'UNAUTHORIZED'
    throw err
  }
  if (user.role !== 'student') {
    const err = new Error('Students only')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
  const teacher = store.getTeacher(teacherId)
  const profile = toPublicProfile(teacher)
  if (!profile || !teacher?.phone) {
    const err = new Error('Teacher not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  const org = store.getOrg(teacher.orgId)
  if (!org) {
    const err = new Error('Teacher institution missing')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Teacher institution missing']
    throw err
  }

  const phone = store.normalizePhone(user.phone)
  const existing = store
    .listInstitutionMemberships({ role: 'student', activeOnly: false })
    .find(
      (m) =>
        store.normalizePhone(m.phone) === phone &&
        m.institutionId === teacher.orgId
    )
  const already = Boolean(
    existing &&
      [existing.createdByPhone, ...(existing.onboarderPhones || [])]
        .filter(Boolean)
        .map((p) => store.normalizePhone(p))
        .includes(store.normalizePhone(teacher.phone))
  )

  const membership = store.upsertMembership({
    phone: user.phone,
    name: user.name || existing?.name || 'Student',
    institutionId: teacher.orgId,
    institutionName: org.name,
    subdomain: org.subdomain,
    role: 'student',
    active: true,
    createdByPhone: teacher.phone,
  })

  store.appendAudit({
    action: 'student_self_join',
    summaryEn: `Student ${membership.name} joined teacher ${teacher.name}`,
    summaryHi: `छात्र ${membership.name} ने शिक्षक ${teacher.name} से जुड़ा`,
    target: membership.id,
    actor: user,
  })

  return {
    membership,
    teacher: { ...profile, livePaperCount: listMarketplacePapers({ teacherId: profile.id }).length },
    alreadyJoined: already,
  }
}

/** Live previous-year papers with exam/year/search facets. */
function listPyqPapers({ category, year, q, pricing, language, user } = {}) {
  const flags = store.getFeatureFlags()
  if (flags.pyqArchive === false) {
    return { papers: [], facets: { years: [], categories: [] }, enabled: false }
  }

  let papers = listPublicPapers({ pricing, language, user })
    .map(normalizePyqFlags)
    .filter(isPyqPaper)

  const yearSet = new Set()
  const categorySet = new Set()
  for (const p of papers) {
    if (p.pyqYear != null) yearSet.add(Number(p.pyqYear))
    if (p.category) categorySet.add(p.category)
  }

  if (category && category !== 'all') {
    papers = papers.filter((p) => p.category === category)
  }
  if (year != null && year !== '' && year !== 'all') {
    const y = Number(year)
    if (Number.isFinite(y)) papers = papers.filter((p) => Number(p.pyqYear) === y)
  }
  const query = String(q || '')
    .trim()
    .toLowerCase()
  if (query) {
    papers = papers.filter((p) => {
      const hay = [
        p.titleEn,
        p.titleHi,
        p.category,
        p.pyqYear,
        p.pyqSession,
        p.teacherName,
      ]
        .filter((x) => x != null && x !== '')
        .join(' ')
        .toLowerCase()
      return hay.includes(query)
    })
  }

  papers = papers.slice().sort((a, b) => {
    const ya = Number(b.pyqYear) || 0
    const yb = Number(a.pyqYear) || 0
    if (ya !== yb) return ya - yb
    return String(a.titleEn || '').localeCompare(String(b.titleEn || ''))
  })

  return {
    papers,
    facets: {
      years: [...yearSet].sort((a, b) => b - a),
      categories: [...categorySet].sort(),
    },
    enabled: true,
  }
}

/** Live certificate-award papers. */
function listCertificateTests({ category, q, pricing, language, user } = {}) {
  const flags = store.getFeatureFlags()
  if (flags.certificates === false) {
    return { papers: [], facets: { categories: [] }, enabled: false }
  }

  let papers = listPublicPapers({ pricing, language, user }).filter((p) => p.isCertificateTest)

  const categorySet = new Set()
  for (const p of papers) {
    if (p.category) categorySet.add(p.category)
  }

  if (category && category !== 'all') {
    papers = papers.filter((p) => p.category === category)
  }
  const query = String(q || '')
    .trim()
    .toLowerCase()
  if (query) {
    papers = papers.filter((p) => {
      const hay = [
        p.titleEn,
        p.titleHi,
        p.category,
        p.teacherName,
        p.certificateTitleEn,
        p.certificateTitleHi,
        p.certificateMinPercent,
      ]
        .filter((x) => x != null && x !== '')
        .join(' ')
        .toLowerCase()
      return hay.includes(query)
    })
  }

  papers = papers
    .slice()
    .sort((a, b) => String(a.titleEn || '').localeCompare(String(b.titleEn || '')))

  return {
    papers,
    facets: { categories: [...categorySet].sort() },
    enabled: true,
  }
}

/**
 * @param {{ includeAnswerKeys?: boolean }} [opts]
 *   includeAnswerKeys — internal attempt start only; never expose via HTTP list/detail.
 */
function getPublicPaper(paperId, user, opts = {}) {
  const paper = store.getPaper(paperId)
  if (!paper || !isPubliclyAccessiblePaper(paper)) {
    const err = new Error('Paper not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  // Tutorial paper stays reachable for the CBT walkthrough.
  if (!studentCanSeeOwnedContent(user, paper, { allowTutorial: true })) {
    const err = new Error('Paper not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  return opts.includeAnswerKeys ? paper : stripAnswerKeys(paper)
}

function toPublicProfile(teacher) {
  if (!teacher) return null
  if (teacher.status === 'suspended' || teacher.status === 'invited') return null
  return {
    id: teacher.id,
    name: teacher.name,
    bioEn: teacher.bioEn || '',
    bioHi: teacher.bioHi || '',
    subjectsEn: teacher.subjectsEn || '',
    subjectsHi: teacher.subjectsHi || '',
    rating: Number(teacher.rating) || 0,
    ratingCount: Number(teacher.ratingCount) || 0,
    verified: Boolean(teacher.kycVerified),
    orgId: teacher.orgId,
  }
}

function findTeacherPublic(idOrName) {
  const key = String(idOrName || '').trim()
  if (!key) return null
  const byId = store.getTeacher(key)
  if (byId) return toPublicProfile(byId)
  const all = store.listTeachers({})
  const byName = all.find((t) => t.name === key)
  return toPublicProfile(byName || null)
}

function getPublicTeacher(idOrName, user) {
  const flags = store.getFeatureFlags()
  const profile = findTeacherPublic(idOrName)
  if (!profile) {
    const err = new Error('Teacher not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  if (!studentCanSeeTeacher(user, profile.id)) {
    const err = new Error('Teacher not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  const papers = listPublicPapers({ user }).filter(
    (p) => p.ownerTeacherId === profile.id || p.teacherId === profile.id
  )
  return {
    profile,
    papers,
    profilesEnabled: flags.teacherProfiles !== false,
  }
}

function ratePublicTeacher(user, teacherId, stars) {
  if (!user || user.role !== 'student') {
    const err = new Error('Students only')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
  const flags = store.getFeatureFlags()
  if (flags.teacherProfiles === false) {
    const err = new Error('Teacher profiles disabled')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
  const teacher = store.getTeacher(teacherId)
  const profile = toPublicProfile(teacher)
  if (!profile || !studentCanSeeTeacher(user, profile.id)) {
    const err = new Error('Teacher not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  const s = Math.min(5, Math.max(1, Math.round(Number(stars) || 0)))
  if (s < 1) {
    const err = new Error('Invalid rating')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Invalid rating']
    throw err
  }
  if (store.hasTeacherRating(user.id, teacher.id)) {
    const err = new Error('Already rated')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Already rated']
    throw err
  }
  store.setTeacherRating(user.id, teacher.id, s)
  const ratingCount = (Number(teacher.ratingCount) || 0) + 1
  const total = (Number(teacher.rating) || 0) * (ratingCount - 1) + s
  const rating = Math.round((total / ratingCount) * 10) / 10
  const saved = store.upsertTeacher({ ...teacher, rating, ratingCount })
  store.appendAudit({
    action: 'teacher_plan',
    summaryEn: `Student rated teacher ${saved.name} ${s}★`,
    summaryHi: `छात्र ने शिक्षक ${saved.name} को ${s}★ रेट किया`,
    target: saved.id,
    actor: user,
  })
  return toPublicProfile(saved)
}

function studentUserIds(user) {
  const digits = String(user.phone || '').replace(/\D/g, '')
  const ids = new Set([
    user.id,
    user.membershipId,
    digits ? `student-${digits.slice(-4)}` : null,
    digits ? `student-${digits}` : null,
    digits || null,
  ])
  return [...ids].filter(Boolean)
}

/** Student files answer-key objection (lands in teacher inbox for that paper). */
function fileStudentObjection(user, input = {}) {
  if (!user || user.role !== 'student') {
    const err = new Error('Students only')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
  const reason = String(input.reason || '').trim()
  if (!reason) {
    const err = new Error('Reason is required')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Reason is required']
    throw err
  }
  const paperId = String(input.paperId || '')
  const questionId = String(input.questionId || '')
  const attemptId = String(input.attemptId || '')
  if (!paperId || !questionId || !attemptId) {
    const err = new Error('paperId, questionId, and attemptId are required')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['paperId, questionId, and attemptId are required']
    throw err
  }
  const paper = store.getPaper(paperId)
  if (!paper) {
    const err = new Error('Paper not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  if (!(paper.questions || []).some((q) => q.id === questionId)) {
    const err = new Error('Question not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }

  const attempt = store.getAttempt(attemptId)
  const myIds = new Set(studentUserIds(user))
  if (attempt) {
    if (!myIds.has(attempt.userId)) {
      const err = new Error('Not your attempt')
      err.status = 403
      err.code = 'FORBIDDEN'
      throw err
    }
    if (attempt.paperId !== paperId) {
      const err = new Error('Attempt does not match paper')
      err.status = 400
      err.code = 'VALIDATION'
      err.errors = ['Attempt does not match paper']
      throw err
    }
    if (attempt.status !== 'submitted') {
      const err = new Error('Only submitted attempts can raise objections')
      err.status = 400
      err.code = 'VALIDATION'
      err.errors = ['Only submitted attempts can raise objections']
      throw err
    }
  }

  // Prefer stable membership id when available so teacher tooling can map students
  const membership =
    (user.membershipId && store.getMembership(user.membershipId)) ||
    store
      .listInstitutionMemberships({ role: 'student', activeOnly: true })
      .find((m) => store.normalizePhone(m.phone) === store.normalizePhone(user.phone))
  const userId = membership?.id || user.id
  const studentName = membership?.name || user.name || 'Student'

  for (const uid of [userId, user.id, ...studentUserIds(user)]) {
    const open = store.findOpenObjection(paperId, questionId, uid)
    if (open) {
      const err = new Error('Objection already filed for this question')
      err.status = 400
      err.code = 'VALIDATION'
      err.errors = ['Objection already filed for this question']
      err.objection = open
      throw err
    }
  }

  const objection = store.upsertObjection({
    id: `obj-${Date.now()}`,
    paperId,
    questionId,
    attemptId,
    userId,
    studentName,
    reason,
    suggestedOptionId: input.suggestedOptionId || undefined,
    status: 'pending',
    createdAt: Date.now(),
  })
  store.appendAudit({
    action: 'answer_key',
    summaryEn: `Student objection on ${paper.titleEn || paperId} / ${questionId}`,
    summaryHi: `छात्र आपत्ति ${paper.titleHi || paper.titleEn || paperId}`,
    target: objection.id,
    actor: user,
  })
  return objection
}

function listStudentObjectionsForAttempt(user, attemptId) {
  if (!user || user.role !== 'student') {
    const err = new Error('Students only')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
  const myIds = new Set(studentUserIds(user))
  const membership = store
    .listInstitutionMemberships({ role: 'student', activeOnly: false })
    .find((m) => store.normalizePhone(m.phone) === store.normalizePhone(user.phone))
  if (membership) myIds.add(membership.id)

  const attempt = store.getAttempt(attemptId)
  if (attempt && !myIds.has(attempt.userId)) {
    const err = new Error('Not your attempt')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }

  return store
    .listObjections({})
    .filter((o) => o.attemptId === attemptId && myIds.has(o.userId))
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
}

module.exports = {
  listPublicPapers,
  listMarketplacePapers,
  getMarketplacePaper,
  listMarketplaceTeachers,
  getMarketplaceTeacher,
  joinTeacher,
  listPyqPapers,
  listCertificateTests,
  getPublicPaper,
  getPublicTeacher,
  ratePublicTeacher,
  fileStudentObjection,
  listStudentObjectionsForAttempt,
  getCbtTutorial,
  CBT_TUTORIAL_PAPER_ID,
}
