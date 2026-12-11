import express from 'express';
import { createApp } from '@kerith/core';

export const app = express();
app.use(express.json());

export const boot = async () => {
  return await createApp(app);
};
