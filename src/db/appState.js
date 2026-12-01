const { query } = require('./pool')
const config = require('../config')
const { createMinimalSeed, SUPER_PERMS } = require('../data/seed')

async function ensureSchema() {
  await query(`
    CREATE TABLE IF NOT EXISTS app_state (
      id text PRIMARY KEY DEFAULT 'default',
      state jsonb NOT NULL DEFAULT '{}'::jsonb,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `)
}

async function loadState() {
  const res = await query(`SELECT state FROM app_state WHERE id = 'default'`)
  if (!res.rows.length) return null
  return res.rows[0].state
}

async function saveState(state) {
  await query(
    `
    INSERT INTO app_state (id, state, updated_at)
    VALUES ('default', $1::jsonb, now())
    ON CONFLICT (id) DO UPDATE
      SET state = EXCLUDED.state,
          updated_at = now()
  `,
    [JSON.stringify(state)]
  )
}

/** Keep normalized users/memberships in sync for the single Super Admin. */
async function syncSuperAdmin(phone = config.superAdminPhone) {
  const digits = String(phone).replace(/\D/g, '').slice(-10)
  const userId = `user-sa-${digits}`
  const membershipId = `mem-super-admin`

  await query(
    `
    INSERT INTO orgs (id, name, subdomain, whitelisted, active, brand)
    VALUES ('platform', 'Platform', 'platform', true, true, '{}'::jsonb)
    ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, updated_at = now()
  `
  )

  await query(
    `
    INSERT INTO users (id, phone, name, locale, profile)
    VALUES ($1, $2, 'Super Admin', 'en', '{}'::jsonb)
    ON CONFLICT (phone) DO UPDATE SET name = EXCLUDED.name, updated_at = now()
  `,
    [userId, digits]
  )

  await query(
    `
    INSERT INTO memberships (
      id, phone, name, institution_id, institution_name, role, active, permissions, limits, onboarder_phones
    ) VALUES (
      $1, $2, 'Super Admin', 'platform', 'Platform', 'super_admin', true, $3::jsonb, $4::jsonb, '{}'
    )
    ON CONFLICT (id) DO UPDATE SET
      phone = EXCLUDED.phone,
      name = EXCLUDED.name,
      role = 'super_admin',
      active = true,
      permissions = EXCLUDED.permissions,
      limits = EXCLUDED.limits,
      updated_at = now()
  `,
    [
      membershipId,
      digits,
      JSON.stringify(SUPER_PERMS),
      JSON.stringify({ teacherLimit: null, userLimit: null }),
    ]
  )
}

/**
 * Reset app_state to empty portal + one Super Admin.
 * @param {{ phone?: string }} [opts]
 */
async function resetWithSuperAdmin(opts = {}) {
  const phone = opts.phone || config.superAdminPhone
  await ensureSchema()
  const state = createMinimalSeed(phone)
  await saveState(state)
  await syncSuperAdmin(phone)
  return state
}

module.exports = {
  ensureSchema,
  loadState,
  saveState,
  syncSuperAdmin,
  resetWithSuperAdmin,
}
