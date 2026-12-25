import { defineConfig } from '@kerith/app'

export default defineConfig({
  origin: 'src',
  prefix: "",
  aliases: {
    '@infra': './src/infrastructure',
  },
})
