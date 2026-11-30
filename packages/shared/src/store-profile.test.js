import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  currencyLabel,
  isStoreLogo,
  isStoreProfileComplete,
  missingStoreDetails,
  storeProfileMessage,
} from './store-profile.js';

const LOGO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const complete = {
  name: 'Mama Nkechi Supermarket',
  logo_url: LOGO,
  email: 'hello@mamankechi.example',
  phone: '+234 803 000 0000',
  address: 'Admiralty Way, Lekki, Lagos',
  currency: 'NGN',
  receipt_header: 'Welcome',
  receipt_footer: 'Thank you',
};

test('a store with every detail is complete', () => {
  assert.equal(isStoreProfileComplete(complete), true);
  assert.deepEqual(missingStoreDetails(complete), []);
});

test('every detail is required, in form order', () => {
  assert.deepEqual(missingStoreDetails({}).map(({ field }) => field), [
    'name', 'logo_url', 'email', 'phone', 'address', 'currency', 'receipt_header', 'receipt_footer',
  ]);
});

test('only Naira or US Dollar is accepted', () => {
  assert.equal(isStoreProfileComplete({ ...complete, currency: 'USD' }), true);
  assert.equal(isStoreProfileComplete({ ...complete, currency: 'GBP' }), false);
  assert.equal(currencyLabel('NGN'), '₦ Nigerian Naira (NGN)');
  assert.equal(currencyLabel('USD'), '$ US Dollar (USD)');
});

test('blank or placeholder values do not count', () => {
  const missing = missingStoreDetails({ ...complete, phone: '12', email: 'not-an-email', address: '  ' });
  assert.deepEqual(missing.map(({ field }) => field), ['email', 'phone', 'address']);
});

test('logos must be a small PNG, JPG or WebP image, or an https link', () => {
  assert.equal(isStoreLogo(LOGO), true);
  assert.equal(isStoreLogo('https://cdn.example/logo.png'), true);
  assert.equal(isStoreLogo('http://cdn.example/logo.png'), false);
  assert.equal(isStoreLogo('data:image/gif;base64,R0lGODlh'), false);
  assert.equal(isStoreLogo(`data:image/png;base64,${'A'.repeat(300001)}`), false);
});

test('ID cards only need the details they print', () => {
  const store = { ...complete, receipt_header: '', currency: '' };
  assert.deepEqual(missingStoreDetails(store, { forIdCard: true }), []);
  assert.deepEqual(missingStoreDetails({ ...store, logo_url: '' }, { forIdCard: true }).map(({ field }) => field), ['logo_url']);
});

test('the message names what is missing', () => {
  assert.equal(
    storeProfileMessage(missingStoreDetails({ ...complete, logo_url: '', address: '' })),
    'Complete your store settings to activate QuickPOS. Add your store logo and store address.'
  );
  assert.equal(storeProfileMessage([]), '');
});
