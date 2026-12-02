import { Client } from '@kerith/identifiers'

Client(
  'required',
  () => {
    throw new Error('Required database client failed to initialize.')
  },
  { required: true },
)
