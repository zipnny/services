/**
 * Student social surfaces: wishlist, waitlist, moderation, certificates, leaderboard, discussion.
 */
const store = require('../../store/memoryStore')
const { listPublicPapers, getPublicPaper } = require('./catalog.service')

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

function computePaperSeats(paperId) {
  const paper = store.getPaper(paperId)
  const cap = paper?.seatCap != null && Number(paper.seatCap) > 0 ? Number(paper.seatCap) : null
  const holders = new Set()
  for (const e of store.listEntitlements({ paperIds: [paperId] })) {
    if (e.status === 'unlocked') holders.add(e.userId)
  }
  for (const a of store.listAttempts({})) {
    if (a.paperId === paperId) holders.add(a.userId)
  }
  const used = holders.size
  if (cap == null) {
    return { paperId, cap: null, used, remaining: null, full: false }
  }
  return {
    paperId,
    cap,
    used,
    remaining: Math.max(0, cap - used),
    full: used >= cap,
  }
}

function userHoldsSeat(user, paperId) {
  const ids = new Set(studentUserIds(user))
  const ents = store.listEntitlements({ paperIds: [paperId], userIds: [...ids] })
  if (ents.some((e) => e.status === 'unlocked')) return true
  return store.listAttempts({}).some((a) => ids.has(a.userId) && a.paperId === paperId)
}

function listWishlistIds(user) {
  requireStudent(user)
  return store.listWishlistIds(user.id)
}

function listWishlistPapers(user) {
  requireStudent(user)
  const ids = store.listWishlistIds(user.id)
  const live = listPublicPapers({ user })
  const byId = new Map(live.map((p) => [p.id, p]))
  return ids.map((id) => byId.get(id)).filter(Boolean)
}

function isWishlisted(user, paperId) {
  requireStudent(user)
  return store.listWishlistIds(user.id).includes(paperId)
}

