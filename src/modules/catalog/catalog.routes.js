const express = require('express')
const { requireAuth, optionalAuth } = require('../../middleware/auth')
const svc = require('./catalog.service')
const attempts = require('./attempts.service')
const payments = require('./payments.service')
const social = require('./social.service')
const series = require('./series.service')
const studyPlans = require('./studyPlans.service')
const dashboard = require('./dashboard.service')
const flashcards = require('./flashcards.service')

const router = express.Router()

router.get('/dashboard', requireAuth, (req, res, next) => {
  try {
    res.json({ ok: true, ...dashboard.getCatalogDashboard(req.user) })
  } catch (e) {
    next(e)
  }
})

router.get('/tutorial', requireAuth, (req, res, next) => {
  try {
    res.json({ ok: true, ...svc.getCbtTutorial(req.user) })
  } catch (e) {
    next(e)
  }
})

router.get('/flashcards', requireAuth, (req, res, next) => {
  try {
    res.json({ ok: true, ...flashcards.listFlashcards(req.user, req.query || {}) })
  } catch (e) {
    if (e.code === 'FEATURE_DISABLED') {
      return res.status(403).json({ ok: false, error: e.message, code: e.code, enabled: false })
    }
    next(e)
  }
})

router.patch('/flashcards/:id/review', requireAuth, (req, res, next) => {
  try {
    const result = flashcards.setFlashcardReview(req.user, req.params.id, req.body?.reviewStatus)
    res.json({ ok: true, ...result })
  } catch (e) {
    if (e.errors) {
      return res.status(e.status || 400).json({
        ok: false,
        error: e.message,
        code: e.code || 'VALIDATION',
        errors: e.errors,
      })
    }
    if (e.code === 'FEATURE_DISABLED') {
      return res.status(403).json({ ok: false, error: e.message, code: e.code })
    }
    next(e)
  }
})

router.get('/invoices', requireAuth, (req, res, next) => {
  try {
    res.json({ ok: true, invoices: dashboard.listStudentInvoices(req.user) })
  } catch (e) {
    next(e)
  }
})

router.get('/purchases', requireAuth, (req, res, next) => {
  try {
    res.json({ ok: true, purchases: dashboard.listStudentPurchases(req.user) })
  } catch (e) {
    next(e)
  }
})

router.get('/marketplace/papers', (req, res, next) => {
  try {
    const papers = svc.listMarketplacePapers({
      category: req.query.category,
      pricing: req.query.pricing,
      language: req.query.language,
      teacherId: req.query.teacherId,
      q: req.query.q,
    })
    res.json({ ok: true, papers })
  } catch (e) {
    next(e)
  }
})

router.get('/marketplace/papers/:id', (req, res, next) => {
  try {
    res.json({ ok: true, paper: svc.getMarketplacePaper(req.params.id) })
  } catch (e) {
    next(e)
  }
})

router.get('/marketplace/teachers', (req, res, next) => {
  try {
    res.json({ ok: true, ...svc.listMarketplaceTeachers({ q: req.query.q }) })
  } catch (e) {
    next(e)
  }
})

router.get('/marketplace/teachers/:id', optionalAuth, (req, res, next) => {
  try {
    res.json({ ok: true, ...svc.getMarketplaceTeacher(req.params.id, req.user) })
  } catch (e) {
    next(e)
  }
})

router.post('/marketplace/teachers/:id/join', requireAuth, (req, res, next) => {
  try {
    res.json({ ok: true, ...svc.joinTeacher(req.user, req.params.id) })
  } catch (e) {
    if (e.errors) {
      return res.status(e.status || 400).json({
        ok: false,
        error: e.message,
        code: e.code || 'VALIDATION',
        errors: e.errors,
      })
    }
    next(e)
  }
})

router.get('/papers', optionalAuth, (req, res, next) => {
  try {
    const papers = svc.listPublicPapers({
      category: req.query.category,
      pricing: req.query.pricing,
      language: req.query.language,
      teacherId: req.query.teacherId,
      q: req.query.q,
      user: req.user,
    })
    res.json({ ok: true, papers })
  } catch (e) {
    next(e)
  }
})

