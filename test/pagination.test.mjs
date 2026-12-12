import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(new URL('../index.js', import.meta.url), 'utf8');
const worker = (await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))).default;

test('list pages cross KV batches and ignore legacy counts', async () => {
  const names = ['__total_count', 'admin', ...Array.from({ length: 132 }, (_, i) => 'p' + i)];
  const env = {
    PASSWORD: 'test-only',
    KV_BINDING: {
      async list({ cursor }) {
        const start = Number(cursor || 0);
        const end = start + 17;
        return { keys: names.slice(start, end).map(name => ({ name })),
          list_complete: end >= names.length, cursor: end < names.length ? String(end) : undefined };
      },
      async get(path) { return path === '__total_count' ? 999 : { name: path }; }
    }
  };
  const get = query => worker.fetch(new Request('https://local.test/api/mappings?' + query, {
    headers: { cookie: 'token=test-only' }
  }), env);
  for (const page of [1, 2, 11, 14, 15]) {
    const result = await (await get('page=' + page)).json();
    assert.equal(result.total, 132);
    assert.equal(result.totalPages, 14);
    assert.deepEqual(Object.keys(result.mappings), names.slice(2 + (page - 1) * 10, 2 + page * 10));
  }
  const log = console.error;
  try {
    console.error = () => {};
    for (const q of ['page=-1', 'pageSize=0', 'pageSize=101', 'page=abc']) {
      assert.equal((await get(q)).status, 400);
    }
  } finally { console.error = log; }
});
