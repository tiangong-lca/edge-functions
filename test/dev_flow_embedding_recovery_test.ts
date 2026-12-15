import { assert, assertEquals, assertRejects } from 'jsr:@std/assert';
import {
  canonicalFlowRecoveryJson,
  createDevFlowEmbeddingRecovery,
  flowRecoveryConfig,
  flowRecoveryEntryHash,
  flowRecoveryLeaf,
  flowRecoveryNode,
  flowRecoverySha256,
  verifyFlowRecoveryMembership,
  type FlowEntry,
  type FlowMode,
  type FlowRecoveryConfig,
  type FlowRecoveryDependencies,
  type FlowRecoveryTransaction,
  type FlowVector,
} from '../supabase/functions/_shared/dev_flow_embedding_recovery.ts';
import { DEV44_PROJECT_REF } from '../supabase/functions/_shared/dev_process_embedding_recovery.ts';
import { AuthMethod } from '../supabase/functions/_shared/auth.ts';

const now = Date.parse('2026-12-15T00:00:00Z');
const at = '2026-12-14T23:00:00.123456+00:00';
const service = 's'.repeat(43),
  guard = 'g'.repeat(43),
  input = 'Synthetic public Flow input';
async function entry(index = 1): Promise<FlowEntry> {
  return {
    id: `00000000-0000-0000-0000-${String(index).padStart(12, '0')}`,
    version: '01.00.000',
    rowXmin: '123',
    modifiedAt: at,
    embeddingFtAt: null,
    bodySha256: 'a'.repeat(64),
    ownerSha256: 'b'.repeat(64),
    inputSha256: await flowRecoverySha256(input),
    inputBytes: new TextEncoder().encode(input).length,
    searchSha256: null,
    ruleVerification: null,
    scopeSha256: 'c'.repeat(64),
    messages: [
      {
        messageId: String(1000 + index),
        rowXmin: '124',
        messageSha256: 'd'.repeat(64),
        visibleAt: at,
        readCount: 0,
      },
    ],
    failure: null,
  };
}
async function fixture() {
  const original = await entry();
  const config: FlowRecoveryConfig = {
    schema: 'dev-flow-embedding-recovery.config.v1',
    enabled: true,
    projectRef: DEV44_PROJECT_REF,
    issuedAt: new Date(now - 60000).toISOString(),
    expiresAt: new Date(now + 3600000).toISOString(),
    stage: 'pilot',
    manifestRoot: await flowRecoveryLeaf(original),
    entryCount: 1,
  };
  const env: Record<string, string> = {
    SUPABASE_URL: `https://${DEV44_PROJECT_REF}.supabase.co`,
    DEV_FLOW_SERVICE_API_KEY: service,
    DEV_FLOW_RECOVERY_GUARD: guard,
  };
  let stored: FlowVector | null = null,
    inference = 0,
    writes = 0,
    transactions = 0;
  const reads: Array<{ id: string; mode: FlowMode }> = [];
  const vectors = new Map<string, FlowVector>();
  const tx: FlowRecoveryTransaction = {
    read(e, mode) {
      reads.push({ id: e.id, mode });
      return Promise.resolve({ input, vector: vectors.get(e.id) ?? stored });
    },
    write(_e, values) {
      writes++;
      assertEquals(values.length, 1024);
      stored = { dimensions: 1024, sha256: 'e'.repeat(64), at };
      return Promise.resolve(stored);
    },
  };
  const deps: FlowRecoveryDependencies = {
    env: (name) => (name === 'DEV_FLOW_RECOVERY_CONFIG' ? JSON.stringify(config) : env[name]),
    now: () => now,
    authenticate: (_req, options) => {
      assertEquals(options?.serviceApiKey, service);
      assertEquals(options?.allowedMethods, [AuthMethod.SERVICE_API_KEY]);
      return Promise.resolve({ isAuthenticated: true });
    },
    database: () => ({
      async transaction(work) {
        transactions++;
        const before = stored;
        try {
          return await work(tx);
        } catch (error) {
          stored = before;
          throw error;
        }
      },
    }),
    infer: (_input, signal) => {
      inference++;
      assertEquals(_input, input);
      assert(!signal.aborted);
      return Promise.resolve(Array(1024).fill(0.25));
    },
  };
  const request = (updates: Record<string, unknown> = {}, headers = {}) =>
    new Request('http://localhost/functions/v1/dev_flow_embedding_recovery', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        apikey: service,
        'x-dev-flow-recovery-guard': guard,
        ...headers,
      },
      body: JSON.stringify({
        schema: 'dev-flow-embedding-recovery.request.v1',
        operationId: 'synthetic-operation-0001',
        manifestRoot: config.manifestRoot,
        mode: 'recover',
        entry: original,
        proof: { index: 0, siblings: [] },
        ...updates,
      }),
    });
  return {
    original,
    config,
    env,
    tx,
    deps,
    vectors,
    request,
    handler: () => createDevFlowEmbeddingRecovery(deps),
    stats: () => ({ inference, writes, transactions, stored, reads }),
  };
}

