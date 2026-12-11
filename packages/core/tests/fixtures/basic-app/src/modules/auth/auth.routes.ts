import express from 'express';
import { Controller } from '@kerith/core';
import { AuthService } from './auth.service.js';

Controller('/auth');

const router = express.Router();
router.post('/login', (req, res) => {
  res.json({ token: AuthService.login() });
});

export default router;
