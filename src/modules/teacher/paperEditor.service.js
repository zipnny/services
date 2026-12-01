const store = require('../../store/memoryStore')
const { resolveSelfTeacher } = require('./teacherAuth')

const LOCK_TTL_MS = 5 * 60 * 1000

/** @type {Map<string, { paperId: string, holderId: string, holderName: string, lockedAt: number }>} */
const paperEditLocks = new Map()

const QUESTION_BANK = [
  {
    id: 'bank-1',
    type: 'mcq',
    stemEn: 'Speed of light in vacuum is approximately:',
    stemHi: 'निर्वात में प्रकाश की चाल लगभग है:',
    options: [
      { id: 'bank-1-o0', en: '3×10^8 m/s', hi: '3×10^8 मी/से' },
      { id: 'bank-1-o1', en: '3×10^6 m/s', hi: '3×10^6 मी/से' },
      { id: 'bank-1-o2', en: '3×10^5 m/s', hi: '3×10^5 मी/से' },
      { id: 'bank-1-o3', en: '3×10^4 m/s', hi: '3×10^4 मी/से' },
    ],
    correctOptionId: 'bank-1-o0',
    marks: 1,
    topicEn: 'Light basics',
    topicHi: 'प्रकाश आधार',
  },
  {
    id: 'bank-2',
    type: 'true_false',
    stemEn: 'Convex mirrors always form virtual images.',
    stemHi: 'उत्तल दर्पण हमेशा आभासी प्रतिबिंब बनाते हैं।',
    options: [
      { id: 'bank-2-true', en: 'True', hi: 'सत्य' },
      { id: 'bank-2-false', en: 'False', hi: 'असत्य' },
    ],
    correctOptionId: 'bank-2-true',
    marks: 1,
    topicEn: 'Mirrors',
    topicHi: 'दर्पण',
  },
  {
    id: 'bank-3',
    type: 'fill_blank',
    stemEn: 'Power of a lens is reciprocal of its ______.',
    stemHi: 'लेंस की शक्ति उसकी ______ का व्युत्क्रम है।',
    options: [],
    correctOptionId: '',
    correctFillEn: 'focal length',
    correctFillHi: 'फोकस दूरी',
    marks: 1,
    topicEn: 'Lenses',
    topicHi: 'लेंस',
  },
  {
    id: 'bank-4',
    type: 'mcq',
    stemEn: 'Which is a prime number?',
    stemHi: 'कौन सी अभाज्य संख्या है?',
    options: [
      { id: 'bank-4-o0', en: '9', hi: '9' },
      { id: 'bank-4-o1', en: '15', hi: '15' },
      { id: 'bank-4-o2', en: '17', hi: '17' },
      { id: 'bank-4-o3', en: '21', hi: '21' },
    ],
    correctOptionId: 'bank-4-o2',
    marks: 1,
    topicEn: 'Number system',
    topicHi: 'संख्या प्रणाली',
  },
  {
    id: 'bank-5',
    type: 'mcq',
    stemEn: 'The antonym of “scarce” is:',
    stemHi: '“दुर्लभ” का विलोम है:',
    options: [
      { id: 'bank-5-o0', en: 'Rare', hi: 'दुर्लभ' },
      { id: 'bank-5-o1', en: 'Abundant', hi: 'प्रचुर' },
      { id: 'bank-5-o2', en: 'Sparse', hi: 'विरल' },
      { id: 'bank-5-o3', en: 'Little', hi: 'थोड़ा' },
    ],
    correctOptionId: 'bank-5-o1',
    marks: 1,
    topicEn: 'Vocabulary',
    topicHi: 'शब्दावली',
  },
]

function clone(value) {
  return JSON.parse(JSON.stringify(value))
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

function getFreshLock(paperId) {
  const lock = paperEditLocks.get(paperId)
  if (!lock) return null
  if (Date.now() - lock.lockedAt > LOCK_TTL_MS) {
    paperEditLocks.delete(paperId)
    return null
  }
  return clone(lock)
}

function peekPaperEditLock(user, paperId) {
  const teacher = resolveSelfTeacher(user)
  const paper = store.getPaper(paperId)
  assertOwnsPaper(teacher, paper)
  return { lock: getFreshLock(paperId) }
}

function acquirePaperEditLock(user, paperId, { force = false } = {}) {
  const teacher = resolveSelfTeacher(user)
  const paper = store.getPaper(paperId)
  assertOwnsPaper(teacher, paper)

  const existing = getFreshLock(paperId)
  if (existing && existing.holderId !== user.id && !force) {
    return { lock: existing, conflict: existing }
  }

  const lock = {
    paperId,
    holderId: user.id,
    holderName: user.name || teacher.name || 'Teacher',
    lockedAt: Date.now(),
  }
  paperEditLocks.set(paperId, lock)
  return { lock: clone(lock), conflict: null }
}

function releasePaperEditLock(user, paperId) {
  const teacher = resolveSelfTeacher(user)
  const paper = store.getPaper(paperId)
  assertOwnsPaper(teacher, paper)
  const existing = paperEditLocks.get(paperId)
  if (existing && existing.holderId === user.id) {
    paperEditLocks.delete(paperId)
  }
  return { ok: true }
}

function listQuestionBank(_user, topic) {
  // Auth already enforced by teacher router; bank is shared catalog.
  const t = String(topic || '')
    .trim()
    .toLowerCase()
  const rows = !t
    ? QUESTION_BANK
    : QUESTION_BANK.filter((q) => (q.topicEn || '').toLowerCase().includes(t))
  return { questions: clone(rows) }
}

function pickFromQuestionBank(_user, { count = 2, topic } = {}) {
  const { questions: pool } = listQuestionBank(_user, topic)
  const n = Math.max(1, Math.min(Number(count) || 1, pool.length || 1, 10))
  const stamp = Date.now()
  const picked = pool.slice(0, Math.min(n, pool.length)).map((q, i) => {
    const id = `picked-${stamp}-${i}`
    const options = (q.options || []).map((o, oi) => ({ ...o, id: `${id}-o${oi}` }))
    const correctIdx = Math.max(
      0,
      (q.options || []).findIndex((o) => o.id === q.correctOptionId)
    )
    return {
      ...q,
      id,
      options,
      correctOptionId: options[correctIdx]?.id || options[0]?.id || '',
      correctOptionIds: undefined,
    }
  })
  return { questions: picked }
}

module.exports = {
  peekPaperEditLock,
  acquirePaperEditLock,
  releasePaperEditLock,
  listQuestionBank,
  pickFromQuestionBank,
}
