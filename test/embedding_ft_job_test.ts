import { assertEquals, assertStringIncludes, assertThrows } from 'jsr:@std/assert';

import {
  allowedEmbeddingFtTables,
  buildEmbeddingFtContentQuery,
  writeEmbeddingFt,
  embeddingFtFunctionTarget,
  EmbeddingFtJobError,
  MAX_EMBEDDING_FT_BATCH_SIZE,
  parseEmbeddingFtJobs,
} from '../supabase/functions/_shared/embedding_ft_job.ts';
import { createEmbeddingFtHandler } from '../supabase/functions/embedding_ft/index.ts';
import {
  createEmbeddingFtLocalHandler,
  isLocalOnlyEmbeddingRuntime,
} from '../supabase/functions/embedding_ft_local/index.ts';

const TABLE_FUNCTIONS: Record<string, string> = {
  flows: 'flows_embedding_ft_input',
  processes: 'processes_embedding_ft_input',
  lifecyclemodels: 'lifecyclemodels_embedding_ft_input',
  contacts: 'contacts_embedding_ft_input',
  flowproperties: 'flowproperties_embedding_ft_input',
  sources: 'sources_embedding_ft_input',
  unitgroups: 'unitgroups_embedding_ft_input',
};

const EXPECTED_TARGETS = [
  { table: 'contacts', contentFunction: 'contacts_embedding_ft_input', schema: 'api' },
  {
    table: 'flowproperties',
    contentFunction: 'flowproperties_embedding_ft_input',
    schema: 'api',
  },
  { table: 'flows', contentFunction: 'flows_embedding_ft_input', schema: 'api' },
  {
    table: 'flows',
    contentFunction: 'flows_derivative_rebuild_embedding_input',
    schema: 'private',
  },
  {
    table: 'lifecyclemodels',
    contentFunction: 'lifecyclemodels_embedding_ft_input',
    schema: 'api',
  },
  { table: 'processes', contentFunction: 'processes_embedding_ft_input', schema: 'api' },
  {
    table: 'processes',
    contentFunction: 'processes_derivative_rebuild_embedding_input',
    schema: 'private',
  },
  { table: 'sources', contentFunction: 'sources_embedding_ft_input', schema: 'api' },
  { table: 'unitgroups', contentFunction: 'unitgroups_embedding_ft_input', schema: 'api' },
] as const;

function job(table: string, contentFunction = TABLE_FUNCTIONS[table], schema = 'public') {
  return {
    jobId: 1,
    id: '11111111-1111-4111-8111-111111111111',
    version: '01.00.000',
    schema,
    table,
    contentFunction,
    embeddingColumn: 'embedding_ft',
  };
}

Deno.test('embedding_ft allowlist covers seven tables and nine unique function targets', () => {
  assertEquals(allowedEmbeddingFtTables(), [
    'contacts',
    'flowproperties',
    'flows',
    'lifecyclemodels',
    'processes',
    'sources',
    'unitgroups',
  ]);
  assertEquals(EXPECTED_TARGETS.length, 9);
  assertEquals(
    new Set(EXPECTED_TARGETS.map(({ schema, contentFunction }) => `${schema}.${contentFunction}`))
      .size,
    9,
  );

  const parsed = parseEmbeddingFtJobs(
    EXPECTED_TARGETS.map(({ table, contentFunction }) => job(table, contentFunction)),
  );
  assertEquals(parsed.length, 9);
  assertEquals(
    parsed.map(({ table, contentFunction }) => `${table}/${contentFunction}`),
    EXPECTED_TARGETS.map(({ table, contentFunction }) => `${table}/${contentFunction}`),
  );
  assertEquals(
    parsed.map((parsedJob) => embeddingFtFunctionTarget(parsedJob)),
    EXPECTED_TARGETS.map(({ schema, contentFunction }) => ({ schema, function: contentFunction })),
  );
});

Deno.test('embedding_ft retains guarded derivative content functions', () => {
  const [flow, process] = parseEmbeddingFtJobs([
    job('flows', 'flows_derivative_rebuild_embedding_input'),
    job('processes', 'processes_derivative_rebuild_embedding_input'),
  ]);
  assertEquals(embeddingFtFunctionTarget(flow), {
    schema: 'private',
    function: 'flows_derivative_rebuild_embedding_input',
  });
  assertEquals(embeddingFtFunctionTarget(process), {
    schema: 'private',
    function: 'processes_derivative_rebuild_embedding_input',
  });
});

