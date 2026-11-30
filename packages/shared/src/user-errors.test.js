import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createErrorReporter, NETWORK_MESSAGE, TIMEOUT_MESSAGE } from './user-errors.js';

function reporter() {
  const sent = [];
  const { errorText, report } = createErrorReporter({
    app: 'pos',
    endpoint: 'https://api.example/api/v1/client-errors',
    send: async (url, init) => { sent.push({ url, body: JSON.parse(init.body) }); },
  });
  return { errorText, report, sent };
}

test('messages written for people are shown as they are', () => {
  const { errorText, sent } = reporter();
  assert.equal(errorText(new Error('Enter a product name')), 'Enter a product name');
  class ApiError extends Error {}
  assert.equal(errorText(new ApiError('This record already exists. Error ID: E-1A2B3C4D')), 'This record already exists. Error ID: E-1A2B3C4D');
  assert.equal(sent.length, 0);
});

test('an empty message falls back to the screen wording', () => {
  const { errorText } = reporter();
  assert.equal(errorText(new Error(''), 'Could not add the customer'), 'Could not add the customer');
});

test('a crash shows the screen wording with an error ID and reports the full error', () => {
  const { errorText, sent } = reporter();
  const crash = new TypeError("Cannot read properties of undefined (reading 'map')");
  const shown = errorText(crash, 'Could not load customer');
  const match = shown.match(/^Could not load customer\. If it keeps happening, contact support with error ID (C-[0-9A-F]{8})$/);
  assert.ok(match, shown);
  assert.ok(!shown.includes('Cannot read'));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.error_id, match[1]);
  assert.equal(sent[0].body.app, 'pos');
  assert.equal(sent[0].body.name, 'TypeError');
  assert.equal(sent[0].body.message, "Cannot read properties of undefined (reading 'map')");
  assert.ok(sent[0].body.stack.includes('TypeError'));
});

test('without screen wording, a generic message is used', () => {
  const { errorText } = reporter();
  assert.match(errorText(new ReferenceError('x is not defined')), /^Something went wrong\. Please try again\. If it keeps happening, contact support with error ID C-[0-9A-F]{8}$/);
  assert.match(errorText('plain string thrown'), /error ID C-/);
});

test('connection problems get a plain message and are not reported', () => {
  const { errorText, sent } = reporter();
  assert.equal(errorText(new TypeError('Failed to fetch')), NETWORK_MESSAGE);
  assert.equal(errorText(new TypeError('NetworkError when attempting to fetch resource.')), NETWORK_MESSAGE);
  assert.equal(errorText(new DOMException('signal timed out', 'TimeoutError')), TIMEOUT_MESSAGE);
  assert.equal(sent.length, 0);
});

test('browser errors are masked', () => {
  const { errorText } = reporter();
  const shown = errorText(new DOMException('The quota has been exceeded.', 'QuotaExceededError'), 'Could not save');
  assert.match(shown, /^Could not save\. If it keeps happening/);
});

test('at most ten reports are sent from one page', () => {
  const { errorText, sent } = reporter();
  for (let i = 0; i < 15; i += 1) errorText(new TypeError(`crash ${i}`));
  assert.equal(sent.length, 10);
});

test('a failing report never breaks the page', () => {
  const { errorText } = createErrorReporter({ app: 'pos', endpoint: '/x', send: () => { throw new Error('offline'); } });
  assert.match(errorText(new TypeError('boom')), /error ID C-/);
});
