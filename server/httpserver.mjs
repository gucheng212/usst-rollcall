import { HttpError } from './httpx.mjs';

export { HttpError };

/** 读取 JSON 请求体（限制 1MB，避免被灌爆） */
export async function jsonBody(req, limit = 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError('请求体过大', { status: 413 });
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError('请求体不是合法 JSON', { status: 400 });
  }
}

/** 把任意值收敛成合法的 HTTP 状态码，避免 writeHead 抛 ERR_HTTP_INVALID_STATUS_CODE */
export function safeStatus(status, fallback = 500) {
  const n = Number(status);
  return Number.isInteger(n) && n >= 100 && n <= 599 ? n : fallback;
}

export function sendJson(res, status, payload) {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(payload);
  res.writeHead(safeStatus(status), {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

export function sendText(res, status, text) {
  if (res.writableEnded || res.destroyed) return;
  res.writeHead(safeStatus(status), {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(text);
}
