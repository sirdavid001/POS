import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isQuickposEmail, isQuickposUrl, quickposUrl } from './urls.js';

test('only quickpos.com.ng and its subdomains count as QuickPOS addresses', () => {
  assert.equal(isQuickposUrl('https://quickpos.com.ng/account#billing'), true);
  assert.equal(isQuickposUrl('https://downloads.quickpos.com.ng/latest.json'), true);
  assert.equal(isQuickposUrl('https://downloads.quickpos.old.example/latest.json'), false);
  assert.equal(isQuickposUrl('https://quickpos.old.example/account'), false);
  assert.equal(isQuickposUrl('https://quickpos-preview.example'), false);
  assert.equal(isQuickposUrl('https://quickpos.com.ng.evil.example/x'), false);
  assert.equal(isQuickposUrl('http://quickpos.com.ng/account'), false);
  assert.equal(isQuickposUrl('not a url'), false);
});

test('local addresses are allowed only when asked for', () => {
  assert.equal(isQuickposUrl('http://localhost:5173/#/login'), false);
  assert.equal(isQuickposUrl('http://localhost:5173/#/login', { allowLocal: true }), true);
});

test('a setting on another domain falls back to the main-domain default', () => {
  const fallback = 'https://quickpos.com.ng/account#billing';
  assert.equal(quickposUrl('https://quickpos.old.example/account#billing', fallback), fallback);
  assert.equal(quickposUrl('', fallback), fallback);
  assert.equal(quickposUrl(' https://quickpos.com.ng/account#billing ', fallback), 'https://quickpos.com.ng/account#billing');
});

test('email addresses are checked by their domain', () => {
  assert.equal(isQuickposEmail('QuickPOS <billing@quickpos.com.ng>'), true);
  assert.equal(isQuickposEmail('support@quickpos.com.ng'), true);
  assert.equal(isQuickposEmail('QuickPOS <billing@quickpos.old.example>'), false);
  assert.equal(isQuickposEmail('owner@gmail.com'), false);
});
