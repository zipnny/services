/**
 * Student flashcards: wrong / skipped review items across attempts.
 */
const store = require('../../store/memoryStore')
const attemptsSvc = require('./attempts.service')

const REVIEW_STATUSES = new Set(['need_revision', 'understood', 'mastered'])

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

function assertFlashcardsEnabled() {
  const flags = store.getFeatureFlags()
  if (flags.flashcards === false) {
    const err = new Error('Flashcards are disabled')
    err.status = 403
    err.code = 'FEATURE_DISABLED'
    throw err
  }
}

function cardId(attemptId, questionId) {
  return `fc-${attemptId}-${questionId}`
}

function resolveReviewStatus(row) {
  if (!row?.reviewStatus) return 'pending'
  return REVIEW_STATUSES.has(row.reviewStatus) ? row.reviewStatus : 'pending'
}

function collectCards(user) {
  const ids = studentUserIds(user)
  const idSet = new Set(ids)
  const reviewById = new Map(
    store.listFlashcardReviews({ userIds: ids }).map((r) => [r.id, r])
  )

  const submitted = store
    .listAttempts({})
    .filter((a) => idSet.has(a.userId) && a.status === 'submitted')
    .sort((a, b) => (b.submittedAt || 0) - (a.submittedAt || 0))

  const cards = []
  const seenInAttempt = new Set()

  for (const attempt of submitted) {
    const paper = store.getPaper(attempt.paperId)
    if (!paper) continue
    const result = attemptsSvc.scoreAttempt(paper, attempt)
    const analysis = attemptsSvc.buildAnalysis(paper, attempt, result)
    const order = attempt.questionOrder || (paper.questions || []).map((q) => q.id)

    for (const item of analysis.review || []) {
      if (item.status !== 'wrong' && item.status !== 'unattempted') continue
      const key = `${attempt.id}:${item.questionId}`
      if (seenInAttempt.has(key)) continue
      seenInAttempt.add(key)

      const id = cardId(attempt.id, item.questionId)
      const reviewRow = reviewById.get(id)
      const qIndex =
        item.questionIndex ||
        order.indexOf(item.questionId) + 1 ||
        (paper.questions || []).findIndex((q) => q.id === item.questionId) + 1

      cards.push({
        id,
        attemptId: attempt.id,
        paperId: paper.id,
        paperTitleEn: paper.titleEn,
        paperTitleHi: paper.titleHi || paper.titleEn,
        category: paper.category || 'general',
        questionId: item.questionId,
        questionIndex: qIndex > 0 ? qIndex : 1,
        stemEn: item.stemEn,
        stemHi: item.stemHi || item.stemEn,
        topicEn: item.topicEn || 'General',
        topicHi: item.topicHi || 'सामान्य',
        qStatus: item.status === 'unattempted' ? 'unattempted' : 'wrong',
        chosenEn: item.chosenEn || null,
        chosenHi: item.chosenHi || null,
        correctEn: item.correctEn || '',
        correctHi: item.correctHi || item.correctEn || '',
        explanationEn: item.explanationEn || '',
        explanationHi: item.explanationHi || '',
        reviewStatus: resolveReviewStatus(reviewRow),
        submittedAt: attempt.submittedAt || attempt.startedAt || 0,
        updatedAt: reviewRow?.updatedAt || null,
      })
    }
  }

  return cards
}

