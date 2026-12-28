import { Domain } from '@kerith/core';

Domain('billing', { exports: ['OrderService', 'OrderId'] });

export { OrderService } from './orders/index.js';
export type { OrderId } from './orders/index.js';
