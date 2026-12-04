import { Config } from '@kerith/identifiers'

Config('database', () => ({
  featureFlags: {
    v2: 'enabled',
  },
}))
