// Staging runs with the live server's mail settings: it must never write to the admin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ownData } from './lib.mjs';

ownData({ SMTP_URL: 'smtp://127.0.0.1:1', MAIL_FROM: 'news@example.org', ADMIN_EMAILS: 'admin@example.org' });
const { mailsAdmins } = await import('../../server/auth.js');
test('no emails to the admin with NO_EXTERNAL', () => assert.equal(mailsAdmins(), false));
