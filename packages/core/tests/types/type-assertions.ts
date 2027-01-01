import { Module, Domain, Service, Repository, Schema } from '@kerith/core';
import type { OrderService as FacadeOrderService, OrderId as FacadeOrderId } from '@billing';
import type { OrderService as ModuleOrderService, OrderId as ModuleOrderId } from '@modules/orders';

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;

// ─── Error cases (@ts-expect-error) ──────────────────────────────────────────

// 1. Import inexistente
// @ts-expect-error -- 'nonexistent' is not a known module in KerithModules
Module('orders', { imports: ['nonexistent'] });

// 2. Export mal escrito
// @ts-expect-error -- 'OrderServcie' is misspelled and not exported by 'orders'
Module('orders', { exports: ['OrderServcie'] });

// 3. Export de otro módulo
// @ts-expect-error -- 'UserService' belongs to 'users', not 'orders'
Module('orders', { exports: ['UserService'] });

// 4. Fachada inexistente
// @ts-expect-error -- '@nonexistent' is not a known domain in KerithDomains
Module('users', { imports: ['@nonexistent'] });

// 5. shared: ['@shared/x']
// @ts-expect-error -- subpath '@shared/x' is not allowed in shared[]
Module('users', { shared: ['@shared/x'] });

// ─── Valid cases ─────────────────────────────────────────────────────────────

// Exports solo de tipo
Module('orders', { exports: ['OrderId'] });

// Módulo sin exports (never)
Module('health');
Module('health', { imports: ['users'], shared: ['@shared'] });

// Módulo nuevo sin regenerar
Module('payments', { imports: ['users', '@billing'], exports: ['AnythingNew'] });

// Dominio válido y dominio nuevo sin regenerar
Domain('billing', { exports: ['OrderService', 'OrderId'] });
Domain('shipping', { exports: ['TrackingService'] });

// Service, Repository, Schema con nombres generados
Service('OrderHelper', { module: 'orders', domain: 'billing' });
Repository('OrderRepo', { module: 'orders', domain: 'billing', source: 'database' });
Schema('OrderSchema', { module: 'orders', domain: 'billing', library: 'zod' });

// Identidad de tipo importado desde @<dominio> vs módulo de origen (E3-3)
const _sameService: Equal<FacadeOrderService, ModuleOrderService> = true;
const _sameId: Equal<FacadeOrderId, ModuleOrderId> = true;
void _sameService;
void _sameId;