function applyFilters(cards, query = {}) {
  let rows = cards.slice()
  const paperId = query.paperId && query.paperId !== 'all' ? String(query.paperId) : null
  const attemptId = query.attemptId ? String(query.attemptId) : null
  const qStatus = query.qStatus && query.qStatus !== 'all' ? String(query.qStatus) : null
  const reviewStatus =
    query.reviewStatus && query.reviewStatus !== 'all' ? String(query.reviewStatus) : null
  const topic = query.topic ? String(query.topic).trim().toLowerCase() : null
  const category = query.category && query.category !== 'all' ? String(query.category) : null
  const from = query.from != null && query.from !== '' ? Number(query.from) : null
  const to = query.to != null && query.to !== '' ? Number(query.to) : null

  if (attemptId) rows = rows.filter((c) => c.attemptId === attemptId)
  if (paperId) rows = rows.filter((c) => c.paperId === paperId)
  if (qStatus === 'wrong' || qStatus === 'unattempted') {
    rows = rows.filter((c) => c.qStatus === qStatus)
  }
  if (reviewStatus === 'pending') {
    rows = rows.filter((c) => c.reviewStatus === 'pending')
  } else if (REVIEW_STATUSES.has(reviewStatus)) {
    rows = rows.filter((c) => c.reviewStatus === reviewStatus)
  }
  if (topic) {
    rows = rows.filter(
      (c) =>
        c.topicEn.toLowerCase() === topic ||
        c.topicHi.toLowerCase() === topic ||
        c.topicEn.toLowerCase().includes(topic)
    )
  }
  if (category) rows = rows.filter((c) => c.category === category)
  if (Number.isFinite(from)) rows = rows.filter((c) => (c.submittedAt || 0) >= from)
  if (Number.isFinite(to)) rows = rows.filter((c) => (c.submittedAt || 0) <= to)
  return rows
}

function buildFacets(cards) {
  const paperMap = new Map()
  const topics = new Set()
  const categories = new Set()
  for (const c of cards) {
    if (!paperMap.has(c.paperId)) {
      paperMap.set(c.paperId, {
        id: c.paperId,
        titleEn: c.paperTitleEn,
        titleHi: c.paperTitleHi,
      })
    }
    if (c.topicEn) topics.add(c.topicEn)
    if (c.category) categories.add(c.category)
  }
  return {
    papers: [...paperMap.values()].sort((a, b) => a.titleEn.localeCompare(b.titleEn)),
    topics: [...topics].sort((a, b) => a.localeCompare(b)),
    categories: [...categories].sort((a, b) => a.localeCompare(b)),
  }
}

function buildStats(cards) {
  let wrong = 0
  let skipped = 0
  let reviewed = 0
  let pending = 0
  for (const c of cards) {
    if (c.qStatus === 'wrong') wrong += 1
    else skipped += 1
    if (c.reviewStatus === 'pending') pending += 1
    else reviewed += 1
  }
  return {
    total: cards.length,
    wrong,
    skipped,
    reviewed,
    pending,
  }
}

function listFlashcards(user, query = {}) {
  requireStudent(user)
  assertFlashcardsEnabled()
  const all = collectCards(user)
  const filtered = applyFilters(all, query)
  const page = Math.max(1, Number(query.page) || 1)
  const limit = Math.min(48, Math.max(1, Number(query.limit) || 12))
  const start = (page - 1) * limit
  const cards = filtered.slice(start, start + limit)

  return {
    stats: buildStats(all),
    filteredStats: buildStats(filtered),
    facets: buildFacets(all),
    cards,
    page,
    limit,
    total: filtered.length,
    enabled: true,
  }
}

function getFlashcardStats(user) {
  requireStudent(user)
  const flags = store.getFeatureFlags()
  if (flags.flashcards === false) {
    return { total: 0, pending: 0, wrong: 0, skipped: 0, reviewed: 0, enabled: false }
  }
  const stats = buildStats(collectCards(user))
  return { ...stats, enabled: true }
}

function setFlashcardReview(user, id, reviewStatus) {
  requireStudent(user)
  assertFlashcardsEnabled()
  if (!REVIEW_STATUSES.has(reviewStatus)) {
    const err = new Error('Invalid review status')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['reviewStatus must be need_revision, understood, or mastered']
    throw err
  }

  const all = collectCards(user)
  const card = all.find((c) => c.id === id)
  if (!card) {
    const err = new Error('Flashcard not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }

  const userId = studentUserIds(user)[0] || user.id
  const row = store.upsertFlashcardReview({
    id,
    userId,
    attemptId: card.attemptId,
    questionId: card.questionId,
    paperId: card.paperId,
    reviewStatus,
    updatedAt: Date.now(),
  })

  return {
    card: { ...card, reviewStatus: row.reviewStatus, updatedAt: row.updatedAt },
    stats: buildStats(collectCards(user)),
  }
}

module.exports = {
  listFlashcards,
  getFlashcardStats,
  setFlashcardReview,
  collectCards,
  cardId,
}
