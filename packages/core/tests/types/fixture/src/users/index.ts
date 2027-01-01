import { Module } from '@kerith/core';

Module('users', {
  exports: ['UserService'],
});

export class UserService {
  findById(id: string): { id: string } {
    return { id };
  }
}