Deno.test('embedding_ft qualifies all canonical cutover functions with api', () => {
  const expected = {
    flows: 'flows_embedding_ft_input',
    processes: 'processes_embedding_ft_input',
    lifecyclemodels: 'lifecyclemodels_embedding_ft_input',
  };

  for (const [table, contentFunction] of Object.entries(expected)) {
    const [parsed] = parseEmbeddingFtJobs([job(table, contentFunction)]);
    assertEquals(embeddingFtFunctionTarget(parsed), {
      schema: 'api',
      function: contentFunction,
    });
  }
});

Deno.test(
  'embedding_ft keeps foundation table jobs public while targeting canonical api functions',
  () => {
    for (const table of ['contacts', 'flowproperties', 'sources', 'unitgroups']) {
      const [parsed] = parseEmbeddingFtJobs([job(table)]);
      assertEquals(parsed.schema, 'public');
      assertEquals(embeddingFtFunctionTarget(parsed), {
        schema: 'api',
        function: TABLE_FUNCTIONS[table],
      });
    }
  },
);

Deno.test('embedding_ft accepts canonical PostgreSQL UUID text beyond RFC version bits', () => {
  for (const id of [
    '00000000-0000-0000-0000-000000000001',
    'ffffffff-ffff-ffff-ffff-ffffffffffff',
  ]) {
    const [parsed] = parseEmbeddingFtJobs([{ ...job('sources'), id }]);
    assertEquals(parsed.id, id);
  }
});

Deno.test('embedding_ft rejects arbitrary schema, table, function, and column identifiers', () => {
  for (const unsafe of [
    { ...job('flows'), schema: 'private' },
    { ...job('contacts'), table: 'profiles' },
    { ...job('contacts'), contentFunction: 'constructor' },
    { ...job('contacts'), table: 'toString', contentFunction: 'name' },
    { ...job('contacts'), contentFunction: 'pg_read_file' },
    { ...job('contacts'), embeddingColumn: 'json' },
  ]) {
    const error = assertThrows(() => parseEmbeddingFtJobs([unsafe]), EmbeddingFtJobError);
    assertEquals(error.code, 'UNSUPPORTED_EMBEDDING_TARGET');
  }
});

Deno.test(
  'embedding_ft separately quotes every reviewed function target and its public table',
  () => {
    for (const { table, contentFunction, schema: functionSchema } of EXPECTED_TARGETS) {
      const identifiers: string[] = [];
      const fakeSql = ((valueOrStrings: string | TemplateStringsArray, ...values: unknown[]) => {
        if (typeof valueOrStrings === 'string') {
          identifiers.push(valueOrStrings);
          return `quoted:${valueOrStrings}`;
        }
        return { strings: [...valueOrStrings], values };
      }) as unknown as Parameters<typeof buildEmbeddingFtContentQuery>[0];

      const [parsed] = parseEmbeddingFtJobs([job(table, contentFunction)]);
      const query = buildEmbeddingFtContentQuery(fakeSql, parsed) as {
        strings: string[];
        values: unknown[];
      };

      assertEquals(identifiers, [functionSchema, contentFunction, 'public', table]);
      assertStringIncludes(query.strings.join(''), 'select');
      assertEquals(query.values.slice(0, 4), [
        `quoted:${functionSchema}`,
        `quoted:${contentFunction}`,
        'quoted:public',
        `quoted:${table}`,
      ]);
      assertEquals(query.values.slice(4), [parsed.id, parsed.version]);
    }
  },
);

