const express = require('express')
const { getPublicLoginConfig, listPublicTenants } = require('./loginConfig.service')

const router = express.Router()

router.get('/tenants', (_req, res, next) => {
  try {
    res.json({ ok: true, tenants: listPublicTenants() })
  } catch (e) {
    next(e)
  }
})

router.get('/', (req, res, next) => {
  try {
    const tenant = req.query.tenant || ''
    const config = getPublicLoginConfig(tenant)
    res.json({ ok: true, config })
  } catch (e) {
    next(e)
  }
})

module.exports = router
