import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apiBaseUrl, ALLOW_PRODUCTION } from './api-base.js';

// No network: the guard alone, with the environment passed in.

test('an unset or empty VECTROS_API_BASE_URL stops the suite, with no fallback', () => {
  for (const env of [{}, { VECTROS_API_BASE_URL: '' }, { VECTROS_API_BASE_URL: '   ' }]) {
    assert.throws(() => apiBaseUrl(env), /set VECTROS_API_BASE_URL to the Vectros API this suite should run against/);
  }
});

test('the production API is refused without the explicit flag', () => {
  for (const url of ['https://api.vectros.ai', 'https://api.vectros.ai/', 'https://API.vectros.ai', 'https://api.vectros.ai.:443/']) {
    assert.throws(() => apiBaseUrl({ VECTROS_API_BASE_URL: url }), /is the production API/, url);
    assert.throws(() => apiBaseUrl({ VECTROS_API_BASE_URL: url, [ALLOW_PRODUCTION]: 'true' }), /is the production API/, `${url} with a flag that is not 1`);
  }
});

test('the production API passes the guard when the run says so', () => {
  assert.equal(apiBaseUrl({ VECTROS_API_BASE_URL: 'https://api.vectros.ai/', [ALLOW_PRODUCTION]: '1' }), 'https://api.vectros.ai');
});

test('any other API passes, trailing slashes trimmed; a value that is not a URL is refused', () => {
  assert.equal(apiBaseUrl({ VECTROS_API_BASE_URL: 'https://api.example.test//' }), 'https://api.example.test');
  assert.throws(() => apiBaseUrl({ VECTROS_API_BASE_URL: 'api.example.test' }), /is not a URL/);
});