Deno.test(
  'embedding writes bind the original UTF-8 input digest to the selected function',
  async () => {
    const text = '年供应量\nA';
    for (const { table, contentFunction, schema } of EXPECTED_TARGETS) {
      const [target] = parseEmbeddingFtJobs([job(table, contentFunction)]);
      const queries: Array<{ sql: string; params: unknown[] }> = [];
      const capture = ((s: string | TemplateStringsArray, ...values: unknown[]) => {
        if (typeof s === 'string') return { quoted: '"' + s + '"' };
        const params: unknown[] = [];
        const sql = s.reduce((q, part, i) => {
          const v = values[i - 1];
          const token =
            typeof v === 'object' && v && 'quoted' in v ? v.quoted : '$' + params.push(v);
          return q + token + part;
        });
        queries.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
        return Promise.resolve({ count: 0 });
      }) as unknown as Parameters<typeof writeEmbeddingFt>[0];

      const result = await writeEmbeddingFt(capture, target, text, [0, 1]);
      assertEquals(result.count, 0);
      assertEquals(queries, [
        {
          sql: `update "public"."${table}" as t set "embedding_ft" = $1, embedding_ft_at = now() where t.id = $2 and t.version = $3 and encode(sha256(convert_to("${schema}"."${contentFunction}"(t), 'UTF8')), 'hex') = $4`,
          params: [
            '[0,1]',
            target.id,
            target.version,
            '8cd148c865867cadf563d72612c92e68b18ac39aaa3246d095169dd823542853',
          ],
        },
      ]);
    }
  },
);

Deno.test('embedding_ft rejects malformed batches before target evaluation', () => {
  const error = assertThrows(
    () => parseEmbeddingFtJobs([{ ...job('contacts'), id: 'not-a-uuid' }]),
    EmbeddingFtJobError,
  );
  assertEquals(error.code, 'INVALID_EMBEDDING_JOB_BATCH');
});

Deno.test('embedding_ft enforces non-empty and bounded batch sizes', () => {
  const emptyError = assertThrows(() => parseEmbeddingFtJobs([]), EmbeddingFtJobError);
  assertEquals(emptyError.code, 'INVALID_EMBEDDING_JOB_BATCH');

  const maxBatch = Array.from({ length: MAX_EMBEDDING_FT_BATCH_SIZE }, (_, index) => ({
    ...job('contacts'),
    jobId: index + 1,
  }));
  assertEquals(parseEmbeddingFtJobs(maxBatch).length, MAX_EMBEDDING_FT_BATCH_SIZE);

  const oversizedBatch = Array.from({ length: MAX_EMBEDDING_FT_BATCH_SIZE + 1 }, (_, index) => ({
    ...job('contacts'),
    jobId: index + 1,
  }));
  const oversizedError = assertThrows(
    () => parseEmbeddingFtJobs(oversizedBatch),
    EmbeddingFtJobError,
  );
  assertEquals(oversizedError.code, 'INVALID_EMBEDDING_JOB_BATCH');
});

Deno.test('embedding_ft rejects ordinary user JWTs and requires SERVICE_API_KEY only', async () => {
  const previousRemoteKey = Deno.env.get('REMOTE_SERVICE_API_KEY');
  const previousServiceKey = Deno.env.get('SERVICE_API_KEY');
  Deno.env.delete('REMOTE_SERVICE_API_KEY');
  Deno.env.set('SERVICE_API_KEY', 'test-service-secret');

  try {
    const processedJobIds: number[] = [];
    const handler = createEmbeddingFtHandler({
      processJob: (currentJob) => {
        processedJobIds.push(currentJob.jobId);
        return Promise.resolve({ status: 'completed' });
      },
    });

    const jwtResponse = await handler(
      new Request('http://localhost/functions/v1/embedding_ft', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer header.payload.signature',
        },
        body: JSON.stringify([job('contacts')]),
      }),
    );
    assertEquals(jwtResponse.status, 401);
    assertEquals(processedJobIds, []);

    const publishableKeyResponse = await handler(
      new Request('http://localhost/functions/v1/embedding_ft', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer header.payload.signature',
          apikey: 'sb_publishable_user_client_key',
        },
        body: JSON.stringify([job('contacts')]),
      }),
    );
    assertEquals(publishableKeyResponse.status, 401);
    assertEquals(processedJobIds, []);

    const serviceResponse = await handler(
      new Request('http://localhost/functions/v1/embedding_ft', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          apikey: 'test-service-secret',
        },
        body: JSON.stringify([job('contacts')]),
      }),
    );
    assertEquals(serviceResponse.status, 200);
    assertEquals(serviceResponse.headers.get('x-completed-jobs'), '1');
    assertEquals(processedJobIds, [1]);
  } finally {
    if (previousRemoteKey === undefined) {
      Deno.env.delete('REMOTE_SERVICE_API_KEY');
    } else {
      Deno.env.set('REMOTE_SERVICE_API_KEY', previousRemoteKey);
    }
    if (previousServiceKey === undefined) {
      Deno.env.delete('SERVICE_API_KEY');
    } else {
      Deno.env.set('SERVICE_API_KEY', previousServiceKey);
    }
  }
});

