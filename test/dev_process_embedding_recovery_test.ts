import { assert, assertEquals, assertRejects } from 'jsr:@std/assert';
import {
  canonicalRecoveryJson,
  createDevProcessEmbeddingRecovery,
  DEV44_PROJECT_REF,
  type DevRecoveryConfig,
  type DevRecoveryEntry,
  type RecoveryDatabase,
  type RecoverySource,
  type RecoveryTransaction,
  recoveryConfig,
  recoverySha256,
} from '../supabase/functions/_shared/dev_process_embedding_recovery.ts';
import { AuthMethod } from '../supabase/functions/_shared/auth.ts';

const now = Date.parse('2026-12-14T00:00:00Z');
const timestamp = '2026-12-13T23:00:00.123456+00:00';
const service = 's'.repeat(43);
const guard = 'g'.repeat(43);
const input = 'Synthetic process recovery input';

async function fixture() {
  const digest = await recoverySha256(input);
  const entries: DevRecoveryEntry[] = Array.from({ length: 44 }, (_, i) => ({
    failureId: String(100 + i),
    messageId: String(1000 + i),
    id: `00000000-0000-0000-0000-${(i + 1).toString(16).padStart(12, '0')}`,
    version: '01.00.000',
    failureMessageSha256: 'a'.repeat(64),
    failureAt: timestamp,
    failureReason: 'read_ct reached retry cap 25',
    readCount: 25,
    rowXmin: String(5000 + i),
    modifiedAt: timestamp,
    embeddingFtAt: null,
    bodyMd5: 'b'.repeat(32),
    bodySha256: 'b'.repeat(64),
    ownerSha256: 'c'.repeat(64),
    mdSha256: 'd'.repeat(64),
    searchSha256: 'e'.repeat(64),
    inputSha256: digest,
    inputBytes: new TextEncoder().encode(input).byteLength,
    ruleVerification: null,
  }));
  const manifest: DevRecoveryConfig['manifest'] = {
    schema: 'dev-process-embedding-recovery.manifest.v1' as const,
    projectRef: DEV44_PROJECT_REF,
    pilotFailureId: entries[0].failureId,
    entries,
  };
  const config: DevRecoveryConfig = {
    schema: 'dev-process-embedding-recovery.config.v1',
    enabled: true,
    expiresAt: new Date(now + 3600000).toISOString(),
    stage: 'pilot',
    manifest,
    manifestSha256: await recoverySha256(canonicalRecoveryJson(manifest)),
  };
  const wire = () => ({
    ...config,
    manifest: {
      schema: manifest.schema,
      projectRef: manifest.projectRef,
      pilotFailureId: manifest.pilotFailureId,
    },
  });
  const envValues: Record<string, string> = {
    SUPABASE_URL: `https://${DEV44_PROJECT_REF}.supabase.co`,
    DEV44_RECOVERY_CONFIG: JSON.stringify(wire()),
    DEV44_SERVICE_API_KEY: service,
    DEV44_RECOVERY_GUARD: guard,
  };
  for (let i = 0; i < 4; i++)
    envValues[`DEV44_RECOVERY_ENTRIES_${i + 1}`] = JSON.stringify(
      config.manifest.entries.slice(i * 11, i === 3 ? undefined : (i + 1) * 11),
    );
  const accesses: string[] = [];
  const sources = new Map(
    entries.map((entry) => [
      entry.failureId,
      {
        entry: structuredClone(entry),
        stateCode: 100,
        standalone: true,
        latest: true,
        scopeClear: true,
        jsonSync: true,
        wireClosed: true,
        failureMembers: 1,
        queued: 0,
        pending: 0,
        input,
        vector: null,
      } as RecoverySource,
    ]),
  );
  let dbCalls = 0;
  let inference = 0;
  let writes = 0;
  let active = false;
  let infer: (text: string, signal: AbortSignal) => Promise<number[]> = () =>
    Promise.resolve([1, ...Array(1023).fill(0)]);
  const tx: RecoveryTransaction = {
    tryLock() {
      if (active) return Promise.resolve(false);
      active = true;
      return Promise.resolve(true);
    },
    read(entry) {
      return Promise.resolve(structuredClone(sources.get(entry.failureId) ?? null));
    },
    async write(entry, vector) {
      writes++;
      const source = sources.get(entry.failureId)!;
      if (source.vector || (await recoverySha256(source.input)) !== entry.inputSha256) return null;
      const result = {
        dimensions: vector.length,
        sha256: 'f'.repeat(64),
        at: '2026-12-14T00:00:00.200001+00:00',
      };
      source.vector = result;
      source.entry.rowXmin = '9000';
      source.entry.embeddingFtAt = result.at;
      return result;
    },
  };
  const db: RecoveryDatabase = {
    async transaction<T>(work: (t: RecoveryTransaction) => Promise<T>): Promise<T> {
      let acquired = false;
      const local = {
        ...tx,
        async tryLock(id: string) {
          acquired = await tx.tryLock(id);
          return acquired;
        },
      };
      try {
        return await work(local);
      } finally {
        if (acquired) active = false;
      }
    },
  };
  const handler = createDevProcessEmbeddingRecovery({
    env: (key) => {
      accesses.push(key);
      return envValues[key];
    },
    now: () => now,
    database: () => {
      dbCalls++;
      return db;
    },
    authenticate: (_req, options) => {
      assertEquals(options?.serviceApiKey, service);
      assertEquals(options?.allowedMethods, [AuthMethod.SERVICE_API_KEY]);
      return Promise.resolve({ isAuthenticated: true });
    },
    infer: (text, signal) => {
      inference++;
      return infer(text, signal);
    },
  });
  const request = (failureId = entries[0].failureId, mode = 'recover', updates = {}) =>
    new Request('http://localhost/functions/v1/dev_process_embedding_recovery', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-dev44-recovery-guard': guard,
        apikey: service,
      },
      body: JSON.stringify({
        schema: 'dev-process-embedding-recovery.request.v1',
        manifestSha256: config.manifestSha256,
        failureId,
        operationId: 'synthetic_operation_001',
        mode,
        ...updates,
      }),
    });
  return {
    config,
    entries,
    envValues,
    accesses,
    sources,
    handler,
    request,
    counts: () => ({ dbCalls, inference, writes }),
    setInfer(fn: typeof infer) {
      infer = fn;
    },
    refresh() {
      envValues.DEV44_RECOVERY_CONFIG = JSON.stringify(wire());
      for (let i = 0; i < 4; i++)
        envValues[`DEV44_RECOVERY_ENTRIES_${i + 1}`] = JSON.stringify(
          config.manifest.entries.slice(i * 11, i === 3 ? undefined : (i + 1) * 11),
        );
    },
  };
}