Deno.test('flow recovery is disabled by default and fixed to Dev', async () => {
  for (const change of [
    'missing',
    'false',
    'wrong-project',
    'expired',
    'long-lived',
    'future',
    'expanded-pilot',
    'missing-pilot',
    'unknown-config',
  ]) {
    const f = await fixture();
    if (change === 'missing') delete f.env.DEV_FLOW_SERVICE_API_KEY;
    if (change === 'false') Object.assign(f.config, { enabled: false });
    if (change === 'wrong-project') f.env.SUPABASE_URL = 'https://qgzvkongdjqiiamzbbts.supabase.co';
    if (change === 'expired') f.config.expiresAt = new Date(now).toISOString();
    if (change === 'long-lived') f.config.expiresAt = new Date(now + 86400000).toISOString();
    if (change === 'future') f.config.issuedAt = new Date(now + 1).toISOString();
    if (change === 'expanded-pilot') f.config.entryCount = 2;
    if (change === 'missing-pilot') f.config.stage = 'remaining';
    if (change === 'unknown-config') Object.assign(f.config, { allowProduction: true });
    assertEquals((await f.handler()(f.request())).status, 503, change);
    assertEquals(f.stats().transactions, 0, change);
  }
  await assertRejects(() => flowRecoveryConfig(() => undefined, now));
});
Deno.test(
  'flow recovery requires independent dedicated service authentication and guard',
  async () => {
    const f = await fixture();
    assertEquals(
      (await f.handler()(f.request({}, { 'x-dev-flow-recovery-guard': 'wrong' }))).status,
      401,
    );
    f.env.DEV_FLOW_RECOVERY_GUARD = service;
    assertEquals((await f.handler()(f.request())).status, 503);
    f.env.DEV_FLOW_RECOVERY_GUARD = guard;
    f.deps.authenticate = () => Promise.resolve({ isAuthenticated: false });
    assertEquals((await f.handler()(f.request())).status, 401);
    assertEquals(f.stats().transactions, 0);
  },
);
Deno.test(
  'flow recovery binds every leaf field and strict membership shape before DB',
  async () => {
    const f = await fixture();
    for (const updates of [
      { entry: { ...f.original, scopeSha256: 'f'.repeat(64) } },
      { entry: { ...f.original, id: '00000000-0000-0000-0000-000000000002' } },
      { proof: { index: 1, siblings: [] } },
      { proof: { index: 0, siblings: ['f'.repeat(64)] } },
      { manifestRoot: 'f'.repeat(64) },
      { table: 'processes' },
      { entry: { ...f.original, scopeClear: true } },
      { entry: { ...f.original, messages: [{ ...f.original.messages[0], readCount: 1 }] } },
    ]) {
      assert((await f.handler()(f.request(updates))).status >= 400);
      assertEquals(f.stats().transactions, 0);
    }
  },
);
Deno.test('flow Merkle proofs bind odd padding, index and exact tree length', async () => {
  const entries = await Promise.all([entry(1), entry(2), entry(3)]);
  const [a, b, c] = await Promise.all(entries.map(flowRecoveryLeaf));
  const ab = await flowRecoveryNode(a, b),
    cc = await flowRecoveryNode(c, c),
    root = await flowRecoveryNode(ab, cc);
  await verifyFlowRecoveryMembership(entries[2], { index: 2, siblings: [c, ab] }, 3, root);
  await assertRejects(() =>
    verifyFlowRecoveryMembership(entries[2], { index: 2, siblings: [b, ab] }, 3, root),
  );
  await assertRejects(() =>
    verifyFlowRecoveryMembership(entries[2], { index: 3, siblings: [c, ab] }, 3, root),
  );
  await assertRejects(() =>
    verifyFlowRecoveryMembership(entries[2], { index: 2, siblings: [c] }, 3, root),
  );
});
Deno.test(
  'flow recovery commits a signed success receipt and observes later without inference',
  async () => {
    const f = await fixture(),
      response = await f.handler()(f.request());
    assertEquals(response.status, 200);
    const result = await response.json();
    assertEquals(result.wrote, true);
    assertEquals(result.status, 'recovered');
    const { signature: signed, receiptSha256, ...receipt } = result;
    assertEquals(receiptSha256, await flowRecoverySha256(canonicalFlowRecoveryJson(receipt)));
    assertEquals(signed.length, 64);
    assertEquals(result.entrySha256, await flowRecoveryEntryHash(f.original));
    assertEquals(f.stats().inference, 1);
    assertEquals(f.stats().writes, 1);
    const observed = await (await f.handler()(f.request({ mode: 'readback' }))).json();
    assertEquals(observed.status, 'already_present');
    assertEquals(observed.wrote, false);
    assertEquals(observed.signature, undefined);
    assertEquals(f.stats().inference, 1);
    assert(!JSON.stringify(result).includes(input));
    assert(!JSON.stringify(result).includes(service));
    assert(!JSON.stringify(result).includes('0.25'));
  },
);
Deno.test('flow readback of an unrecovered row never calls inference or write', async () => {
  const f = await fixture(),
    response = await f.handler()(f.request({ mode: 'readback' }));
  assertEquals(response.status, 200);
  assertEquals((await response.json()).status, 'not_recovered');
  assertEquals(f.stats().inference, 0);
  assertEquals(f.stats().writes, 0);
  assertEquals(f.stats().reads[0].mode, 'readback');
});
Deno.test('flow recovery refuses input drift and malformed or empty vectors', async () => {
  for (const issue of ['drift', 'short', 'zero', 'nan', 'infinity', 'string', 'write']) {
    const f = await fixture();
    if (issue === 'drift')
      f.tx.read = () => Promise.resolve({ input: 'changed input', vector: null });
    else if (issue === 'write')
      f.tx.write = () => Promise.reject(new Error('synthetic ACK failure'));
    else
      f.deps.infer = () =>
        Promise.resolve(
          issue === 'short'
            ? [1]
            : (Array(1024).fill(
                issue === 'zero'
                  ? 0
                  : issue === 'nan'
                    ? NaN
                    : issue === 'infinity'
                      ? Infinity
                      : '0.25',
              ) as number[]),
        );
    const response = await f.handler()(f.request());
    assert(response.status >= 400, issue);
    assertEquals(f.stats().stored, null, issue);
    if (issue !== 'write') assertEquals(f.stats().writes, 0, issue);
  }
});
Deno.test(
  'remaining Flow recovery checks signed pilot and actual DB input/vector before inference',
  async () => {
    const f = await fixture(),
      success = await (await f.handler()(f.request())).json();
    const { receiptSha256, signature, ...receipt } = success;
    const next = await entry(2);
    f.config.stage = 'remaining';
    f.config.entryCount = 1;
    f.config.manifestRoot = await flowRecoveryLeaf(next);
    f.config.pilot = { entry: f.original, receipt, receiptSha256, signature };
    f.vectors.set(f.original.id, receipt.vector);
    f.tx.read = (e, mode) => {
      f.stats().reads.push({ id: e.id, mode });
      return Promise.resolve({
        input,
        vector: e.id === f.original.id ? f.vectors.get(e.id)! : null,
      });
    };
    const request = () => f.request({ entry: next });
    f.config.pilot.signature = '0'.repeat(64);
    assertEquals((await f.handler()(request())).status, 403);
    f.config.pilot.signature = signature;
    f.vectors.set(f.original.id, { ...receipt.vector, sha256: '0'.repeat(64) });
    assertEquals((await f.handler()(request())).status, 409);
    f.vectors.set(f.original.id, receipt.vector);
    const response = await f.handler()(request());
    assertEquals(response.status, 200);
    assertEquals((await response.json()).status, 'recovered');
    assertEquals(f.stats().inference, 2);
  },
);
Deno.test('flow deadline cancels inference and refuses late writes', async () => {
  const f = await fixture();
  f.deps.deadlineMs = 5;
  let cancelled = false;
  f.deps.infer = (_text, signal) =>
    new Promise((_resolve, reject) =>
      signal.addEventListener(
        'abort',
        () => {
          cancelled = true;
          reject(new Error('cancelled'));
        },
        { once: true },
      ),
    );
  const response = await f.handler()(f.request());
  assertEquals(response.status, 504);
  assert(cancelled);
  assertEquals(f.stats().writes, 0);
});

