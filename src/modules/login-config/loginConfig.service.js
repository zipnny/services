const store = require('../../store/memoryStore')

function getPublicLoginConfig(tenant) {
  const cfg = store.getPublishedLoginConfig(tenant)
  if (cfg.error) {
    const err = new Error(cfg.error)
    err.status = 404
    err.code = cfg.code
    throw err
  }
  return cfg
}

function listPublicTenants() {
  return store.listPublicTenants()
}

module.exports = { getPublicLoginConfig, listPublicTenants }
