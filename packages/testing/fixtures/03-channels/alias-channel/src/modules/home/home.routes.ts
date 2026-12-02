import { Controller } from '@kerith/app'
import { Router } from 'express'
import database from '@client/db'

Controller('/')

const router = Router()

router.get('/', (_req, res) => {
  res.json({
    status: 'ok',
    featureFlag: database.featureFlags.v2
  })
})

export default router