Deno.test(
  'embedding_ft records unfinished jobs on beforeunload and cleans up listeners after each request',
  async () => {
    const activeListeners = new Set<EventListenerOrEventListenerObject>();
    const eventTarget = {
      addEventListener(type: string, listener: EventListenerOrEventListenerObject | null) {
        if (type === 'beforeunload' && listener) {
          activeListeners.add(listener);
        }
      },
      removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null) {
        if (type === 'beforeunload' && listener) {
          activeListeners.delete(listener);
        }
      },
      dispatchBeforeUnload(reason: string) {
        const event = new CustomEvent('beforeunload', { detail: { reason } });
        for (const listener of [...activeListeners]) {
          if (typeof listener === 'function') {
            listener(event);
          } else {
            listener.handleEvent(event);
          }
        }
      },
    };

    const okHandler = createEmbeddingFtHandler({
      authenticate: () => Promise.resolve({ isAuthenticated: true }),
      processJob: () => Promise.resolve({ status: 'completed' }),
      eventTarget,
    });

    for (let attempt = 0; attempt < 3; attempt++) {
      const response = await okHandler(
        new Request('http://localhost/functions/v1/embedding_ft', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify([job('contacts')]),
        }),
      );
      assertEquals(response.status, 200);
      assertEquals(activeListeners.size, 0);
    }

    let releaseInFlight: (() => void) | undefined;
    const startedJobIds: number[] = [];
    const unloadHandler = createEmbeddingFtHandler({
      authenticate: () => Promise.resolve({ isAuthenticated: true }),
      processJob: (currentJob) => {
        startedJobIds.push(currentJob.jobId);
        return new Promise((resolve) => {
          releaseInFlight = () => resolve({ status: 'completed' });
          eventTarget.dispatchBeforeUnload('WallClockTime');
        });
      },
      eventTarget,
    });

    const response = await unloadHandler(
      new Request('http://localhost/functions/v1/embedding_ft', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify([
          { ...job('contacts'), jobId: 10 },
          { ...job('sources'), jobId: 11 },
        ]),
      }),
    );

    assertEquals(response.status, 200);
    assertEquals(response.headers.get('x-completed-jobs'), '0');
    assertEquals(response.headers.get('x-failed-jobs'), '2');
    assertEquals(activeListeners.size, 0);
    const body = (await response.json()) as {
      completedJobs: Array<{ jobId: number }>;
      failedJobs: Array<{ jobId: number; error: string }>;
    };
    assertEquals(body.completedJobs, []);
    assertEquals(
      body.failedJobs.map((item) => ({ jobId: item.jobId, error: item.error })),
      [
        { jobId: 10, error: 'WallClockTime' },
        { jobId: 11, error: 'WallClockTime' },
      ],
    );

    releaseInFlight?.();
    await Promise.resolve();
    assertEquals(startedJobIds, [10]);
  },
);

