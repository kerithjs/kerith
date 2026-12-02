import { Client } from '@kerith/identifiers'
import database from '@config/database'

Client('db', () => ({
  featureFlags: database.featureFlags,
}))
