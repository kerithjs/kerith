/* eslint-disable */
// @ts-ignore
import { Module } from '@kerith/core';
Module('orders', { imports: ['users'], exports: ['OrderService'] });
export { OrderService } from './orders.service.js';
