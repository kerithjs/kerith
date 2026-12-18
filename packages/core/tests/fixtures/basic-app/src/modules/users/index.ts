import { Module } from '@kerith/core';
Module('users', { imports: ['notifications'], exports: ['UsersService'] });
export { UsersService } from './users.service.js';
