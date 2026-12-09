/* eslint-disable */
// @ts-ignore
import { Module } from '@kerith/core';
Module('users', { imports: ['orders'], exports: ['UserService'] });
export { UserService } from './users.service.js';
