import express from 'express'
import { createApp, KerithError } from '@kerith/app'

try {
  const app = express()
  await createApp(app)
} catch (error) {
  if (error instanceof KerithError) {
    console.error(`[${error.code}] ${error.message}`)
    console.error(error.details)
    process.exit(1)
  }
  throw error
}
