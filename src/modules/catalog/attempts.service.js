/**
 * Student attempt lifecycle: start → save → submit → result/analysis.
 */
const store = require('../../store/memoryStore')
const { listPublicPapers, getPublicPaper } = require('./catalog.service')
const { issueCertificateOnSubmit } = require('./social.service')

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

function assertOwnsAttempt(user, attempt) {
  if (!attempt) {
    const err = new Error('Attempt not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  const ids = new Set(studentUserIds(user))
  if (!ids.has(attempt.userId)) {
    const err = new Error('Not your attempt')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
}

function isAnswerCorrect(question, answer) {
  if (answer == null || String(answer).trim() === '') return 'unattempted'
  const type = question.type || 'mcq'
  if (type === 'numerical') {
    const expected = question.correctNumeric
    if (expected == null || Number.isNaN(Number(expected))) return 'wrong'
    const given = Number(String(answer).trim())
    if (Number.isNaN(given)) return 'wrong'
    const tol = Math.max(0, Number(question.tolerance) || 0)
    return Math.abs(given - Number(expected)) <= tol ? 'correct' : 'wrong'
  }
  if (type === 'multi_correct') {
    const expected = (question.correctOptionIds || [question.correctOptionId].filter(Boolean))
      .slice()
      .sort()
      .join(',')
    const given = String(answer)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .sort()
      .join(',')
    return given && given === expected ? 'correct' : 'wrong'
  }
  if (type === 'fill_blank') {
    const norm = (s) =>
      String(s || '')
        .normalize('NFC')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, ' ')
    const given = norm(answer)
    const en = norm(question.correctFillEn)
    const hi = norm(question.correctFillHi)
    if (!en && !hi) return 'wrong'
    return given === en || given === hi ? 'correct' : 'wrong'
  }
  // mcq / true_false / assertion_reason
  return answer === question.correctOptionId ? 'correct' : 'wrong'
}

function scoreAttempt(paper, attempt) {
  let score = 0
  let maxScore = 0
  let correct = 0
  let wrong = 0
  let unattempted = 0
  const penalty = Math.max(0, Number(paper.markingScheme?.wrongPenalty) || 0)
  for (const q of paper.questions || []) {
    const marks = Math.max(0, Number(q.marks) || 1)
    maxScore += marks
    const status = isAnswerCorrect(q, attempt.answers?.[q.id])
    if (status === 'correct') {
      correct += 1
      score += marks
    } else if (status === 'wrong') {
      wrong += 1
      score -= penalty
    } else unattempted += 1
  }
  score = Math.max(0, score)
  const percent = maxScore > 0 ? Math.round((score / maxScore) * 1000) / 10 : 0
  return {
    attemptId: attempt.id,
    paperId: paper.id,
    score,
    maxScore,
    percent,
    correct,
    wrong,
    unattempted,
  }
}

function buildAnalysis(paper, attempt, result) {
  const byKey = new Map()
  const review = []
  const n = Math.max(1, (paper.questions || []).length)
  const allottedSec = Math.max(n, Number(paper.durationSec) || n)
  const idealSec = Math.max(1, Math.round(allottedSec / n))
  const end = attempt.submittedAt || Date.now()
  const elapsedSec = Math.max(0, Math.round((end - attempt.startedAt) / 1000))
  const dwell = attempt.dwellMs || {}
  const dwellSum = Object.values(dwell).reduce((s, v) => s + (v || 0), 0)

  for (const [index, q] of (paper.questions || []).entries()) {
    const topicEn = (q.topicEn || 'General').trim() || 'General'
    const topicHi = (q.topicHi || 'सामान्य').trim() || 'सामान्य'
    const key = topicEn.toLowerCase()
    let stat = byKey.get(key)
    if (!stat) {
      stat = {
        topicEn,
        topicHi,
        total: 0,
        correct: 0,
        wrong: 0,
        unattempted: 0,
        masteryPercent: 0,
      }
      byKey.set(key, stat)
    }
    stat.total += 1
    const ans = attempt.answers?.[q.id]
    const status = isAnswerCorrect(q, ans)
    if (status === 'correct') stat.correct += 1
    else if (status === 'wrong') stat.wrong += 1
    else stat.unattempted += 1

    const spentSec =
      dwellSum > 0 && dwell[q.id] != null
        ? Math.round((dwell[q.id] || 0) / 1000)
        : Math.round(elapsedSec / n)

    if (status !== 'correct') {
      const correctOpt = (q.options || []).find((o) => o.id === q.correctOptionId)
      const chosenOpt = ans ? (q.options || []).find((o) => o.id === String(ans)) : undefined
      let correctEn = correctOpt?.en || ''
      let correctHi = correctOpt?.hi || correctEn
      if (!correctEn && q.correctNumeric != null) {
        correctEn = String(q.correctNumeric)
        correctHi = correctEn
      }
      if (!correctEn && (q.correctFillEn || q.correctFillHi)) {
        correctEn = q.correctFillEn || q.correctFillHi || ''
        correctHi = q.correctFillHi || q.correctFillEn || ''
      }
      let chosenEn = chosenOpt?.en
      let chosenHi = chosenOpt?.hi
      if (ans != null && String(ans).trim() !== '' && !chosenOpt) {
        chosenEn = String(ans)
        chosenHi = String(ans)
      }
      review.push({
        questionId: q.id,
        questionIndex: index + 1,
        status,
        stemEn: q.stemEn,
        stemHi: q.stemHi,
        topicEn,
        topicHi,
        chosenOptionId: chosenOpt?.id,
        chosenEn,
        chosenHi,
        correctOptionId: q.correctOptionId,
        correctEn,
        correctHi,
        explanationEn: q.explanationEn || '',
        explanationHi: q.explanationHi || q.explanationEn || '',
        marks: Math.max(0, Number(q.marks) || 1),
        spentSec,
        idealSec,
      })
    }
  }

  const topics = [...byKey.values()].map((t) => ({
    ...t,
    masteryPercent: t.total ? Math.round((t.correct / t.total) * 100) : 0,
  }))
  const weakTopics = topics.filter((t) => t.masteryPercent < 60)
  const recommendations = weakTopics.slice(0, 3).map((t) => ({
    en: `Revise ${t.topicEn} — mastery ${t.masteryPercent}%`,
    hi: `${t.topicHi} दोहराएँ — दक्षता ${t.masteryPercent}%`,
  }))

  return {
    attemptId: attempt.id,
    paperId: paper.id,
    topics,
    weakTopics,
    review,
    recommendations,
    time: {
      totalSpentSec: dwellSum > 0 ? Math.round(dwellSum / 1000) : elapsedSec,
      idealTotalSec: idealSec * n,
      allottedSec,
      perQuestion: (paper.questions || []).map((q, index) => {
        const spentSec =
          dwellSum > 0 && dwell[q.id] != null
            ? Math.round((dwell[q.id] || 0) / 1000)
            : Math.round(elapsedSec / n)
        return {
          questionId: q.id,
          index,
          spentSec,
          idealSec,
          overIdeal: spentSec > idealSec * 1.25,
        }
      }),
    },
    progress: {
      attemptNumber: 1,
      previousPercent: null,
      delta: null,
    },
  }
}

function startAttempt(user, paperId, opts = {}) {
  requireStudent(user)
  if (!opts.instructionsAck) {
    const err = new Error('Acknowledge the exam instructions before starting.')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Acknowledge the exam instructions before starting.']
    throw err
  }
  const paper = getPublicPaper(paperId, user, { includeAnswerKeys: true })
  const platform = store.getPlatformConfig()
  if (platform.maintenanceMode) {
    const err = new Error('Maintenance mode — new attempts are paused.')
    err.status = 503
    err.code = 'MAINTENANCE'
    throw err
  }
  const ids = studentUserIds(user)
  const idSet = new Set(ids)
  const now = Date.now()
  const existing = store
    .listAttempts({ paperIds: [paperId] })
    .find((a) => idSet.has(a.userId) && a.status === 'in_progress' && a.serverEndsAt > now)
  if (existing) return existing

  if (Number(paper.priceInr) > 0 && !store.hasEntitlement(idSet, paperId)) {
    const err = new Error('Payment required before starting this test')
    err.status = 402
    err.code = 'PAYMENT_REQUIRED'
    throw err
  }

  const membership = store
    .listInstitutionMemberships({ role: 'student', activeOnly: true })
    .find((m) => store.normalizePhone(m.phone) === store.normalizePhone(user.phone))
  const userId = membership?.id || user.id
  const sections = paper.sections || []
  const allIds = (paper.questions || []).map((q) => q.id)
  const questionOrder = sections.length
    ? [
        ...sections.flatMap((sec) => (sec.questionIds || []).filter((id) => allIds.includes(id))),
        ...allIds.filter((id) => !sections.some((sec) => (sec.questionIds || []).includes(id))),
      ]
    : allIds
  const firstSection = sections[0]
  const sectionEndsAt =
    firstSection && Number(firstSection.durationSec) > 0
      ? now + Number(firstSection.durationSec) * 1000
      : undefined
  const firstQ = questionOrder[0]
  const attempt = store.upsertAttempt({
    id: `att-${paperId}-${now}`,
    paperId,
    userId,
    studentName: membership?.name || user.name || 'Student',
    status: 'in_progress',
    startedAt: now,
    serverEndsAt: now + Math.max(60, Number(paper.durationSec) || 600) * 1000,
    answers: {},
    marked: [],
    visited: firstQ ? [firstQ] : [],
    currentIndex: 0,
    dwellMs: {},
    questionOrder,
    optionOrder: {},
    tabSwitchCount: 0,
    instructionsAckAt: now,
    currentSectionIndex: sections.length ? 0 : undefined,
    sectionEndsAt,
    lockedSectionIds: [],
  })
  store.appendAudit({
    action: 'attempt_start',
    summaryEn: `Started “${paper.titleEn}”`,
    summaryHi: `शुरू “${paper.titleHi || paper.titleEn}”`,
    target: attempt.id,
    actor: user,
  })
  return attempt
}

function getAttemptForStudent(user, attemptId) {
  requireStudent(user)
  const attempt = store.getAttempt(attemptId)
  assertOwnsAttempt(user, attempt)
  return attempt
}

function saveAttempt(user, attemptId, patch = {}) {
  requireStudent(user)
  const attempt = store.getAttempt(attemptId)
  assertOwnsAttempt(user, attempt)
  if (attempt.status !== 'in_progress') {
    const err = new Error('Attempt not editable')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Attempt not editable']
    throw err
  }
  // Integrity / section timers are server-owned (tab-switch + advance-section).
  // Never accept client overrides for those fields.
  const next = {
    ...attempt,
    answers: patch.answers ?? attempt.answers,
    marked: patch.marked ?? attempt.marked,
    visited: patch.visited ?? attempt.visited,
    currentIndex: patch.currentIndex ?? attempt.currentIndex,
    dwellMs: patch.dwellMs ?? attempt.dwellMs,
    scratchNotes: patch.scratchNotes ?? attempt.scratchNotes,
    pendingSaves: patch.pendingSaves ?? attempt.pendingSaves,
  }
  return store.upsertAttempt(next)
}

function recordTabSwitch(user, attemptId) {
  const attempt = getAttemptForStudent(user, attemptId)
  if (attempt.status !== 'in_progress') return attempt
  return store.upsertAttempt({
    ...attempt,
    tabSwitchCount: (attempt.tabSwitchCount || 0) + 1,
  })
}

function getAttemptIntegrity(user, attemptId) {
  const attempt = getAttemptForStudent(user, attemptId)
  const paper = store.getPaper(attempt.paperId)
  return {
    flags: {
      shuffleQuestions: false,
      shuffleOptions: false,
      trackTabSwitch: true,
      ...(paper?.integrity || {}),
    },
    tabSwitchCount: attempt.tabSwitchCount || 0,
    shuffled: Boolean(attempt.questionOrder?.length),
  }
}

function submitAttempt(user, attemptId, opts = {}) {
  requireStudent(user)
  const attempt = store.getAttempt(attemptId)
  assertOwnsAttempt(user, attempt)
  const paper = store.getPaper(attempt.paperId)
  if (!paper) {
    const err = new Error('Paper missing')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  if (attempt.status === 'submitted' && attempt.result) {
    return { attempt, result: attempt.result, analysis: attempt.analysis }
  }
  const submitted = {
    ...attempt,
    status: 'submitted',
    submittedAt: Date.now(),
    studentName: opts.studentName || attempt.studentName,
  }
  const result = scoreAttempt(paper, submitted)
  const analysis = buildAnalysis(paper, submitted, result)
  let saved = store.upsertAttempt({
    ...submitted,
    percent: result.percent,
    result,
    analysis,
  })
  const certificate = issueCertificateOnSubmit(paper, saved, result)
  if (certificate) {
    saved = store.getAttempt(saved.id) || { ...saved, certificate }
  }
  store.appendAudit({
    action: 'attempt_submit',
    summaryEn: `Submitted “${paper.titleEn}” — ${result.percent}%`,
    summaryHi: `जमा “${paper.titleHi || paper.titleEn}” — ${result.percent}%`,
    target: saved.id,
    actor: user,
  })
  return { attempt: saved, result, analysis, certificate: certificate || saved.certificate || null }
}

function getResult(user, attemptId) {
  const attempt = getAttemptForStudent(user, attemptId)
  if (attempt.status !== 'submitted') {
    const err = new Error('Attempt not submitted')
    err.status = 400
    err.code = 'VALIDATION'
    throw err
  }
  if (attempt.result) return attempt.result
  const paper = store.getPaper(attempt.paperId)
  const result = scoreAttempt(paper, attempt)
  const analysis = buildAnalysis(paper, attempt, result)
  store.upsertAttempt({ ...attempt, result, analysis, percent: result.percent })
  return result
}

function getAnalysis(user, attemptId) {
  const attempt = getAttemptForStudent(user, attemptId)
  if (attempt.status !== 'submitted') {
    const err = new Error('Attempt not submitted')
    err.status = 400
    err.code = 'VALIDATION'
    throw err
  }
  if (attempt.analysis) return attempt.analysis
  const paper = store.getPaper(attempt.paperId)
  const result = attempt.result || scoreAttempt(paper, attempt)
  const analysis = buildAnalysis(paper, attempt, result)
  store.upsertAttempt({ ...attempt, result, analysis, percent: result.percent })
  return analysis
}

function listInProgressForStudent(user) {
  requireStudent(user)
  const idSet = new Set(studentUserIds(user))
  const now = Date.now()
  return store
    .listAttempts({})
    .filter((a) => idSet.has(a.userId) && a.status === 'in_progress' && a.serverEndsAt > now)
    .map((a) => {
      const paper =
        listPublicPapers({ user }).find((p) => p.id === a.paperId) || store.getPaper(a.paperId)
      return {
        attempt: a,
        paper,
        remainingMs: Math.max(0, a.serverEndsAt - now),
      }
    })
    .filter((row) => row.paper)
}

function advanceSection(user, attemptId) {
  requireStudent(user)
  const attempt = getAttemptForStudent(user, attemptId)
  if (attempt.status !== 'in_progress') {
    const err = new Error('Attempt not editable')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Attempt not editable']
    throw err
  }
  const paper = store.getPaper(attempt.paperId)
  if (!paper?.sections?.length) return attempt
  const idx = attempt.currentSectionIndex ?? 0
  const cur = paper.sections[idx]
  const locked = [...(attempt.lockedSectionIds || [])]
  if (cur?.lockAfter && !locked.includes(cur.id)) locked.push(cur.id)
  const nextIdx = idx + 1
  const now = Date.now()
  if (nextIdx >= paper.sections.length) {
    return store.upsertAttempt({
      ...attempt,
      lockedSectionIds: locked,
      sectionEndsAt: undefined,
    })
  }
  const nextSec = paper.sections[nextIdx]
  const qOrder = attempt.questionOrder || (paper.questions || []).map((q) => q.id)
  const firstInSec = (nextSec.questionIds || []).find((id) => qOrder.includes(id))
  const currentIndex = Math.max(0, qOrder.indexOf(firstInSec || qOrder[0]))
  return store.upsertAttempt({
    ...attempt,
    currentSectionIndex: nextIdx,
    lockedSectionIds: locked,
    sectionEndsAt: nextSec.durationSec ? now + nextSec.durationSec * 1000 : undefined,
    currentIndex,
    visited:
      firstInSec && !attempt.visited.includes(firstInSec)
        ? [...attempt.visited, firstInSec]
        : attempt.visited,
  })
}

module.exports = {
  startAttempt,
  getAttemptForStudent,
  saveAttempt,
  recordTabSwitch,
  getAttemptIntegrity,
  submitAttempt,
  getResult,
  getAnalysis,
  listInProgressForStudent,
  advanceSection,
  scoreAttempt,
  buildAnalysis,
}
