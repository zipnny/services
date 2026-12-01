const express = require('express')
const { requireAuth } = require('../../middleware/auth')
const adminSvc = require('../admin/admin.service')
const reports = require('../admin/adminReports.service')
const series = require('../catalog/series.service')
const studyPlans = require('../catalog/studyPlans.service')
const paperEditor = require('./paperEditor.service')

const router = express.Router()

router.use(requireAuth)

function requireTeacher(req, _res, next) {
  if (req.user?.role !== 'teacher') {
    const err = new Error('Teacher only')
    err.status = 403
    err.code = 'FORBIDDEN'
    return next(err)
  }
  next()
}

router.use(requireTeacher)

router.get('/dashboard', (req, res, next) => {
  try {
    const dashboard = reports.getTeacherSelfDashboard(req.user)
    res.json({ ok: true, dashboard })
  } catch (e) {
    next(e)
  }
})

router.get('/rails', (req, res, next) => {
  try {
    const rails = reports.getTeacherSelfRails(req.user)
    res.json({ ok: true, ...rails })
  } catch (e) {
    next(e)
  }
})

router.get('/objections', (req, res, next) => {
  try {
    res.json({ ok: true, rows: reports.listTeacherObjections(req.user) })
  } catch (e) {
    next(e)
  }
})

