import { Module } from '@kerith/core'

Module('invoices', {
  exports: ['InvoiceService'],
})
export { InvoiceService } from './invoices.service.js';
