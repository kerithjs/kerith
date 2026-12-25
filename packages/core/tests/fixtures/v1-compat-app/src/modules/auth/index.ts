import { Module } from '@kerith/core'

Module('auth', {
  exports: ['AuthService'],
})
export { AuthService } from './auth.service.js';
