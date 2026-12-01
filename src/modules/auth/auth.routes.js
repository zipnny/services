const express = require('express')
const { requireAuth } = require('../../middleware/auth')
const authService = require('./auth.service')

const router = express.Router()

router.post('/otp/request', (req, res, next) => {
  try {
    const result = authService.requestOtp({
      phone: req.body?.phone,
      channel: req.body?.channel,
      tenant: req.body?.tenant,
    })
    res.json(result)
  } catch (e) {
    next(e)
  }
})

router.post('/otp/verify', (req, res, next) => {
  try {
    const result = authService.authenticateWithOtp({
      phone: req.body?.phone,
      code: req.body?.code,
      tenant: req.body?.tenant,
      membershipId: req.body?.membershipId,
      preferredRole: req.body?.preferredRole,
    })
    res.json({ ok: true, ...result })
  } catch (e) {
    next(e)
  }
})

router.get('/me', requireAuth, (req, res) => {
  res.json({ ok: true, user: authService.me(req.user) })
})

module.exports = router
