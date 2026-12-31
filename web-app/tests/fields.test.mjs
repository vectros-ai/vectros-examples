import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('every field the app reads is declared in the blueprint', () => {
  const declared = new Set([...read('blueprint/my-app.blueprint.yaml').matchAll(/fieldId:\s*(\w+)/g)].map((match) => match[1]));
  const code = read('src/listings.ts');
  const used = [...code.matchAll(/text\('(\w+)'\)|payload\?\.(\w+)/g)].map((match) => match[1] ?? match[2]);
  assert.ok(used.length >= 4, 'the fields were found in src/listings.ts');
  for (const field of used) assert.ok(declared.has(field), `src/listings.ts reads '${field}', which the blueprint does not declare`);
});

test('a host that reads public/_headers sends the same headers as Vercel', () => {
  const vercel = JSON.parse(read('vercel.json')).headers.flatMap((rule) => rule.headers.map(({ key, value }) => `${key}: ${value}`));
  const other = read('public/_headers').split('\n').filter((line) => line.startsWith('  ')).map((line) => line.trim());
  assert.deepEqual(other, vercel);
});
