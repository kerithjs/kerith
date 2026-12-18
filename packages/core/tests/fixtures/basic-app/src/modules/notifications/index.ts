import { Module } from '@kerith/core';
Module('notifications', { exports: ['notify'] });
export { notify } from './notifications.service.js';
