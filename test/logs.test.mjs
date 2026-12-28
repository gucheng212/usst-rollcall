import test from 'node:test';
import assert from 'node:assert/strict';

import { createServer } from '../server/app.mjs';
import { readLogFile, recentLogs } from '../server/logger.mjs';
import { safeStatus } from '../server/httpserver.mjs';

/* 日志页曾经整个 500：app.mjs 里把同步的 readLogFile 当成 Promise 用（.catch 不存在）。
   下面既测日志读取本身，也真的起一个服务打 /api/logs，防止再回归。 */

test('readLogFile 返回数组，文件不存在也不抛错', () => {
  const items = readLogFile(20);
  assert.ok(Array.isArray(items));
  for (const item of items) {
    assert.equal(typeof item.level, 'string');
    assert.equal(typeof item.message, 'string');
  }
});

test('readLogFile 不返回 Promise（调用方不要再 .catch）', () => {
  const result = readLogFile(5);
  assert.equal(typeof result?.then, 'undefined');
});

test('recentLogs 的条数不超过上限', () => {
  assert.ok(recentLogs(10).length <= 10);
  assert.ok(Array.isArray(recentLogs(0)));
});

test('safeStatus 把非法状态码收敛成 100~599', () => {
  assert.equal(safeStatus(200), 200);
  assert.equal(safeStatus(404), 404);
  assert.equal(safeStatus(0), 500); // HttpError 默认 status=0，直接写会抛 ERR_HTTP_INVALID_STATUS_CODE
  assert.equal(safeStatus(99), 500);
  assert.equal(safeStatus(600), 500);
  assert.equal(safeStatus('200'), 200);
  assert.equal(safeStatus(undefined), 500);
  assert.equal(safeStatus(NaN), 500);
  assert.equal(safeStatus(0, 502), 502);
});

test('GET /api/logs 返回 200，items 是日志数组', async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/logs?limit=5`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(Array.isArray(body.items));
    assert.ok(Array.isArray(body.file));
    for (const item of body.items) {
      assert.equal(typeof item.ts, 'string');
      assert.equal(typeof item.level, 'string');
      assert.equal(typeof item.message, 'string');
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('GET /api/logs 的 limit 参数异常时不报错', async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    for (const limit of ['abc', '-1', '0', '99999']) {
      const res = await fetch(`http://127.0.0.1:${port}/api/logs?limit=${limit}`);
      assert.equal(res.status, 200, `limit=${limit}`);
      const body = await res.json();
      assert.ok(Array.isArray(body.items));
      assert.ok(body.items.length <= 1000);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
