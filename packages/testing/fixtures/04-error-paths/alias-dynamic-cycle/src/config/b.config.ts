import { Config } from '@kerith/identifiers'

const target = '@client/a'
Config('b', async () => (await import(target)).default, { timeout: 100 })
