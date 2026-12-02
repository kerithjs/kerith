import { Client } from '@kerith/identifiers'

const target = '@config/b'
Client('a', async () => (await import(target)).default, { timeout: 100 })
