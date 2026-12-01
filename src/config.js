require('dotenv').config({ override: true })

const databaseUrl = process.env.DATABASE_URL || ''

module.exports = {
  port: Number(process.env.PORT || 4090),
  demoOtp: String(process.env.DEMO_OTP || '123456'),
  persistJson: process.env.PERSIST_JSON === '1' || process.env.PERSIST_JSON === 'true',
  sessionTtlMs: Number(process.env.SESSION_TTL_MS || 7 * 24 * 60 * 60 * 1000),
  databaseUrl,
  /** When set, memory store hydrates/persists via Postgres (no demo seed). */
  useDatabase: Boolean(databaseUrl),
  superAdminPhone: String(process.env.SUPER_ADMIN_PHONE || '7838196516').replace(/\D/g, '').slice(-10),
}