Deno.test('flow vectors must remain finite and nonzero in PostgreSQL float32 storage', async () => {
  for (const kind of ['sparse', 'overflow', 'underflow']) {
    const f = await fixture();
    const values = Array(1024);
    if (kind === 'sparse') values[0] = 1;
    else values.fill(kind === 'overflow' ? 1e40 : 1e-46);
    f.deps.infer = () => Promise.resolve(values);
    assertEquals((await f.handler()(f.request())).status, 502);
    assertEquals(f.stats().writes, 0);
  }
});

Deno.test('flow pilot requires exactly one fresh message without a failure', async () => {
  for (const kind of ['double', 'failure', 'duplicate', 'claimed', 'too-many']) {
    const f = await fixture(),
      candidate = structuredClone(f.original);
    if (['double', 'duplicate', 'too-many'].includes(kind))
      candidate.messages.push({
        ...candidate.messages[0],
        messageId: kind === 'duplicate' ? candidate.messages[0].messageId : '1002',
      });
    if (kind === 'too-many')
      candidate.messages.push({ ...candidate.messages[0], messageId: '1003' });
    if (kind === 'claimed') Object.assign(candidate.messages[0], { readCount: 1 });
    if (kind === 'failure') {
      candidate.messages = [];
      candidate.failure = {
        failureId: '2001',
        messageId: '1001',
        messageSha256: 'd'.repeat(64),
        failedAt: at,
        readCount: 25,
        reason: 'read_ct reached retry cap 25',
      };
    }
    f.config.manifestRoot = await flowRecoveryLeaf(candidate);
    assert((await f.handler()(f.request({ entry: candidate }))).status >= 400, kind);
    assertEquals(f.stats().transactions, 0, kind);
  }
});