router.post('/objections/:id/resolve', (req, res, next) => {
  try {
    const action = req.body?.action === 'accept' ? 'accept' : 'reject'
    const result = reports.resolveTeacherObjection(req.user, req.params.id, action, {
      correctOptionId: req.body?.correctOptionId,
      note: req.body?.note,
    })
    res.json({ ok: true, ...result })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.get('/earnings', (req, res, next) => {
  try {
    const report = reports.getTeacherSelfEarnings(req.user, {
      period: req.query.period,
      fromAt: req.query.fromAt ? Number(req.query.fromAt) : undefined,
      toAt: req.query.toAt ? Number(req.query.toAt) : undefined,
    })
    res.json({ ok: true, report })
  } catch (e) {
    next(e)
  }
})

router.get('/invoices', (req, res, next) => {
  try {
    res.json({ ok: true, invoices: reports.getTeacherSelfInvoices(req.user) })
  } catch (e) {
    next(e)
  }
})

router.get('/question-bank', (req, res, next) => {
  try {
    res.json({ ok: true, ...paperEditor.listQuestionBank(req.user, req.query.topic) })
  } catch (e) {
    next(e)
  }
})

router.post('/question-bank/pick', (req, res, next) => {
  try {
    res.json({
      ok: true,
      ...paperEditor.pickFromQuestionBank(req.user, {
        count: req.body?.count,
        topic: req.body?.topic,
      }),
    })
  } catch (e) {
    next(e)
  }
})

router.get('/papers', (req, res, next) => {
  try {
    const status = String(req.query.status || 'all')
    const pyq = req.query.pyq
    const certificate = req.query.certificate
    const result = reports.getTeacherSelfPapers(req.user, { status, pyq, certificate })
    res.json({ ok: true, ...result })
  } catch (e) {
    next(e)
  }
})

router.post('/papers', (req, res, next) => {
  try {
    const paper = reports.createTeacherPaper(req.user, {
      isPyq: Boolean(req.body?.isPyq),
      pyqYear: req.body?.pyqYear,
      pyqSession: req.body?.pyqSession,
      category: req.body?.category,
      isCertificateTest: Boolean(req.body?.isCertificateTest),
      certificateMinPercent: req.body?.certificateMinPercent,
      certificateOnlyOnce: req.body?.certificateOnlyOnce,
      certificateTitleEn: req.body?.certificateTitleEn,
      certificateTitleHi: req.body?.certificateTitleHi,
    })
    res.status(201).json({ ok: true, paper })
  } catch (e) {
    next(e)
  }
})

router.get('/papers/:id', (req, res, next) => {
  try {
    const paper = reports.getTeacherSelfPaper(req.user, req.params.id)
    res.json({ ok: true, paper })
  } catch (e) {
    next(e)
  }
})

router.put('/papers/:id', (req, res, next) => {
  try {
    const paper = reports.saveTeacherPaper(req.user, req.params.id, req.body || {})
    res.json({ ok: true, paper })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.post('/papers/:id/publish', (req, res, next) => {
  try {
    const paper = reports.publishTeacherPaper(req.user, req.params.id)
    res.json({ ok: true, paper })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.post('/papers/:id/withdraw', (req, res, next) => {
  try {
    const paper = reports.withdrawTeacherPaper(req.user, req.params.id)
    res.json({ ok: true, paper })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.post('/papers/:id/clone', (req, res, next) => {
  try {
    const paper = reports.cloneTeacherPaper(req.user, req.params.id)
    res.status(201).json({ ok: true, paper })
  } catch (e) {
    next(e)
  }
})

router.get('/papers/:id/edit-lock', (req, res, next) => {
  try {
    res.json({ ok: true, ...paperEditor.peekPaperEditLock(req.user, req.params.id) })
  } catch (e) {
    next(e)
  }
})

router.post('/papers/:id/edit-lock', (req, res, next) => {
  try {
    res.json({
      ok: true,
      ...paperEditor.acquirePaperEditLock(req.user, req.params.id, {
        force: Boolean(req.body?.force),
      }),
    })
  } catch (e) {
    next(e)
  }
})

router.delete('/papers/:id/edit-lock', (req, res, next) => {
  try {
    res.json({ ok: true, ...paperEditor.releasePaperEditLock(req.user, req.params.id) })
  } catch (e) {
    next(e)
  }
})

router.get('/users', (req, res, next) => {
  try {
    const role = req.query.role === 'parent' ? 'parent' : 'student'
    res.json({
      ok: true,
      memberships: adminSvc.listUsersOnboardedByTeacher(req.user, { role }),
    })
  } catch (e) {
    next(e)
  }
})

router.post('/users/onboard', (req, res, next) => {
  try {
    const result = adminSvc.onboardUser(req.user, req.body || {})
    res.status(201).json({ ok: true, ...result })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.get('/student-config', (req, res, next) => {
  try {
    const result = adminSvc.getTeacherStudentConfigForTeacher(req.user)
    res.json({ ok: true, ...result })
  } catch (e) {
    next(e)
  }
})

router.put('/student-config', (req, res, next) => {
  try {
    const result = adminSvc.updateTeacherStudentConfigForTeacher(req.user, req.body || {})
    res.json({ ok: true, ...result })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.get('/students/:membershipId/student-config', (req, res, next) => {
  try {
    const result = adminSvc.getStudentConfigForTeacherStudent(req.user, req.params.membershipId)
    res.json({ ok: true, ...result })
  } catch (e) {
    next(e)
  }
})

router.put('/students/:membershipId/student-config', (req, res, next) => {
  try {
    const result = adminSvc.updateStudentConfigForTeacherStudent(
      req.user,
      req.params.membershipId,
      req.body || {}
    )
    res.json({ ok: true, ...result })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.get('/series', (req, res, next) => {
  try {
    const status = String(req.query.status || 'all')
    res.json({ ok: true, ...series.listTeacherSeries(req.user, { status }) })
  } catch (e) {
    next(e)
  }
})

router.get('/series/pickable-papers', (req, res, next) => {
  try {
    res.json({ ok: true, ...series.listPickablePapers(req.user) })
  } catch (e) {
    next(e)
  }
})

router.post('/series', (req, res, next) => {
  try {
    const row = series.createTeacherSeries(req.user)
    res.status(201).json({ ok: true, series: row })
  } catch (e) {
    next(e)
  }
})

router.get('/series/:id', (req, res, next) => {
  try {
    res.json({ ok: true, ...series.getTeacherSeries(req.user, req.params.id) })
  } catch (e) {
    next(e)
  }
})

router.put('/series/:id', (req, res, next) => {
  try {
    const row = series.saveTeacherSeries(req.user, req.params.id, req.body || {})
    res.json({ ok: true, series: row })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.post('/series/:id/publish', (req, res, next) => {
  try {
    const row = series.publishTeacherSeries(req.user, req.params.id)
    res.json({ ok: true, series: row })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.post('/series/:id/withdraw', (req, res, next) => {
  try {
    const row = series.withdrawTeacherSeries(req.user, req.params.id)
    res.json({ ok: true, series: row })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.get('/study-plans', (req, res, next) => {
  try {
    const status = String(req.query.status || 'all')
    res.json({ ok: true, ...studyPlans.listTeacherStudyPlans(req.user, { status }) })
  } catch (e) {
    next(e)
  }
})

router.get('/study-plans/pickable-papers', (req, res, next) => {
  try {
    res.json({ ok: true, ...studyPlans.listPickablePapers(req.user) })
  } catch (e) {
    next(e)
  }
})

router.post('/study-plans', (req, res, next) => {
  try {
    const plan = studyPlans.createTeacherStudyPlan(req.user)
    res.status(201).json({ ok: true, plan })
  } catch (e) {
    next(e)
  }
})

router.get('/study-plans/:id', (req, res, next) => {
  try {
    res.json({ ok: true, ...studyPlans.getTeacherStudyPlan(req.user, req.params.id) })
  } catch (e) {
    next(e)
  }
})

router.put('/study-plans/:id', (req, res, next) => {
  try {
    const plan = studyPlans.saveTeacherStudyPlan(req.user, req.params.id, req.body || {})
    res.json({ ok: true, plan })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.post('/study-plans/:id/publish', (req, res, next) => {
  try {
    const plan = studyPlans.publishTeacherStudyPlan(req.user, req.params.id)
    res.json({ ok: true, plan })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.post('/study-plans/:id/withdraw', (req, res, next) => {
  try {
    const plan = studyPlans.withdrawTeacherStudyPlan(req.user, req.params.id)
    res.json({ ok: true, plan })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

module.exports = router
