import { Client } from '@kerith/identifiers'

Client('slow', () => new Promise(() => {}), { timeout: 50 })
