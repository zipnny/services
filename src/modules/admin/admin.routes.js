const express = require('express')
const { requireAuth, requireStaff } = require('../../middleware/auth')
const { applySaScope } = require('../../middleware/saScope')
const svc = require('./admin.service')
const reports = require('./adminReports.service')

const router = express.Router()

router.use(requireAuth, requireStaff, applySaScope)

function sendErrors(err, next) {
  if (err.errors) {
    err.status = err.status || 400
  }
  next(err)
}

router.get('/orgs', (req, res, next) => {
  try {
    res.json({ ok: true, orgs: svc.listOrgs(req.user) })
  } catch (e) {
    next(e)
  }
})

router.get('/orgs/:id', (req, res, next) => {
  try {
    const org = svc.getOrg(req.user, req.params.id)
    if (!org) {
      const err = new Error('Org not found')
      err.status = 404
      err.code = 'NOT_FOUND'
      throw err
    }
    res.json({ ok: true, org })
  } catch (e) {
    next(e)
  }
})

router.patch('/orgs/:id', (req, res, next) => {
  try {
    const org = svc.updateOrg(req.user, req.params.id, req.body || {})
    res.json({ ok: true, org })
  } catch (e) {
    sendErrors(e, next)
  }
})

router.post('/orgs/:id/whitelist', (req, res, next) => {
  try {
    const org = svc.toggleWhitelist(req.user, req.params.id)
    res.json({ ok: true, org })
  } catch (e) {
    next(e)
  }
})

router.get('/teachers', (req, res, next) => {
  try {
    const result = svc.listTeachers(req.user, {
      q: req.query.q || req.query.search,
      page: req.query.page,
      pageSize: req.query.pageSize,
    })
    res.json({
      ok: true,
      teachers: result.items,
      items: result.items,
      total: result.total,
      page: result.page,
      pageSize: result.pageSize,
    })
  } catch (e) {
    next(e)
  }
})

router.get('/users', (req, res, next) => {
  try {
    const role = req.query.role === 'parent' ? 'parent' : 'student'
    const result = svc.listUsers(req.user, {
      role,
      q: req.query.q || req.query.search,
      page: req.query.page,
      pageSize: req.query.pageSize,
    })
    res.json({
      ok: true,
      memberships: result.items,
      items: result.items,
      total: result.total,
      page: result.page,
      pageSize: result.pageSize,
    })
  } catch (e) {
    next(e)
  }
})

