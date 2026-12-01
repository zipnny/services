const { Pool } = require('pg')
const config = require('../config')

let pool = null

function getPool() {
  if (!config.databaseUrl) {
    throw new Error('DATABASE_URL is not set')
  }
  if (!pool) {
    const needsSsl = /supabase\.co|neon\.tech|amazonaws\.com/i.test(config.databaseUrl)
    pool = new Pool({
      connectionString: config.databaseUrl,
      ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
      max: 10,
    })
  }
  return pool
}

async function query(text, params) {
  return getPool().query(text, params)
}

async function endPool() {
  if (pool) {
    await pool.end()
    pool = null
  }
}

module.exports = { getPool, query, endPool }