function toggleWishlist(user, paperId) {
  requireStudent(user)
  try {
    getPublicPaper(paperId, user)
  } catch {
    const err = new Error('Paper not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    err.errors = ['Paper not found']
    throw err
  }
  const { saved } = store.toggleWishlistId(user.id, paperId)
  return { saved }
}

function getWaitlistStatus(user, paperId) {
  requireStudent(user)
  const seats = computePaperSeats(paperId)
  const entry = store.findWaitlistEntry(user.id, paperId)
  return { seats, waitlisted: Boolean(entry), entry }
}

function joinWaitlist(user, paperId) {
  requireStudent(user)
  let paper
  try {
    paper = getPublicPaper(paperId, user)
  } catch {
    const err = new Error('Paper not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    err.errors = ['Paper not found']
    throw err
  }
  const seats = computePaperSeats(paperId)
  if (!seats.full) {
    const err = new Error('Seats available — enroll instead of waitlisting')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Seats available — enroll instead of waitlisting']
    err.seats = seats
    throw err
  }
  if (userHoldsSeat(user, paperId)) {
    const err = new Error('You already have a seat')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['You already have a seat']
    err.seats = seats
    throw err
  }
  const entry = store.joinWaitlist({
    paperId: paper.id,
    userId: user.id,
    userName: user.name || 'Student',
  })
  return { entry, seats: computePaperSeats(paperId) }
}

function leaveWaitlist(user, paperId) {
  requireStudent(user)
  store.leaveWaitlist(user.id, paperId)
  return { ok: true, seats: computePaperSeats(paperId) }
}

function fileModerationFlag(user, input = {}) {
  requireStudent(user)
  const paperId = String(input.paperId || '').trim()
  let paper
  try {
    paper = getPublicPaper(paperId, user)
  } catch {
    const err = new Error('Paper not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    err.errors = ['Paper not found']
    throw err
  }
  const note = String(input.note || '').trim()
  if (!note) {
    const err = new Error('Please describe the issue')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Please describe the issue']
    throw err
  }
  const reason = String(input.reason || '')
  if (!['abuse', 'copyright', 'incorrect', 'other'].includes(reason)) {
    const err = new Error('Invalid reason')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Invalid reason']
    throw err
  }
  const openDup = store
    .listModerationFlags({ status: 'open' })
    .find((f) => f.paperId === paperId && f.reporterId === user.id)
  if (openDup) {
    return { flag: openDup, errors: ['You already have an open report on this paper'] }
  }
  const flag = store.upsertModerationFlag({
    id: `mod-${Date.now()}`,
    paperId: paper.id,
    paperTitleEn: paper.titleEn,
    paperTitleHi: paper.titleHi,
    reporterId: user.id,
    reporterName: user.name || 'Student',
    reason,
    note,
    status: 'open',
    createdAt: Date.now(),
  })
  store.appendAudit({
    action: 'moderation',
    summaryEn: `Report filed on “${paper.titleEn}”`,
    summaryHi: `“${paper.titleHi || paper.titleEn}” पर रिपोर्ट`,
    target: flag.id,
    actor: user,
  })
  return { flag, errors: [] }
}

function annotateCertificate(paper, certificate) {
  if (!certificate) return null
  const legacy = !paper?.isCertificateTest
  return {
    ...certificate,
    legacy: Boolean(legacy),
    status: certificate.status || (certificate.revoked ? 'revoked' : 'issued'),
  }
}

function buildCertificate(paper, attempt, result, opts = {}) {
  const existing = opts.existing || attempt.certificate || null
  const org = paper.orgId ? store.getOrg(paper.orgId) : null
  const orgOk = org && org.whitelisted !== false ? org : null
  const now = Date.now()
  const scoreChanged =
    existing != null && (existing.score !== result.score || existing.percent !== result.percent)
  const status = opts.status || 'issued'
  return {
    id: existing?.id || `cert-${attempt.id}`,
    attemptId: attempt.id,
    userId: attempt.userId,
    studentName: attempt.studentName || existing?.studentName || 'Student',
    paperId: paper.id,
    paperTitleEn: paper.titleEn,
    paperTitleHi: paper.titleHi || paper.titleEn,
    certificateTitleEn: paper.certificateTitleEn || existing?.certificateTitleEn,
    certificateTitleHi: paper.certificateTitleHi || existing?.certificateTitleHi,
    teacherName: paper.teacherName || 'Teacher',
    orgId: orgOk?.id || existing?.orgId,
    orgName: orgOk?.name || existing?.orgName,
    orgLogoText: orgOk?.logoText || existing?.orgLogoText,
    score: result.score,
    maxScore: result.maxScore,
    percent: result.percent,
    issuedAt: existing?.issuedAt || now,
    revisedAt: scoreChanged || opts.forceRevised ? now : existing?.revisedAt,
    status,
    legacy: !paper.isCertificateTest,
  }
}

function minPercentForPaper(paper) {
  const n = Number(paper?.certificateMinPercent)
  return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0
}

function findBestIssuedCertForPaper(userIds, paperId) {
  const idSet = userIds instanceof Set ? userIds : new Set(userIds)
  let best = null
  let bestAttempt = null
  for (const a of store.listAttempts({})) {
    if (a.paperId !== paperId || a.status !== 'submitted') continue
    if (!idSet.has(a.userId)) continue
    const c = a.certificate
    if (!c || (c.status && c.status !== 'issued')) continue
    if (
      !best ||
      c.score > best.score ||
      (c.score === best.score && c.percent > best.percent)
    ) {
      best = c
      bestAttempt = a
    }
  }
  return { certificate: best, attempt: bestAttempt }
}

function clearCertificateOnAttempt(attempt) {
  if (!attempt?.certificate) return attempt
  const next = { ...attempt, certificate: undefined }
  store.upsertAttempt(next)
  return next
}

function issueCertificateOnSubmit(paper, attempt, result) {
  const flags = store.getFeatureFlags()
  if (flags.certificates === false) return null
  if (!paper?.isCertificateTest) return null
  const minPct = minPercentForPaper(paper)
  if (Number(result.percent) < minPct) return null

  const onlyOnce = paper.certificateOnlyOnce !== false
  const userIds = new Set([
    attempt.userId,
    ...(attempt.studentName ? [] : []),
  ])
  // Expand via phone memberships if possible
  const mem = store.listInstitutionMemberships({ role: 'student', activeOnly: false }).find(
    (m) => m.id === attempt.userId || `student-${store.normalizePhone(m.phone)?.slice(-4)}` === attempt.userId
  )
  if (mem) {
    const digits = store.normalizePhone(mem.phone)
    userIds.add(mem.id)
    if (digits) {
      userIds.add(digits)
      userIds.add(`student-${digits}`)
      userIds.add(`student-${digits.slice(-4)}`)
    }
  }

  if (onlyOnce) {
    const prev = findBestIssuedCertForPaper(userIds, paper.id)
    if (prev.certificate && prev.attempt && prev.attempt.id !== attempt.id) {
      const better =
        result.score > prev.certificate.score ||
        (result.score === prev.certificate.score && result.percent > prev.certificate.percent)
      if (!better) {
        return annotateCertificate(paper, prev.certificate)
      }
      clearCertificateOnAttempt(prev.attempt)
      const certificate = buildCertificate(paper, attempt, result, {
        existing: { ...prev.certificate, attemptId: attempt.id },
        forceRevised: true,
        status: 'issued',
      })
      store.upsertAttempt({ ...attempt, certificate })
      return annotateCertificate(paper, certificate)
    }
  }

  const certificate = buildCertificate(paper, attempt, result, { status: 'issued' })
  store.upsertAttempt({ ...attempt, certificate })
  return annotateCertificate(paper, certificate)
}

/** After rescoring an attempt on a certificate paper — revise, revoke, or leave unset. */
function syncCertificateAfterRescore(paper, attempt, result) {
  if (!paper?.isCertificateTest) {
    if (attempt.certificate) {
      const revoked = buildCertificate(paper, attempt, result, {
        existing: attempt.certificate,
        status: 'revoked',
        forceRevised: true,
      })
      // Keep legacy certs on non-cert papers untouched
      return attempt.certificate
    }
    return null
  }
  const flags = store.getFeatureFlags()
  if (flags.certificates === false) return attempt.certificate || null
  const minPct = minPercentForPaper(paper)
  if (Number(result.percent) < minPct) {
    if (!attempt.certificate) return null
    const revoked = buildCertificate(paper, attempt, result, {
      existing: attempt.certificate,
      status: 'revoked',
      forceRevised: true,
    })
    store.upsertAttempt({ ...attempt, certificate: revoked, result, percent: result.percent })
    return annotateCertificate(paper, revoked)
  }
  return issueCertificateOnSubmit(paper, { ...attempt, result, percent: result.percent }, result)
}

function getCertificate(user, attemptId) {
  requireStudent(user)
  const attempt = store.getAttempt(attemptId)
  if (!attempt) {
    const err = new Error('Certificate not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  const ids = new Set(studentUserIds(user))
  if (!ids.has(attempt.userId)) {
    const err = new Error('Not your certificate')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
  const paper = store.getPaper(attempt.paperId)
  if (attempt.certificate) {
    return annotateCertificate(paper, attempt.certificate)
  }
  if (attempt.status !== 'submitted' || !attempt.result || !paper?.isCertificateTest) {
    const err = new Error('Certificate not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  const issued = issueCertificateOnSubmit(paper, attempt, attempt.result)
  if (!issued) {
    const err = new Error('Certificate not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  return issued
}

function listMyCertificates(user) {
  requireStudent(user)
  const ids = new Set(studentUserIds(user))
  const byPaper = new Map()
  for (const a of store.listAttempts({})) {
    if (!ids.has(a.userId) || a.status !== 'submitted') continue
    const c = a.certificate
    if (!c || (c.status && c.status === 'revoked')) continue
    const paper = store.getPaper(a.paperId)
    const row = annotateCertificate(paper, c)
    if (!row) continue
    const key = `${row.paperId}:${row.attemptId}`
    byPaper.set(key, row)
  }
  return [...byPaper.values()].sort((a, b) => (b.issuedAt || 0) - (a.issuedAt || 0))
}

function assignRanks(rows) {
  const sorted = rows.slice().sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    return b.percent - a.percent
  })
  return sorted.map((row, i) => ({ ...row, rank: i + 1 }))
}

function resolveOrgId(user) {
  if (user?.orgId && user.orgId !== 'platform') return user.orgId
  const membership = store
    .listInstitutionMemberships({ role: 'student', activeOnly: false })
    .find((m) => store.normalizePhone(m.phone) === store.normalizePhone(user?.phone))
  if (membership?.institutionId && membership.institutionId !== 'platform') {
    return membership.institutionId
  }
  return null
}

/** User ids belonging to active/inactive students at an institution (tenant-relative). */
function tenantStudentIds(orgId) {
  if (!orgId) return new Set()
  const ids = new Set()
  for (const m of store.listInstitutionMemberships({
    institutionId: orgId,
    role: 'student',
    activeOnly: false,
  })) {
    const digits = store.normalizePhone(m.phone)
    ids.add(m.id)
    if (digits) {
      ids.add(digits)
      ids.add(`student-${digits}`)
      ids.add(`student-${digits.slice(-4)}`)
    }
  }
  return ids
}

function attemptResult(attempt) {
  if (attempt?.result && typeof attempt.result.percent === 'number') return attempt.result
  if (attempt && typeof attempt.percent === 'number') {
    return {
      score: attempt.percent,
      maxScore: 100,
      percent: attempt.percent,
    }
  }
  return null
}

function leaderboardsOn() {
  const platform = store.getPlatformConfig()
  const flags = store.getFeatureFlags()
  return platform.leaderboardsEnabled !== false && flags.leaderboards !== false
}

function buildPaperBestRows(paperId, orgId) {
  const paper = store.getPaper(paperId)
  if (!paper) return []
  const allowed = orgId ? tenantStudentIds(orgId) : paper.orgId ? tenantStudentIds(paper.orgId) : null
  const byUser = new Map()
  for (const attempt of store.listAttempts({})) {
    if (attempt.paperId !== paperId || attempt.status !== 'submitted') continue
    if (allowed && !allowed.has(attempt.userId)) continue
    const result = attemptResult(attempt)
    if (!result) continue
    const row = {
      rank: 0,
      userId: attempt.userId,
      studentName: attempt.studentName || attempt.certificate?.studentName || `Student ${String(attempt.userId).slice(-4)}`,
      attemptId: attempt.id,
      score: result.score,
      maxScore: result.maxScore,
      percent: result.percent,
      paperId: paper.id,
      paperTitleEn: paper.titleEn,
      paperTitleHi: paper.titleHi || paper.titleEn,
      submittedAt: attempt.submittedAt || attempt.startedAt || 0,
    }
    const prev = byUser.get(attempt.userId)
    if (!prev || row.score > prev.score || (row.score === prev.score && row.percent > prev.percent)) {
      byUser.set(attempt.userId, row)
    }
  }
  return assignRanks([...byUser.values()])
}

function placeScore(peerRows, score, percent) {
  let better = 0
  for (const row of peerRows) {
    if (row.score > score || (row.score === score && row.percent > percent)) better += 1
  }
  const total = Math.max(peerRows.length, better + 1)
  return { rank: better + 1, total }
}

function buildMyHistory(user, { orgId, paperId } = {}) {
  const mineIds = new Set(studentUserIds(user))
  const peerCache = new Map()
  const history = []
  const bestByPaper = new Map()

  for (const attempt of store.listAttempts({})) {
    if (attempt.status !== 'submitted' || !mineIds.has(attempt.userId)) continue
    if (paperId && attempt.paperId !== paperId) continue
    const paper = store.getPaper(attempt.paperId)
    if (!paper) continue
    if (orgId && paper.orgId && paper.orgId !== orgId) continue
    const result = attemptResult(attempt)
    if (!result) continue

    const cacheKey = paper.id
    if (!peerCache.has(cacheKey)) {
      peerCache.set(cacheKey, buildPaperBestRows(paper.id, orgId || paper.orgId || null))
    }
    const peers = peerCache.get(cacheKey)
    const placed = placeScore(peers, result.score, result.percent)
    const entry = {
      attemptId: attempt.id,
      paperId: paper.id,
      paperTitleEn: paper.titleEn,
      paperTitleHi: paper.titleHi || paper.titleEn,
      score: result.score,
      maxScore: result.maxScore,
      percent: result.percent,
      rank: placed.rank,
      total: placed.total,
      submittedAt: attempt.submittedAt || attempt.startedAt || 0,
      isPersonalBest: false,
    }
    history.push(entry)

    const prevBest = bestByPaper.get(paper.id)
    if (
      !prevBest ||
      entry.score > prevBest.score ||
      (entry.score === prevBest.score && entry.percent > prevBest.percent)
    ) {
      bestByPaper.set(paper.id, entry)
    }
  }

  for (const entry of history) {
    const best = bestByPaper.get(entry.paperId)
    entry.isPersonalBest = Boolean(best && best.attemptId === entry.attemptId)
  }

  return history.sort((a, b) => (b.submittedAt || 0) - (a.submittedAt || 0))
}

function getPaperLeaderboard(paperId, user) {
  const paper = store.getPaper(paperId)
  if (!paper) {
    const err = new Error('Paper not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    throw err
  }
  if (!leaderboardsOn()) {
    return {
      enabled: false,
      rows: [],
      myHistory: [],
      myRank: null,
      total: 0,
      paperTitleEn: paper.titleEn,
      paperTitleHi: paper.titleHi || paper.titleEn,
      orgId: paper.orgId || null,
    }
  }
  const rows = buildPaperBestRows(paperId, paper.orgId || null)
  const mineIds = user?.role === 'student' ? new Set(studentUserIds(user)) : null
  const mine = mineIds ? rows.find((r) => mineIds.has(r.userId)) : null
  const myHistory =
    user?.role === 'student' ? buildMyHistory(user, { orgId: paper.orgId || resolveOrgId(user), paperId }) : []
  return {
    enabled: true,
    rows,
    myHistory,
    myRank: mine?.rank ?? null,
    total: rows.length,
    paperTitleEn: paper.titleEn,
    paperTitleHi: paper.titleHi || paper.titleEn,
    orgId: paper.orgId || null,
  }
}

/** Institution-wide student leaderboard (best score across tenant papers only). */
function getTenantLeaderboard(user) {
  requireStudent(user)
  const orgId = resolveOrgId(user)
  if (!orgId) {
    const err = new Error('No institution membership')
    err.status = 403
    err.code = 'FORBIDDEN'
    throw err
  }
  const org = store.getOrg(orgId)
  if (!leaderboardsOn()) {
    return {
      enabled: false,
      rows: [],
      myHistory: [],
      orgId,
      orgName: org?.name || orgId,
      myRank: null,
      myPercent: null,
      total: 0,
    }
  }
  const allowed = tenantStudentIds(orgId)
  const byUser = new Map()
  for (const attempt of store.listAttempts({})) {
    if (attempt.status !== 'submitted') continue
    if (!allowed.has(attempt.userId)) continue
    const paper = store.getPaper(attempt.paperId)
    if (!paper || (paper.orgId && paper.orgId !== orgId)) continue
    const result = attemptResult(attempt)
    if (!result) continue
    const row = {
      rank: 0,
      userId: attempt.userId,
      studentName: attempt.studentName || attempt.certificate?.studentName || `Student ${String(attempt.userId).slice(-4)}`,
      attemptId: attempt.id,
      score: result.score,
      maxScore: result.maxScore,
      percent: result.percent,
      paperId: paper.id,
      paperTitleEn: paper.titleEn,
      paperTitleHi: paper.titleHi || paper.titleEn,
      submittedAt: attempt.submittedAt || attempt.startedAt || 0,
    }
    const prev = byUser.get(attempt.userId)
    if (!prev || row.score > prev.score || (row.score === prev.score && row.percent > prev.percent)) {
      byUser.set(attempt.userId, row)
    }
  }
  const rows = assignRanks([...byUser.values()])
  const mineIds = new Set(studentUserIds(user))
  const mine = rows.find((r) => mineIds.has(r.userId))
  const myHistory = buildMyHistory(user, { orgId })
  return {
    enabled: true,
    rows,
    myHistory,
    orgId,
    orgName: org?.name || orgId,
    myRank: mine?.rank ?? null,
    myPercent: mine?.percent ?? null,
    myScore: mine ? `${mine.score}/${mine.maxScore}` : null,
    total: rows.length,
  }
}

function getMyRank(user, paperId) {
  requireStudent(user)
  const board = getPaperLeaderboard(paperId, user)
  if (!board.enabled) return { enabled: false, rank: null, total: 0 }
  return { enabled: true, rank: board.myRank ?? null, total: board.total }
}

function listDiscussion(paperId) {
  return store.listDiscussion(paperId)
}

function postDiscussion(user, input = {}) {
  requireStudent(user)
  const flags = store.getFeatureFlags()
  if (flags.discussion === false) {
    const err = new Error('Discussion disabled')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Discussion disabled']
    throw err
  }
  const paperId = String(input.paperId || '').trim()
  const body = String(input.body || '').trim()
  if (!body) {
    const err = new Error('Message required')
    err.status = 400
    err.code = 'VALIDATION'
    err.errors = ['Message required']
    throw err
  }
  try {
    getPublicPaper(paperId, user)
  } catch {
    const err = new Error('Paper not found')
    err.status = 404
    err.code = 'NOT_FOUND'
    err.errors = ['Paper not found']
    throw err
  }
  if (input.attemptId) {
    const attempt = store.getAttempt(input.attemptId)
    const ids = new Set(studentUserIds(user))
    if (!attempt || !ids.has(attempt.userId) || attempt.paperId !== paperId) {
      const err = new Error('Invalid attempt')
      err.status = 400
      err.code = 'VALIDATION'
      err.errors = ['Invalid attempt']
      throw err
    }
  }
  const post = store.addDiscussion(paperId, {
    userId: user.id,
    userName: user.name || 'Student',
    body,
    attemptId: input.attemptId,
  })
  return { post }
}

module.exports = {
  computePaperSeats,
  listWishlistIds,
  listWishlistPapers,
  isWishlisted,
  toggleWishlist,
  getWaitlistStatus,
  joinWaitlist,
  leaveWaitlist,
  fileModerationFlag,
  issueCertificateOnSubmit,
  syncCertificateAfterRescore,
  getCertificate,
  listMyCertificates,
  getPaperLeaderboard,
  getTenantLeaderboard,
  getMyRank,
  listDiscussion,
  postDiscussion,
}
