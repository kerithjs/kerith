import express from 'express'
import { createApp, KerithError } from '@kerith/app'

try {
  const app = express()
  await createApp(app)
} catch (error) {
  if (error instanceof KerithError) {
    console.error(`[${error.code}] ${error.message}`)
    process.exit(1)
  }
  throw error
}
