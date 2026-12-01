const { createApp } = require('./app')
const config = require('./config')
const store = require('./store/memoryStore')

async function main() {
  const boot = await store.init()
  const app = createApp()
  app.listen(config.port, () => {
    console.log(`exam-portal-api listening on http://localhost:${config.port}`)
    console.log(`demo OTP: ${config.demoOtp}`)
    console.log(`store mode: ${boot.mode}`)
    if (boot.superAdminPhone) {
      console.log(`super admin phone: ${boot.superAdminPhone}`)
    }
  })
}

main().catch((err) => {
  console.error('Failed to start API', err)
  process.exit(1)
})
