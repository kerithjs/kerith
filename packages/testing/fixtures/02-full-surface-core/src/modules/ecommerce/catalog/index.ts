import { Module } from '@kerith/core';

Module('catalog', {
  imports: [],
  shared: ['@shared'],
  exports: ['ProductsService']
});

export { ProductsService } from './submodules/products/products.service.js';
