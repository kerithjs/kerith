import { Module, Domain, Service, Repository, Schema } from '@kerith/core';

// Sin archivo generado (.kerith/types/modules.d.ts), cualquier string compila
Module('anything', {
  imports: ['other-module', '@any-domain'],
  exports: ['Anything', 'AnyType'],
  shared: ['@shared'],
});

Domain('any-domain', {
  exports: ['Anything'],
});

Service('AnyService', { module: 'anything', domain: 'any-domain' });
Repository('AnyRepo', { module: 'anything', domain: 'any-domain', source: 'custom-source' });
Schema('AnySchema', { module: 'anything', domain: 'any-domain', library: 'custom-lib' });