Deno.test(
  'embedding_ft enforces POST/JSON and accounts for completed, deferred, failed, and partial-beforeunload jobs',
  async () => {
    const activeListeners = new Set<EventListenerOrEventListenerObject>();
    const eventTarget = {
      addEventListener(type: string, listener: EventListenerOrEventListenerObject | null) {
        if (type === 'beforeunload' && listener) activeListeners.add(listener);
      },
      removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null) {
        if (type === 'beforeunload' && listener) activeListeners.delete(listener);
      },
      dispatchBeforeUnload(reason: string) {
        const event = new CustomEvent('beforeunload', { detail: { reason } });
        for (const listener of [...activeListeners]) {
          if (typeof listener === 'function') listener(event);
          else listener.handleEvent(event);
        }
      },
    };

    const handler = createEmbeddingFtHandler({
      authenticate: () => Promise.resolve({ isAuthenticated: true }),
      processJob: (currentJob) => {
        if (currentJob.jobId === 1) return Promise.resolve({ status: 'completed' });
        if (currentJob.jobId === 2) {
          return Promise.resolve({
            status: 'deferred',
            category: 'db_lock_timeout',
            error: 'lock timeout',
          });
        }
        return Promise.reject(new Error('unexpected sagemaker error'));
      },
      eventTarget,
    });

    const getRes = await handler(
      new Request('http://localhost/functions/v1/embedding_ft', { method: 'GET' }),
    );
    assertEquals(getRes.status, 405);

    const textRes = await handler(
      new Request('http://localhost/functions/v1/embedding_ft', {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: '[]',
      }),
    );
    assertEquals(textRes.status, 400);

    const mixedRes = await handler(
      new Request('http://localhost/functions/v1/embedding_ft', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify([
          { ...job('contacts'), jobId: 1 },
          { ...job('sources'), jobId: 2 },
          { ...job('flows'), jobId: 3 },
        ]),
      }),
    );
    assertEquals(mixedRes.status, 200);
    assertEquals(mixedRes.headers.get('x-completed-jobs'), '1');
    assertEquals(mixedRes.headers.get('x-deferred-jobs'), '1');
    assertEquals(mixedRes.headers.get('x-failed-jobs'), '1');
    assertEquals(activeListeners.size, 0);

    // Partial progress before beforeunload keeps completed job and marks only remaining jobs failed.
    let releaseSecond: (() => void) | undefined;
    const partialUnloadHandler = createEmbeddingFtHandler({
      authenticate: () => Promise.resolve({ isAuthenticated: true }),
      processJob: (currentJob) => {
        if (currentJob.jobId === 20) return Promise.resolve({ status: 'completed' });
        return new Promise((resolve) => {
          releaseSecond = () => resolve({ status: 'completed' });
          eventTarget.dispatchBeforeUnload('MemoryLimit');
        });
      },
      eventTarget,
    });

    const partialRes = await partialUnloadHandler(
      new Request('http://localhost/functions/v1/embedding_ft', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify([
          { ...job('contacts'), jobId: 20 },
          { ...job('sources'), jobId: 21 },
          { ...job('flows'), jobId: 22 },
        ]),
      }),
    );
    assertEquals(partialRes.status, 200);
    assertEquals(partialRes.headers.get('x-completed-jobs'), '1');
    assertEquals(partialRes.headers.get('x-failed-jobs'), '2');
    assertEquals(activeListeners.size, 0);
    const partialBody = (await partialRes.json()) as {
      completedJobs: Array<{ jobId: number }>;
      failedJobs: Array<{ jobId: number; error: string }>;
    };
    assertEquals(
      partialBody.completedJobs.map((item) => item.jobId),
      [20],
    );
    assertEquals(
      partialBody.failedJobs.map((item) => ({ jobId: item.jobId, error: item.error })),
      [
        { jobId: 21, error: 'MemoryLimit' },
        { jobId: 22, error: 'MemoryLimit' },
      ],
    );

    releaseSecond?.();
    await Promise.resolve();
  },
);