Deno.test(
  'Dev recovery requires the pinned runtime and both independent dedicated keys',
  async () => {
    for (const [key, value] of [
      ['SUPABASE_URL', 'https://qgzvkongdjqiiamzbbts.supabase.co'],
      ['SUPABASE_URL', 'http://localhost'],
      ['DEV44_SERVICE_API_KEY', ''],
      ['DEV44_RECOVERY_GUARD', ''],
      ['DEV44_RECOVERY_GUARD', service],
    ]) {
      const f = await fixture();
      f.envValues[key] = value;
      assertEquals((await f.handler(f.request())).status, 503);
      assertEquals(f.counts().inference, 0);
      assertEquals(f.counts().dbCalls, 0);
    }
    const f = await fixture();
    const req = f.request();
    req.headers.set('x-dev44-recovery-guard', 'bad');
    assertEquals((await f.handler(req)).status, 401);
    assertEquals(f.counts().dbCalls, 0);
  },
);
Deno.test('Dev recovery configuration is capped, digest-bound, expired and unique', async () => {
  for (const update of [
    (c: DevRecoveryConfig) => c.manifest.entries.pop(),
    (c: DevRecoveryConfig) => c.manifest.entries.push(c.manifest.entries[0]),
    (c: DevRecoveryConfig) => (c.manifest.entries[1] = c.manifest.entries[0]),
    (c: DevRecoveryConfig) => (c.expiresAt = new Date(now - 1).toISOString()),
  ]) {
    const f = await fixture();
    update(f.config);
    f.refresh();
    assertEquals((await f.handler(f.request())).status, 503);
    assertEquals(f.counts().dbCalls, 0);
  }
  const f = await fixture();
  assert(new TextEncoder().encode(f.envValues.DEV44_RECOVERY_CONFIG).byteLength < 65536);
  await assertRejects(() =>
    recoveryConfig((key) => (key === 'SUPABASE_URL' ? f.envValues[key] : '{}'), now),
  );
});
Deno.test('Only a single delegated original failure request reaches the transaction', async () => {
  const f = await fixture();
  for (const request of [
    f.request('999999'),
    f.request(undefined, undefined, { manifestSha256: '0'.repeat(64) }),
    f.request(undefined, undefined, { content: 'override' }),
  ])
    assert((await f.handler(request)).status >= 400);
  assertEquals(f.counts().dbCalls, 0);
  const oversized = new Request('http://localhost', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-dev44-recovery-guard': guard },
    body: ' '.repeat(5000),
  });
  assertEquals((await f.handler(oversized)).status, 413);
});
Deno.test('A verified pilot writes once, reads back and never infers again on replay', async () => {
  const f = await fixture();
  const first = await f.handler(f.request());
  assertEquals(first.status, 200);
  const receipt = await first.json();
  assertEquals(receipt.status, 'recovered');
  assertEquals(receipt.wrote, true);
  const duplicate = await f.handler(f.request());
  assertEquals((await duplicate.json()).status, 'already_present');
  const readback = await f.handler(f.request(undefined, 'readback'));
  assertEquals((await readback.json()).vector.dimensions, 1024);
  assertEquals(f.counts(), { dbCalls: 3, inference: 1, writes: 1 });
  assert(
    !f.accesses.some((key) =>
      [
        'AWS_ACCESS_KEY_ID',
        'AWS_SECRET_ACCESS_KEY',
        'SERVICE_API_KEY',
        'REMOTE_SERVICE_API_KEY',
      ].includes(key),
    ),
  );
});
Deno.test(
  'Changed same-version input, metadata or original failure refuses before inference',
  async () => {
    const mutations: ((s: RecoverySource) => void)[] = [
      (s) => (s.input += 'changed'),
      (s) => (s.entry.bodySha256 = '1'.repeat(64)),
      (s) => (s.entry.failureMessageSha256 = '1'.repeat(64)),
      (s) => (s.entry.rowXmin = '999'),
      (s) => (s.queued = 1),
      (s) => (s.pending = 1),
      (s) => (s.failureMembers = 2),
      (s) => (s.latest = false),
      (s) => (s.scopeClear = false),
      (s) => (s.wireClosed = false),
      (s) => (s.entry.modifiedAt = '2026-12-13T23:00:00.123457+00:00'),
    ];
    for (const mutation of mutations) {
      const f = await fixture();
      mutation(f.sources.get(f.entries[0].failureId)!);
      assertEquals((await f.handler(f.request())).status, 409);
      assertEquals(f.counts().inference, 0);
    }
  },
);
Deno.test('Concurrent duplicate requests do not dispatch another model call', async () => {
  const f = await fixture();
  let unblock!: () => void;
  let entered!: () => void;
  const ready = new Promise<void>((resolve) => (entered = resolve));
  const held = new Promise<void>((resolve) => (unblock = resolve));
  f.setInfer(async () => {
    entered();
    await held;
    return [1, ...Array(1023).fill(0)];
  });
  const first = f.handler(f.request());
  await ready;
  const duplicate = await f.handler(f.request());
  assertEquals(duplicate.status, 409);
  assertEquals((await duplicate.json()).error, 'IN_PROGRESS');
  assertEquals(f.counts().inference, 1);
  unblock();
  assertEquals((await first).status, 200);
  assertEquals(f.counts().writes, 1);
});
Deno.test('Remaining recovery is bound to the independently verified pilot vector', async () => {
  const f = await fixture();
  assertEquals((await f.handler(f.request(f.entries[1].failureId))).status, 403);
  const pilot = await (await f.handler(f.request())).json();
  f.config.stage = 'remaining';
  f.config.pilotVectorSha256 = pilot.vector.sha256;
  f.config.pilotEmbeddingFtAt = pilot.vector.at;
  f.refresh();
  assertEquals((await f.handler(f.request(f.entries[1].failureId))).status, 200);
  f.config.pilotVectorSha256 = '1'.repeat(64);
  f.refresh();
  assertEquals((await f.handler(f.request(f.entries[2].failureId))).status, 409);
  assertEquals(f.counts().inference, 2);
});
Deno.test('Invalid model output and changed write input never complete a recovery', async () => {
  for (const vector of [[1], Array(1024).fill(0), [NaN, ...Array(1023).fill(0)]]) {
    const f = await fixture();
    f.setInfer(() => Promise.resolve(vector));
    assertEquals((await f.handler(f.request())).status, 502);
    assertEquals(f.counts().writes, 0);
  }
  const f = await fixture();
  f.setInfer(() => {
    f.sources.get(f.entries[0].failureId)!.input = 'new';
    return Promise.resolve([1, ...Array(1023).fill(0)]);
  });
  const result = await f.handler(f.request());
  assertEquals(result.status, 409);
  assertEquals(f.sources.get(f.entries[0].failureId)!.vector, null);
  const failing = await fixture();
  failing.setInfer(() => {
    throw new Error('secret provider message');
  });
  assertEquals(await (await failing.handler(failing.request())).json(), {
    error: 'RECOVERY_UNAVAILABLE',
  });
});