Deno.test('flow wrong methods, media types and oversized requests fail before DB', async () => {
  const f = await fixture();
  assertEquals((await f.handler()(new Request('http://localhost'))).status, 405);
  assertEquals((await f.handler()(f.request({}, { 'content-type': 'text/plain' }))).status, 415);
  assertEquals((await f.handler()(f.request({ padding: 'x'.repeat(65536) }))).status, 413);
  assertEquals(f.stats().transactions, 0);
});

Deno.test('flow manifest length is capped before DB', async () => {
  const f = await fixture();
  f.config.entryCount = 49522;
  assertEquals((await f.handler()(f.request())).status, 503);
  assertEquals(f.stats().transactions, 0);
});

Deno.test(
  'flow expiry after inference refuses writes and provider errors stay private',
  async () => {
    const f = await fixture();
    let instant = now;
    f.deps.now = () => instant;
    f.deps.infer = () => {
      instant = Date.parse(f.config.expiresAt);
      return Promise.resolve(Array(1024).fill(1));
    };
    assertEquals((await f.handler()(f.request())).status, 504);
    assertEquals(f.stats().writes, 0);
    const g = await fixture();
    g.deps.infer = () => Promise.reject(new Error(`provider error ${input} ${guard} ${service}`));
    const response = await g.handler()(g.request());
    assertEquals(response.status, 503);
    assertEquals(await response.json(), { error: 'RECOVERY_UNAVAILABLE' });
  },
);

Deno.test('flow request body deadline cancels the stream before database work', async () => {
  const f = await fixture();
  f.deps.deadlineMs = 5;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    cancel() {
      cancelled = true;
    },
  });
  const req = new Request('http://localhost', {
    method: 'POST',
    body,
    headers: {
      'content-type': 'application/json',
      apikey: service,
      'x-dev-flow-recovery-guard': guard,
    },
  });
  assertEquals((await f.handler()(req)).status, 504);
  assert(cancelled);
  assertEquals(f.stats().transactions, 0);
});

Deno.test('cancelling an in-flight database operation drains it before rollback', async () => {
  for (const phase of ['read', 'write']) {
    const f = await fixture();
    const abort = new AbortController();
    const sequence: string[] = [];
    const request = new Request(f.request(), { signal: abort.signal });
    const database = f.deps.database();
    f.deps.database = () => ({
      async transaction(work) {
        try {
          return await database.transaction(work);
        } finally {
          sequence.push('transaction settled');
        }
      },
    });
    async function interrupt() {
      abort.abort();
      await new Promise((resolve) => setTimeout(resolve, 10));
      sequence.push('query settled');
    }
    const { read, write } = f.tx;
    if (phase === 'read')
      f.tx.read = async (...args) => {
        await interrupt();
        return read(...args);
      };
    else
      f.tx.write = async (...args) => {
        await interrupt();
        return write(...args);
      };
    const response = await f.handler()(request);
    assertEquals(response.status, 504);
    assertEquals(sequence, ['query settled', 'transaction settled']);
    assertEquals(f.stats().stored, null);
    assertEquals(f.stats().inference, phase === 'write' ? 1 : 0);
  }
});