router.get('/pyq', optionalAuth, (req, res, next) => {
  try {
    const result = svc.listPyqPapers({
      category: req.query.category,
      year: req.query.year,
      q: req.query.q,
      pricing: req.query.pricing,
      language: req.query.language,
      user: req.user,
    })
    res.json({ ok: true, ...result })
  } catch (e) {
    next(e)
  }
})

router.get('/certificate-tests', optionalAuth, (req, res, next) => {
  try {
    const result = svc.listCertificateTests({
      category: req.query.category,
      q: req.query.q,
      pricing: req.query.pricing,
      language: req.query.language,
      user: req.user,
    })
    res.json({ ok: true, ...result })
  } catch (e) {
    next(e)
  }
})

router.get('/papers/:id', optionalAuth, (req, res, next) => {
  try {
    const paper = svc.getPublicPaper(req.params.id, req.user)
    res.json({ ok: true, paper })
  } catch (e) {
    next(e)
  }
})

router.get('/teachers/:id', optionalAuth, (req, res, next) => {
  try {
    const result = svc.getPublicTeacher(req.params.id, req.user)
    res.json({ ok: true, ...result })
  } catch (e) {
    next(e)
  }
})

router.post('/teachers/:id/rating', requireAuth, (req, res, next) => {
  try {
    const profile = svc.ratePublicTeacher(req.user, req.params.id, req.body?.stars)
    res.json({ ok: true, profile })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.post('/objections', requireAuth, (req, res, next) => {
  try {
    const objection = svc.fileStudentObjection(req.user, req.body || {})
    res.status(201).json({ ok: true, objection })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({
        ok: false,
        error: e.message,
        code: e.code || 'VALIDATION',
        errors: e.errors,
        objection: e.objection,
      })
    }
    next(e)
  }
})

router.get('/attempts/:attemptId/objections', requireAuth, (req, res, next) => {
  try {
    const objections = svc.listStudentObjectionsForAttempt(req.user, req.params.attemptId)
    res.json({ ok: true, objections })
  } catch (e) {
    next(e)
  }
})

router.get('/attempts/in-progress', requireAuth, (req, res, next) => {
  try {
    res.json({ ok: true, rows: attempts.listInProgressForStudent(req.user) })
  } catch (e) {
    next(e)
  }
})

router.get('/papers/:paperId/entitlement', requireAuth, (req, res, next) => {
  try {
    const result = payments.checkEntitlement(req.user, req.params.paperId)
    res.json({ ok: true, ...result })
  } catch (e) {
    next(e)
  }
})

router.post('/papers/:paperId/coupon/preview', requireAuth, (req, res, next) => {
  try {
    const result = payments.previewCoupon(req.user, req.params.paperId, req.body?.code)
    res.json({ ok: true, ...result })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.post('/papers/:paperId/checkout', requireAuth, (req, res, next) => {
  try {
    const result = payments.checkout(req.user, req.params.paperId, {
      outcome: req.body?.outcome === 'failed' ? 'failed' : 'success',
      couponCode: req.body?.couponCode,
    })
    res.json({ ok: true, ...result })
  } catch (e) {
    if (e.errors || e.payment) {
      return res.status(e.status || 400).json({
        ok: false,
        error: e.message,
        code: e.code || 'VALIDATION',
        errors: e.errors || [e.message],
        payment: e.payment,
      })
    }
    next(e)
  }
})

router.post('/papers/:paperId/attempts', requireAuth, (req, res, next) => {
  try {
    const attempt = attempts.startAttempt(req.user, req.params.paperId, {
      instructionsAck: Boolean(req.body?.instructionsAck),
    })
    res.status(201).json({ ok: true, attempt })
  } catch (e) {
    if (e.errors) {
      return res.status(e.status || 400).json({
        ok: false,
        error: e.message,
        code: e.code || 'VALIDATION',
        errors: e.errors,
      })
    }
    next(e)
  }
})

router.get('/attempts/:id', requireAuth, (req, res, next) => {
  try {
    const attempt = attempts.getAttemptForStudent(req.user, req.params.id)
    res.json({ ok: true, attempt })
  } catch (e) {
    next(e)
  }
})

router.patch('/attempts/:id', requireAuth, (req, res, next) => {
  try {
    const attempt = attempts.saveAttempt(req.user, req.params.id, req.body || {})
    res.json({ ok: true, attempt })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.post('/attempts/:id/tab-switch', requireAuth, (req, res, next) => {
  try {
    const attempt = attempts.recordTabSwitch(req.user, req.params.id)
    res.json({ ok: true, attempt })
  } catch (e) {
    next(e)
  }
})

router.get('/attempts/:id/integrity', requireAuth, (req, res, next) => {
  try {
    const integrity = attempts.getAttemptIntegrity(req.user, req.params.id)
    res.json({ ok: true, ...integrity })
  } catch (e) {
    next(e)
  }
})

router.post('/attempts/:id/submit', requireAuth, (req, res, next) => {
  try {
    const result = attempts.submitAttempt(req.user, req.params.id, {
      studentName: req.body?.studentName,
    })
    res.json({ ok: true, ...result })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.post('/attempts/:id/advance-section', requireAuth, (req, res, next) => {
  try {
    const attempt = attempts.advanceSection(req.user, req.params.id)
    res.json({ ok: true, attempt })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.get('/attempts/:id/result', requireAuth, (req, res, next) => {
  try {
    const result = attempts.getResult(req.user, req.params.id)
    res.json({ ok: true, result })
  } catch (e) {
    next(e)
  }
})

router.get('/attempts/:id/analysis', requireAuth, (req, res, next) => {
  try {
    const analysis = attempts.getAnalysis(req.user, req.params.id)
    res.json({ ok: true, analysis })
  } catch (e) {
    next(e)
  }
})

router.get('/wishlist', requireAuth, (req, res, next) => {
  try {
    res.json({
      ok: true,
      ids: social.listWishlistIds(req.user),
      papers: social.listWishlistPapers(req.user),
    })
  } catch (e) {
    next(e)
  }
})

router.get('/wishlist/:paperId', requireAuth, (req, res, next) => {
  try {
    res.json({ ok: true, saved: social.isWishlisted(req.user, req.params.paperId) })
  } catch (e) {
    next(e)
  }
})

router.post('/wishlist/:paperId/toggle', requireAuth, (req, res, next) => {
  try {
    const result = social.toggleWishlist(req.user, req.params.paperId)
    res.json({ ok: true, ...result })
  } catch (e) {
    if (e.errors) {
      return res.status(e.status || 400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.get('/papers/:paperId/waitlist', requireAuth, (req, res, next) => {
  try {
    res.json({ ok: true, ...social.getWaitlistStatus(req.user, req.params.paperId) })
  } catch (e) {
    next(e)
  }
})

router.post('/papers/:paperId/waitlist/join', requireAuth, (req, res, next) => {
  try {
    const result = social.joinWaitlist(req.user, req.params.paperId)
    res.json({ ok: true, ...result })
  } catch (e) {
    if (e.errors) {
      return res.status(e.status || 400).json({
        ok: false,
        error: e.message,
        code: e.code || 'VALIDATION',
        errors: e.errors,
        seats: e.seats,
      })
    }
    next(e)
  }
})

router.post('/papers/:paperId/waitlist/leave', requireAuth, (req, res, next) => {
  try {
    res.json({ ok: true, ...social.leaveWaitlist(req.user, req.params.paperId) })
  } catch (e) {
    next(e)
  }
})

router.post('/moderation', requireAuth, (req, res, next) => {
  try {
    const result = social.fileModerationFlag(req.user, req.body || {})
    if (result.errors?.length) {
      return res.status(400).json({ ok: false, error: result.errors[0], errors: result.errors, flag: result.flag })
    }
    res.status(201).json({ ok: true, flag: result.flag })
  } catch (e) {
    if (e.errors) {
      return res.status(e.status || 400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.get('/certificates', requireAuth, (req, res, next) => {
  try {
    res.json({ ok: true, certificates: social.listMyCertificates(req.user) })
  } catch (e) {
    next(e)
  }
})

router.get('/certificates/:attemptId', requireAuth, (req, res, next) => {
  try {
    res.json({ ok: true, certificate: social.getCertificate(req.user, req.params.attemptId) })
  } catch (e) {
    next(e)
  }
})

router.get('/leaderboard', requireAuth, (req, res, next) => {
  try {
    res.json({ ok: true, ...social.getTenantLeaderboard(req.user) })
  } catch (e) {
    next(e)
  }
})

router.get('/papers/:paperId/leaderboard', optionalAuth, (req, res, next) => {
  try {
    res.json({ ok: true, ...social.getPaperLeaderboard(req.params.paperId, req.user) })
  } catch (e) {
    next(e)
  }
})

router.get('/papers/:paperId/my-rank', requireAuth, (req, res, next) => {
  try {
    res.json({ ok: true, ...social.getMyRank(req.user, req.params.paperId) })
  } catch (e) {
    next(e)
  }
})

router.get('/papers/:paperId/discussion', requireAuth, (req, res, next) => {
  try {
    res.json({ ok: true, posts: social.listDiscussion(req.params.paperId) })
  } catch (e) {
    next(e)
  }
})

router.post('/papers/:paperId/discussion', requireAuth, (req, res, next) => {
  try {
    const result = social.postDiscussion(req.user, {
      paperId: req.params.paperId,
      body: req.body?.body,
      attemptId: req.body?.attemptId,
    })
    res.status(201).json({ ok: true, ...result })
  } catch (e) {
    if (e.errors) {
      return res.status(e.status || 400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.get('/series', optionalAuth, (req, res, next) => {
  try {
    res.json({ ok: true, series: series.listPublicSeries(req.user) })
  } catch (e) {
    next(e)
  }
})

router.get('/series/:id', optionalAuth, (req, res, next) => {
  try {
    const row = series.getPublicSeries(req.params.id, req.user)
    res.json({ ok: true, series: row, papers: series.enrichSeriesPapers(row) })
  } catch (e) {
    next(e)
  }
})

router.get('/series/:id/enrollment', requireAuth, (req, res, next) => {
  try {
    res.json({ ok: true, ...series.checkEnrollment(req.user, req.params.id) })
  } catch (e) {
    next(e)
  }
})

router.post('/series/:id/enroll', requireAuth, (req, res, next) => {
  try {
    const result = series.enrollSeries(req.user, req.params.id, {
      outcome: req.body?.outcome === 'failed' ? 'failed' : 'success',
    })
    res.json({ ok: true, ...result })
  } catch (e) {
    if (e.errors) {
      return res.status(e.status || 400).json({
        ok: false,
        error: e.message,
        code: e.code || 'VALIDATION',
        errors: e.errors,
      })
    }
    next(e)
  }
})

router.get('/series/:id/progress', requireAuth, (req, res, next) => {
  try {
    res.json({ ok: true, ...series.getSeriesProgress(req.user, req.params.id) })
  } catch (e) {
    next(e)
  }
})

router.get('/study-plans', optionalAuth, (req, res, next) => {
  try {
    res.json({ ok: true, plans: studyPlans.listPublicStudyPlans(req.user) })
  } catch (e) {
    next(e)
  }
})

router.get('/study-plans/:id', optionalAuth, (req, res, next) => {
  try {
    const plan = studyPlans.getPublicStudyPlan(req.params.id, req.user)
    res.json({ ok: true, plan, items: studyPlans.enrichItems(plan) })
  } catch (e) {
    next(e)
  }
})

router.get('/study-plans/:id/enrollment', requireAuth, (req, res, next) => {
  try {
    res.json({ ok: true, ...studyPlans.checkEnrollment(req.user, req.params.id) })
  } catch (e) {
    next(e)
  }
})

router.post('/study-plans/:id/enroll', requireAuth, (req, res, next) => {
  try {
    const result = studyPlans.enrollStudyPlan(req.user, req.params.id)
    res.json({ ok: true, ...result })
  } catch (e) {
    if (e.errors) {
      return res.status(e.status || 400).json({
        ok: false,
        error: e.message,
        code: e.code || 'VALIDATION',
        errors: e.errors,
      })
    }
    next(e)
  }
})

router.get('/study-plans/:id/progress', requireAuth, (req, res, next) => {
  try {
    res.json({ ok: true, ...studyPlans.getStudyPlanProgress(req.user, req.params.id) })
  } catch (e) {
    next(e)
  }
})

module.exports = router
