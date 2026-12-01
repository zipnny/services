const express = require('express')
const { requireAuth, requireSuperAdmin } = require('../../middleware/auth')
const svc = require('./superAdmin.service')

const router = express.Router()

router.use(requireAuth, requireSuperAdmin)

router.get('/stats', (_req, res, next) => {
  try {
    res.json({ ok: true, stats: svc.stats() })
  } catch (e) {
    next(e)
  }
})

router.get('/memberships', (req, res, next) => {
  try {
    const role = req.query.role || 'staff'
    const result = svc.listMemberships({
      role,
      active: req.query.active,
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

router.post('/admins', (req, res, next) => {
  try {
    const membership = svc.createAdmin(req.body || {}, req.user)
    res.status(201).json({ ok: true, membership })
  } catch (e) {
    next(e)
  }
})

router.patch('/admins/:membershipId/policy', (req, res, next) => {
  try {
    const membership = svc.updatePolicy(req.params.membershipId, req.body || {}, req.user)
    res.json({ ok: true, membership })
  } catch (e) {
    next(e)
  }
})

router.post('/memberships/:id/deactivate', (req, res, next) => {
  try {
    const membership = svc.deactivate(req.params.id, req.user)
    res.json({ ok: true, membership })
  } catch (e) {
    next(e)
  }
})

router.get('/audit', (req, res, next) => {
  try {
    const result = svc.listAudit({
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

module.exports = router