Deno.test(
  'Guarded SQL binds both timestamps as text before PostgreSQL parses microseconds',
  async () => {
    const adapter = await Deno.readTextFile(
      new URL(
        '../supabase/functions/_shared/dev_process_embedding_recovery_db.ts',
        import.meta.url,
      ),
    );
    assert(
      adapter.includes(
        'p.embedding_ft_at is not distinct from ${entry.embeddingFtAt}::text::timestamptz',
      ),
    );
    assert(adapter.includes('p.modified_at=${entry.modifiedAt}::text::timestamptz'));
  },
);

Deno.test(
  'Non-null embedding timestamp preserves microseconds and rejects drift before inference',
  async () => {
    for (const [observed, accepted] of [
      ['2026-12-13 23:00:00.123456+00', true],
      ['2026-12-13 23:00:00.123457+00', false],
      ['2026-12-13 23:00:00.123+00', false],
      [null, false],
    ] as const) {
      const f = await fixture();
      const entry = f.entries[0];
      entry.embeddingFtAt = timestamp;
      f.sources.get(entry.failureId)!.entry.embeddingFtAt = observed;
      f.config.manifestSha256 = await recoverySha256(canonicalRecoveryJson(f.config.manifest));
      f.refresh();
      assertEquals((await f.handler(f.request())).status, accepted ? 200 : 409);
      assertEquals(f.counts().inference, accepted ? 1 : 0);
      assertEquals(f.counts().writes, accepted ? 1 : 0);
    }
  },
);
