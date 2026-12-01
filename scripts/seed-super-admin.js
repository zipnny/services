#!/usr/bin/env node
/**
 * Reset portal app_state to empty data + one Super Admin.
 * Usage: node scripts/seed-super-admin.js [phone]
 */
require('dotenv').config({ override: true })
const config = require('../src/config')
const { resetWithSuperAdmin } = require('../src/db/appState')
const { endPool } = require('../src/db/pool')

async function main() {
  if (!config.databaseUrl) {
    console.error('DATABASE_URL is required')
    process.exit(1)
  }
  const phone = process.argv[2] || config.superAdminPhone
  const state = await resetWithSuperAdmin({ phone })
  console.log(`Seeded Super Admin ${phone}`)
  console.log(`memberships: ${state.memberships.length}, orgs: ${state.orgs.length}`)
  await endPool()
}

main().catch(async (err) => {
  console.error(err)
  try {
    await endPool()
  } catch {
    // ignore
  }
  process.exit(1)
})
