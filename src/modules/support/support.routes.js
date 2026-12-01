const express = require('express')
const { requireAuth } = require('../../middleware/auth')
const svc = require('./support.service')

const router = express.Router()

router.use(requireAuth)

router.get('/tickets', (req, res, next) => {
  try {
    res.json({ ok: true, tickets: svc.listMyTickets(req.user) })
  } catch (e) {
    next(e)
  }
})

router.post('/tickets', (req, res, next) => {
  try {
    const ticket = svc.createTicket(req.user, req.body || {})
    res.status(201).json({ ok: true, ticket })
  } catch (e) {
    if (e.errors) {
      return res.status(400).json({ ok: false, error: e.message, code: e.code || 'VALIDATION', errors: e.errors })
    }
    next(e)
  }
})

module.exports = router
