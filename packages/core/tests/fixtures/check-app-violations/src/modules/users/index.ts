/* eslint-disable */
// @ts-ignore
import { Module } from '@kerith/core';
Module('users', { imports: ['orders'] });
export { UserService } from './users.service.js';
export { UserRepository } from './users.repository.js';
