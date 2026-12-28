import { Module } from '@kerith/core';

Module('orders', {
  imports: ['users'],
  exports: ['OrderService', 'OrderId'],
});

export type OrderId = string;

export class OrderService {
  getOrder(id: OrderId): { id: OrderId } {
    return { id };
  }
}
