/**
 * Students only see content from teachers who onboarded them
 * (membership.createdByPhone → teacher). Multiple onboarders = union.
 */
const store = require('../../store/memoryStore')

const CBT_TUTORIAL_PAPER_ID = 'p-dav-cbt-sample'

/**
 * @returns {Set<string>|null}
 *   - null: no student scoping (staff / teacher / parent acting outside student browse)
 *   - Set: allowed teacher ids (may be empty → see nothing except tutorial)
 */
function onboarderTeacherIds(user) {
  if (!user) return new Set()
  if (user.role !== 'student') return null

  const phone = store.normalizePhone(user.phone)
  if (!phone) return new Set()

  const memberships = store
    .listInstitutionMemberships({ role: 'student', activeOnly: true })
    .filter((m) => store.normalizePhone(m.phone) === phone)

  const ids = new Set()
  for (const m of memberships) {
    const phones = new Set(
      [m.createdByPhone, ...(m.onboarderPhones || [])]
        .filter(Boolean)
        .map((p) => store.normalizePhone(p))
    )
    for (const p of phones) {
      const teacher = store.findTeacherByPhone(p)
      if (teacher?.id) ids.add(teacher.id)
    }
  }
  return ids
}

function ownerTeacherId(row) {
  if (!row) return null
  return row.ownerTeacherId || row.teacherId || null
}

function isTutorialPaper(paper) {
  return Boolean(paper && (paper.isCbtTutorial || paper.id === CBT_TUTORIAL_PAPER_ID))
}

/** Whether a student (or anonymous) may see this owned catalog row. */
function studentCanSeeOwnedContent(user, row, { allowTutorial = false } = {}) {
  const allowed = onboarderTeacherIds(user)
  if (allowed == null) return true
  if (allowTutorial && isTutorialPaper(row)) return true
  const owner = ownerTeacherId(row)
  return Boolean(owner && allowed.has(owner))
}

/** Whether this teacher profile is one of the student's onboarders. */
function studentCanSeeTeacher(user, teacherId) {
  const allowed = onboarderTeacherIds(user)
  if (allowed == null) return true
  return Boolean(teacherId && allowed.has(teacherId))
}

module.exports = {
  CBT_TUTORIAL_PAPER_ID,
  onboarderTeacherIds,
  ownerTeacherId,
  isTutorialPaper,
  studentCanSeeOwnedContent,
  studentCanSeeTeacher,
}