Deno.test(
  'embedding_ft_local fails closed unless explicitly local-only and requires SERVICE_API_KEY plus allowlisted jobs',
  async () => {
    const localEnv = (overrides: Record<string, string | undefined> = {}) => {
      const values: Record<string, string | undefined> = {
        EMBEDDING_FT_LOCAL_ENABLED: 'true',
        SUPABASE_URL: 'http://127.0.0.1:54321',
        SUPABASE_DB_URL: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres',
        ...overrides,
      };
      return (name: string) => values[name];
    };

    assertEquals(
      isLocalOnlyEmbeddingRuntime(localEnv({ EMBEDDING_FT_LOCAL_ENABLED: undefined })).ok,
      false,
    );
    assertEquals(
      isLocalOnlyEmbeddingRuntime(
        localEnv({ SUPABASE_URL: 'https://submidrhbtknjxfympna.supabase.co' }),
      ).ok,
      false,
    );
    assertEquals(
      isLocalOnlyEmbeddingRuntime(
        localEnv({
          SUPABASE_DB_URL:
            'postgresql://postgres:secret@db.submidrhbtknjxfympna.supabase.co:5432/postgres',
        }),
      ).ok,
      false,
    );
    assertEquals(isLocalOnlyEmbeddingRuntime(localEnv()).ok, true);

    const previousRemoteKey = Deno.env.get('REMOTE_SERVICE_API_KEY');
    const previousServiceKey = Deno.env.get('SERVICE_API_KEY');
    Deno.env.delete('REMOTE_SERVICE_API_KEY');
    Deno.env.set('SERVICE_API_KEY', 'local-service-secret');

    try {
      const processed: number[] = [];

      // Default disabled state fails closed with 403 before auth or body handling.
      const disabledHandler = createEmbeddingFtLocalHandler({
        readEnv: localEnv({ EMBEDDING_FT_LOCAL_ENABLED: undefined }),
        processJob: (currentJob) => {
          processed.push(currentJob.jobId);
          return Promise.resolve();
        },
      });
      const disabledRes = await disabledHandler(
        new Request('http://localhost/functions/v1/embedding_ft_local', {
          method: 'POST',
          headers: { 'content-type': 'application/json', apikey: 'local-service-secret' },
          body: JSON.stringify([job('contacts')]),
        }),
      );
      assertEquals(disabledRes.status, 403);
      assertEquals(processed, []);

      // Remote URL fails closed with 403 even when EMBEDDING_FT_LOCAL_ENABLED=true.
      const remoteHandler = createEmbeddingFtLocalHandler({
        readEnv: localEnv({ REMOTE_SUPABASE_URL: 'https://qgzvkongdjqiiamzbbts.supabase.co' }),
        processJob: (currentJob) => {
          processed.push(currentJob.jobId);
          return Promise.resolve();
        },
      });
      const remoteRes = await remoteHandler(
        new Request('http://localhost/functions/v1/embedding_ft_local', {
          method: 'POST',
          headers: { 'content-type': 'application/json', apikey: 'local-service-secret' },
          body: JSON.stringify([job('contacts')]),
        }),
      );
      assertEquals(remoteRes.status, 403);
      assertEquals(processed, []);

      // Enabled on loopback: rejects anonymous and user JWTs, rejects arbitrary SQL targets, accepts SERVICE_API_KEY.
      const localHandler = createEmbeddingFtLocalHandler({
        readEnv: localEnv(),
        processJob: (currentJob) => {
          processed.push(currentJob.jobId);
          return Promise.resolve();
        },
      });

      const anonRes = await localHandler(
        new Request('http://localhost/functions/v1/embedding_ft_local', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify([job('contacts')]),
        }),
      );
      assertEquals(anonRes.status, 401);

      const jwtRes = await localHandler(
        new Request('http://localhost/functions/v1/embedding_ft_local', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: 'Bearer header.payload.signature',
          },
          body: JSON.stringify([job('contacts')]),
        }),
      );
      assertEquals(jwtRes.status, 401);

      const unsafeTargetRes = await localHandler(
        new Request('http://localhost/functions/v1/embedding_ft_local', {
          method: 'POST',
          headers: { 'content-type': 'application/json', apikey: 'local-service-secret' },
          body: JSON.stringify([
            { ...job('contacts'), table: 'profiles', contentFunction: 'pg_read_file' },
          ]),
        }),
      );
      assertEquals(unsafeTargetRes.status, 400);
      assertEquals((await unsafeTargetRes.json()).code, 'UNSUPPORTED_EMBEDDING_TARGET');
      assertEquals(processed, []);

      const okRes = await localHandler(
        new Request('http://localhost/functions/v1/embedding_ft_local', {
          method: 'POST',
          headers: { 'content-type': 'application/json', apikey: 'local-service-secret' },
          body: JSON.stringify([job('contacts')]),
        }),
      );
      assertEquals(okRes.status, 200);
      assertEquals(processed, [1]);
    } finally {
      if (previousRemoteKey === undefined) {
        Deno.env.delete('REMOTE_SERVICE_API_KEY');
      } else {
        Deno.env.set('REMOTE_SERVICE_API_KEY', previousRemoteKey);
      }
      if (previousServiceKey === undefined) {
        Deno.env.delete('SERVICE_API_KEY');
      } else {
        Deno.env.set('SERVICE_API_KEY', previousServiceKey);
      }
    }
  },
);
