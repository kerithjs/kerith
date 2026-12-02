import { Client } from '@kerith/identifiers'
import config from '@config/a'

Client('b', () => ({ config }))