router.post('/teachers/onboard', (req, res, next) => {
  try {
    const result = svc.onboardTeacher(req.user, req.body || {})
    res.status(201).json({ ok: true, ...result })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.patch('/teachers/:id/kyc', (req, res, next) => {
  try {
    const teacher = svc.setTeacherKyc(req.user, req.params.id, req.body?.verified)
    res.json({ ok: true, teacher })
  } catch (e) {
    next(e)
  }
})

router.patch('/teachers/:id/plan', (req, res, next) => {
  try {
    const teacher = svc.assignTeacherPlan(req.user, req.params.id, req.body?.plan)
    res.json({ ok: true, teacher })
  } catch (e) {
    next(e)
  }
})

router.patch('/teachers/:id/limits', (req, res, next) => {
  try {
    const teacher = svc.updateTeacherLimits(req.user, req.params.id, req.body || {})
    res.json({ ok: true, teacher })
  } catch (e) {
    next(e)
  }
})

router.get('/teachers/:id/teacher-config', (req, res, next) => {
  try {
    const result = svc.getTeacherConfigForTeacher(req.user, req.params.id)
    res.json({ ok: true, ...result })
  } catch (e) {
    next(e)
  }
})

router.put('/teachers/:id/teacher-config', (req, res, next) => {
  try {
    const result = svc.updateTeacherConfigForTeacher(req.user, req.params.id, req.body || {})
    res.json({ ok: true, ...result })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.get('/teachers/:id/students', (req, res, next) => {
  try {
    const memberships = svc.listStudentsForTeacher(req.user, req.params.id)
    res.json({ ok: true, memberships })
  } catch (e) {
    next(e)
  }
})

router.get('/teachers/:id/student-config', (req, res, next) => {
  try {
    const result = svc.getStudentConfigForTeacher(req.user, req.params.id)
    res.json({ ok: true, ...result })
  } catch (e) {
    next(e)
  }
})

router.put('/teachers/:id/student-config', (req, res, next) => {
  try {
    const result = svc.updateStudentConfigForTeacher(req.user, req.params.id, req.body || {})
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
    const result = svc.getStudentConfigForMembership(req.user, req.params.membershipId)
    res.json({ ok: true, ...result })
  } catch (e) {
    next(e)
  }
})

router.put('/students/:membershipId/student-config', (req, res, next) => {
  try {
    const result = svc.updateStudentConfigForMembership(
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

router.post('/teachers/:id/suspend', (req, res, next) => {
  try {
    const teacher = svc.suspendTeacher(req.user, req.params.id, req.body?.reason)
    res.json({ ok: true, teacher })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.post('/teachers/:id/reinstate', (req, res, next) => {
  try {
    const teacher = svc.reinstateTeacher(req.user, req.params.id)
    res.json({ ok: true, teacher })
  } catch (e) {
    next(e)
  }
})

router.get('/papers/in-review', (req, res, next) => {
  try {
    res.json({ ok: true, papers: svc.listPapersInReview(req.user) })
  } catch (e) {
    next(e)
  }
})

router.get('/papers', (req, res, next) => {
  try {
    const result = svc.listPapers(req.user, {
      status: req.query.status,
      teacherId: req.query.teacherId,
      q: req.query.q || req.query.search,
      page: req.query.page,
      pageSize: req.query.pageSize,
    })
    res.json({ ok: true, ...result, items: result.papers })
  } catch (e) {
    next(e)
  }
})

router.get('/papers/:id', (req, res, next) => {
  try {
    const paper = svc.getPaper(req.user, req.params.id)
    res.json({ ok: true, paper })
  } catch (e) {
    next(e)
  }
})

router.post('/papers/:id/suspend', (req, res, next) => {
  try {
    const paper = svc.suspendPaper(req.user, req.params.id, req.body?.reason)
    res.json({ ok: true, paper })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.post('/papers/:id/reinstate', (req, res, next) => {
  try {
    const paper = svc.reinstatePaper(req.user, req.params.id)
    res.json({ ok: true, paper })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.post('/papers/:id/approve', (req, res, next) => {
  try {
    const paper = svc.approvePaper(req.user, req.params.id)
    res.json({ ok: true, paper })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.post('/papers/:id/reject', (req, res, next) => {
  try {
    const paper = svc.rejectPaper(req.user, req.params.id, req.body?.reason ?? req.body?.note)
    res.json({ ok: true, paper })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.get('/plans', (req, res, next) => {
  try {
    res.json({ ok: true, plans: svc.listPlanTemplates(req.user) })
  } catch (e) {
    next(e)
  }
})

router.put('/plans/:id', (req, res, next) => {
  try {
    const plan = svc.updatePlanTemplate(req.user, { ...(req.body || {}), id: req.params.id })
    res.json({ ok: true, plan })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.get('/signup-fields', (req, res, next) => {
  try {
    res.json({ ok: true, fields: svc.listSignupFields(req.user) })
  } catch (e) {
    next(e)
  }
})

router.put('/signup-fields', (req, res, next) => {
  try {
    const fields = svc.updateSignupFields(req.user, req.body?.fields || req.body)
    res.json({ ok: true, fields })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.get('/tickets', (req, res, next) => {
  try {
    res.json({ ok: true, tickets: svc.listSupportTickets(req.user) })
  } catch (e) {
    next(e)
  }
})

router.patch('/tickets/:id', (req, res, next) => {
  try {
    const ticket = svc.updateSupportTicket(req.user, req.params.id, req.body || {})
    res.json({ ok: true, ticket })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.get('/capacity', (req, res, next) => {
  try {
    res.json({ ok: true, ...svc.getCapacity(req.user) })
  } catch (e) {
    next(e)
  }
})

router.post('/memberships', (req, res, next) => {
  try {
    const membership = svc.assignMembership(req.user, req.body || {})
    res.status(201).json({ ok: true, membership })
  } catch (e) {
    next(e)
  }
})

router.post('/users/onboard', (req, res, next) => {
  try {
    const result = svc.onboardUser(req.user, req.body || {})
    res.status(201).json({ ok: true, ...result })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.post('/memberships/:id/deactivate', (req, res, next) => {
  try {
    const membership = svc.deactivateMembership(req.user, req.params.id)
    res.json({ ok: true, membership })
  } catch (e) {
    next(e)
  }
})

router.get('/login-configs', (req, res, next) => {
  try {
    res.json({ ok: true, configs: svc.listLoginConfigs(req.user) })
  } catch (e) {
    next(e)
  }
})

router.get('/login-configs/:tenant', (req, res, next) => {
  try {
    const tenant = req.params.tenant === '_platform' ? '' : req.params.tenant
    res.json({ ok: true, config: svc.getLoginConfig(req.user, tenant) })
  } catch (e) {
    next(e)
  }
})

router.put('/login-configs/:tenant', (req, res, next) => {
  try {
    const config = svc.saveLoginConfig(req.user, req.body || {}, req.params.tenant)
    res.json({ ok: true, config })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: 'VALIDATION', errors: e.errors, config: req.body })
    }
    next(e)
  }
})

router.post('/login-configs/:tenant/publish', (req, res, next) => {
  try {
    const tenant = req.params.tenant === '_platform' ? '' : req.params.tenant
    const config = svc.publishLoginConfig(req.user, tenant)
    res.json({ ok: true, config })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.post('/login-configs/:tenant/restore', (req, res, next) => {
  try {
    const tenant = req.params.tenant === '_platform' ? '' : req.params.tenant
    const config = svc.restoreLoginConfig(req.user, tenant)
    res.json({ ok: true, config })
  } catch (e) {
    next(e)
  }
})

router.get('/audit', (req, res, next) => {
  try {
    const result = svc.listAudit(req.user, {
      action: req.query.action,
      q: req.query.q || req.query.search,
      page: req.query.page,
      pageSize: req.query.pageSize,
    })
    res.json({
      ok: true,
      entries: result.items,
      items: result.items,
      total: result.total,
      page: result.page,
      pageSize: result.pageSize,
    })
  } catch (e) {
    next(e)
  }
})

router.get('/platform-config', (req, res, next) => {
  try {
    res.json({ ok: true, config: svc.platformConfig(req.user) })
  } catch (e) {
    next(e)
  }
})

router.patch('/platform-config', (req, res, next) => {
  try {
    const config = svc.updatePlatformConfig(req.user, req.body || {})
    res.json({ ok: true, config })
  } catch (e) {
    sendErrors(e, next)
  }
})

router.get('/feature-flags', (req, res, next) => {
  try {
    res.json({ ok: true, flags: svc.featureFlags(req.user) })
  } catch (e) {
    next(e)
  }
})

router.put('/feature-flags', (req, res, next) => {
  try {
    const flags = svc.updateFeatureFlags(req.user, req.body || {})
    res.json({ ok: true, flags })
  } catch (e) {
    next(e)
  }
})

router.get('/notifications', (req, res, next) => {
  try {
    res.json({ ok: true, templates: svc.listNotificationTemplates(req.user) })
  } catch (e) {
    next(e)
  }
})

router.put('/notifications/:id', (req, res, next) => {
  try {
    const template = svc.updateNotificationTemplate(req.user, {
      ...(req.body || {}),
      id: req.params.id,
    })
    res.json({ ok: true, template })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.post('/notifications/:id/preview', (req, res, next) => {
  try {
    const preview = svc.previewNotificationTemplate(
      req.user,
      req.params.id,
      req.body?.lang,
      req.body?.draft
    )
    res.json({ ok: true, preview })
  } catch (e) {
    next(e)
  }
})

router.post('/impersonate', (req, res, next) => {
  try {
    const result = svc.impersonate(req.user, req.body || {})
    res.json({ ok: true, ...result })
  } catch (e) {
    next(e)
  }
})

router.get('/coupons', (req, res, next) => {
  try {
    res.json({ ok: true, coupons: svc.listCoupons(req.user) })
  } catch (e) {
    next(e)
  }
})

router.post('/coupons', (req, res, next) => {
  try {
    const coupon = svc.saveCoupon(req.user, req.body || {})
    res.json({ ok: true, coupon })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.get('/cms', (req, res, next) => {
  try {
    res.json({ ok: true, pages: svc.listCmsPages(req.user) })
  } catch (e) {
    next(e)
  }
})

router.put('/cms/:slug', (req, res, next) => {
  try {
    const page = svc.updateCmsPage(req.user, { ...(req.body || {}), slug: req.params.slug })
    res.json({ ok: true, page })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.get('/moderation', (req, res, next) => {
  try {
    res.json({
      ok: true,
      flags: svc.listModerationFlags(req.user, { status: req.query.status }),
    })
  } catch (e) {
    next(e)
  }
})

router.post('/moderation/:id/resolve', (req, res, next) => {
  try {
    const flag = svc.resolveModerationFlag(
      req.user,
      req.params.id,
      req.body?.action,
      req.body?.adminNote
    )
    res.json({ ok: true, flag })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.get('/earnings', (req, res, next) => {
  try {
    const report = reports.getAdminEarnings(req.user, {
      period: req.query.period,
      teacherName: req.query.teacherName,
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
    const result = svc.listInvoices(req.user, {
      q: req.query.q || req.query.search,
      page: req.query.page,
      pageSize: req.query.pageSize,
    })
    res.json({
      ok: true,
      invoices: result.items,
      items: result.items,
      total: result.total,
      page: result.page,
      pageSize: result.pageSize,
    })
  } catch (e) {
    next(e)
  }
})

router.get('/invoices/:id', (req, res, next) => {
  try {
    const invoice = svc.getInvoice(req.user, req.params.id)
    res.json({ ok: true, invoice })
  } catch (e) {
    next(e)
  }
})

router.post('/invoices/:id/release-payout', (req, res, next) => {
  try {
    const invoice = svc.releasePayout(req.user, req.params.id)
    res.json({ ok: true, invoice })
  } catch (e) {
    next(e)
  }
})

router.post('/invoices/:id/refund', (req, res, next) => {
  try {
    const invoice = svc.refundInvoice(req.user, req.params.id, req.body?.reason)
    res.json({ ok: true, invoice })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.get('/teacher-config', (req, res, next) => {
  try {
    const result = svc.getTeacherConfig(req.user)
    res.json({ ok: true, ...result })
  } catch (e) {
    next(e)
  }
})

router.put('/teacher-config', (req, res, next) => {
  try {
    const result = svc.updateTeacherConfig(req.user, req.body || {})
    res.json({ ok: true, ...result })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.get('/student-config', (req, res, next) => {
  try {
    const result = svc.getStudentConfig(req.user)
    res.json({ ok: true, ...result })
  } catch (e) {
    next(e)
  }
})

router.put('/student-config', (req, res, next) => {
  try {
    const result = svc.updateStudentConfig(req.user, req.body || {})
    res.json({ ok: true, ...result })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.get('/analytics', (req, res, next) => {
  try {
    res.json({ ok: true, analytics: reports.getPlatformAnalytics(req.user) })
  } catch (e) {
    next(e)
  }
})

router.get('/teachers/:id/dashboard', (req, res, next) => {
  try {
    const dashboard = reports.getTeacherAdminDashboard(req.user, req.params.id)
    res.json({ ok: true, dashboard })
  } catch (e) {
    next(e)
  }
})

router.get('/students/dashboard', (req, res, next) => {
  try {
    const dashboard = reports.getStudentAdminDashboard(req.user, {
      membershipId: req.query.membershipId,
      phone: req.query.phone,
      name: req.query.name,
      active: req.query.active !== '0',
      institutionId: req.query.institutionId,
      institutionName: req.query.institutionName,
    })
    res.json({ ok: true, dashboard })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

router.post('/papers/:id/reassign', (req, res, next) => {
  try {
    const paper = reports.reassignPaperTeacher(req.user, req.params.id, req.body?.toTeacherId)
    res.json({ ok: true, paper })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

module.exports = router
