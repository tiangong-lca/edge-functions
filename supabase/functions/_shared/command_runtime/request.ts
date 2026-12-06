import { commandError } from './http.ts';

export type JsonBodyResult = { ok: true; value: unknown } | { ok: false; response: Response };

function payloadTooLargeError(maxBytes: number): JsonBodyResult {
  return {
    ok: false,
    response: commandError(
      'PAYLOAD_TOO_LARGE',
      `Request body exceeds the ${maxBytes}-byte limit`,
      413,
    ),
  };
}

export async function readJsonBody(req: Request): Promise<JsonBodyResult> {
  try {
    return {
      ok: true,
      value: await req.json(),
    };
  } catch (_error) {
    return {
      ok: false,
      response: commandError('INVALID_PAYLOAD', 'Request body must be valid JSON', 400),
    };
  }
}

export async function readBoundedJsonBody(req: Request, maxBytes: number): Promise<JsonBodyResult> {
  const contentLength = req.headers.get('content-length');
  if (contentLength !== null) {
    const trimmed = contentLength.trim();
    if (/^\d+$/u.test(trimmed) && Number(trimmed) > maxBytes) {
      await req.body?.cancel().catch(() => undefined);
      return payloadTooLargeError(maxBytes);
    }
  }

  if (!req.body) {
    return {
      ok: false,
      response: commandError('INVALID_PAYLOAD', 'Request body must be valid JSON', 400),
    };
  }

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return payloadTooLargeError(maxBytes);
      }
      chunks.push(value);
    }
  } catch (_error) {
    return {
      ok: false,
      response: commandError('INVALID_PAYLOAD', 'Request body could not be read', 400),
    };
  } finally {
    reader.releaseLock();
  }

  const raw = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    raw.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(raw);
    return {
      ok: true,
      value: JSON.parse(decoded),
    };
  } catch (_error) {
    return {
      ok: false,
      response: commandError('INVALID_PAYLOAD', 'Request body must be valid JSON', 400),
    };
  }
}
