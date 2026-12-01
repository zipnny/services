const express = require('express')
const cors = require('cors')
const morgan = require('morgan')
const { notFound, errorHandler } = require('./middleware/error')
const loginConfigRoutes = require('./modules/login-config/loginConfig.routes')
const authRoutes = require('./modules/auth/auth.routes')
const superAdminRoutes = require('./modules/super-admin/superAdmin.routes')
const adminRoutes = require('./modules/admin/admin.routes')
const supportRoutes = require('./modules/support/support.routes')
const teacherRoutes = require('./modules/teacher/teacher.routes')
const catalogRoutes = require('./modules/catalog/catalog.routes')
const store = require('./store/memoryStore')
const { requireAuth } = require('./middleware/auth')

function createApp() {
  const app = express()
  app.use(cors())
  app.use(express.json({ limit: '1mb' }))
  app.use(morgan('dev'))

  app.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'exam-portal-api', scope: 'login+super-admin+admin' })
  })

  /** Public org brand (for themed chrome after login) */
  app.get('/api/v1/orgs/:id', (req, res) => {
    const org = store.getOrg(req.params.id)
    if (!org) return res.status(404).json({ ok: false, error: 'Org not found', code: 'NOT_FOUND' })
    res.json({ ok: true, org })
  })

  /** Any authenticated role (dashboard shell) */
  app.get('/api/v1/feature-flags', requireAuth, (_req, res) => {
    res.json({ ok: true, flags: store.getFeatureFlags() })
  })

  /** Enabled signup fields for student profile (admin-managed) */
  app.get('/api/v1/signup-fields', requireAuth, (_req, res) => {
    res.json({ ok: true, fields: store.listEnabledSignupFields() })
  })

  app.use('/api/v1/login-config', loginConfigRoutes)
  app.use('/api/v1/auth', authRoutes)
  app.use('/api/v1/super', superAdminRoutes)
  app.use('/api/v1/admin', adminRoutes)
  app.use('/api/v1/teacher', teacherRoutes)
  app.use('/api/v1/catalog', catalogRoutes)
  app.use('/api/v1/support', supportRoutes)

  app.use(notFound)
  app.use(errorHandler)
  return app
}

module.exports = { createApp }
