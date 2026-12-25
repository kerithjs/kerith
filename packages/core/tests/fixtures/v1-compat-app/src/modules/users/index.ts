import { Module } from '@kerith/core'

Module('users', {
  imports: ['auth'],
  exports: ['UserService'],
})
export { UserService } from './users.service.js';
