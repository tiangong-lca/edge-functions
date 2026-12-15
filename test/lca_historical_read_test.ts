import { assertEquals, assertThrows } from 'jsr:@std/assert';
import {
  historicalDownload,
  historicalStoragePath,
  sha256,
  type HistoricalClient,
} from '../supabase/functions/_shared/lca_historical_read.ts';
import { historicalQuery } from '../supabase/functions/lca_query_results/historical.ts';
const old = '11111111-1111-4111-8111-111111111111',
  id = '22222222-2222-4222-8222-222222222222',
  sid = '33333333-3333-4333-8333-333333333333',
  job = '44444444-4444-4444-8444-444444444444';
const worker = '55555555-5555-4555-8555-555555555555';
const trusted = 'https://example.supabase.co';
const path = `lca_results/snapshots/${sid}/jobs/${job}/result.h5`;
const url = `${trusted}/storage/v1/s3/lca_results/${path}`;
const bytes = new Uint8Array([1, 2, 3]);
async function fixture() {
  const data = {
    result: {
      resultId: id,
      workerJobId: worker,
      legacyJobId: job,
      snapshotId: sid,
      artifact: {
        artifactUrl: url,
        artifactFormat: 'hdf5:v1',
        artifactByteSize: 3,
        artifactSha256: await sha256(bytes),
      },
    },
    job: {
      workerJobId: worker,
      snapshotId: sid,
      jobKind: 'lca.solve_one',
      status: 'completed',
      legacyJobId: job,
    },
  };
  const state = {
    data,
    reads: 0,
    rpcs: [] as unknown[],
    foreign: false,
    stale: false,
    corrupt: false,
    raw: bytes,
    fail: false,
  };
  const client = {
    rpc: (_fn: string, args: Record<string, unknown>) => {
      state.rpcs.push(args);
      return Promise.resolve({
        data: {
          ok: true,
          data: state.foreign
            ? null
            : state.stale && state.rpcs.length > 1
              ? { ...data, result: { ...data.result, resultId: old } }
              : data,
        },
        error: null,
      });
    },
    storage: {
      from: (bucket: string) => ({
        download: (object: string) => {
          state.reads++;
          assertEquals(bucket, 'lca_results');
          assertEquals(object, path);
          return Promise.resolve({
            data: new Blob([state.corrupt ? new Uint8Array([9, 8, 7]) : state.raw]),
            error: state.fail ? {} : null,
          });
        },
      }),
    },
  } as unknown as HistoricalClient;
  return { state, client };
}
Deno.test(
  'historical download uses authorized original pair, validates exact bytes and rechecks',
  async () => {
    const { state, client } = await fixture();
    const r = await historicalDownload(client, old, old, trusted);
    assertEquals(r.status, 200);
    assertEquals(new Uint8Array(await r.arrayBuffer()), bytes);
    assertEquals(state.reads, 1);
    assertEquals(state.rpcs.length, 2);
    assertEquals(r.headers.get('Cache-Control'), 'no-store');
  },
);
for (const mode of [
  'foreign',
  'ordinary',
  'stale',
  'digest',
  'size',
  'location',
  'format',
  'missing',
  'storage',
] as const) {
  Deno.test(`historical download rejects ${mode}`, async () => {
    const { state, client } = await fixture();
    if (mode === 'foreign') state.foreign = true;
    if (mode === 'ordinary') state.data.result.resultId = old;
    if (mode === 'stale') state.stale = true;
    if (mode === 'digest') state.corrupt = true;
    if (mode === 'size') state.data.result.artifact.artifactByteSize = 4;
    if (mode === 'location') state.data.result.artifact.artifactUrl = 'https://evil.invalid/object';
    if (mode === 'format') state.data.result.artifact.artifactFormat = 'json';
    if (mode === 'missing')
      delete (state.data.result.artifact as Partial<typeof state.data.result.artifact>)
        .artifactSha256;
    if (mode === 'storage') state.fail = true;
    const r = await historicalDownload(client, old, old, trusted);
    assertEquals(r.status, 409);
    assertEquals(await r.json(), { error: 'historical_result_unavailable' });
  });
}
Deno.test(
  'historical paths reject public endpoints, other projects, scopes, encoded keys and URL authority',
  () => {
    for (const value of [
      url.replace('/s3/', '/object/public/'),
      url.replace('example.', 'other.'),
      url.replace(sid, old),
      url + '?token=x',
      url + '#x',
      url.replace('https://', 'https://user:pass@'),
      url.replace(path, `${path}%2fother`),
    ])
      assertThrows(() => historicalStoragePath(value, sid, trusted));
    assertEquals(
      historicalStoragePath(
        url.replace('example.supabase.co', 'example.storage.supabase.co'),
        sid,
        trusted,
      ),
      { bucket: 'lca_results', path },
    );
    const bundle = { jobId: job, hash: 'a'.repeat(64) };
    const u = `${trusted}/storage/v1/s3/lca_results/lca_results/calculation-bundles/${job}/${bundle.hash}/results/a.gz`;
    assertThrows(() => historicalStoragePath(u, sid, trusted));
    assertEquals(historicalStoragePath(u, sid, trusted, bundle).bucket, 'lca_results');
    assertThrows(() => historicalStoragePath(u.replace(job, old), sid, trusted, bundle));
  },
);
Deno.test(
  'historical query refuses fallback, ordinary pairs, scope and unrelated options without I/O',
  async () => {
    for (const body of [
      { original_result_id: old, allow_fallback: true },
      { original_result_id: old, allow_fallback: false, scope: 'data_product' },
      { original_result_id: old, allow_fallback: false, artifact_url: url },
      { original_result_id: old, allow_fallback: false, mode: 'process_all_impacts' },
    ]) {
      const { state, client } = await fixture();
      const r = await historicalQuery(client, old, body, trusted);
      assertEquals(r.status === 400 || r.status === 409, true);
      assertEquals(state.reads, 0);
      assertEquals(state.rpcs.length <= 1, true);
    }
  },
);
async function queryFixture() {
  const fixtureValue = await fixture(),
    pid = '55555555-5555-4555-8555-555555555555',
    impact = '66666666-6666-4666-8666-666666666666';
  const index = {
    version: 1,
    snapshot_id: sid,
    process_count: 1,
    impact_count: 1,
    process_map: [{ process_id: pid, process_version: '01.00.000', process_index: 0 }],
    impact_map: [
      {
        impact_id: impact,
        impact_version: '01.00.000',
        impact_index: 0,
        impact_name: 'synthetic',
        unit: 'kg',
        impact_key: impact,
      },
    ],
  };
  const encode = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
  const manifest = encode({ schemaVersion: 'tiangong.calculation-bundle.v2' }),
    base = `${trusted}/storage/v1/s3/lca_results/lca_results/calculation-bundles/${job}/${'a'.repeat(64)}/`;
  const chunk = new Uint8Array(
    await new Response(
      new Blob([
        JSON.stringify({
          processIndex: 0,
          method: { id: impact, version: '01.00.000' },
          meanAmount: -3.25,
        }) + '\n',
      ])
        .stream()
        .pipeThrough(new CompressionStream('gzip')),
    ).arrayBuffer(),
  );
  const bundle = {
    schemaVersion: 'tiangong.calculation-bundle.v2',
    calculationId: job,
    bundleContentHash: 'a'.repeat(64),
    manifestUrl: base + 'calculation-bundle.json',
    manifestSha256: await sha256(manifest),
    manifestByteSize: manifest.byteLength,
    artifactCount: 1,
  };
  const q = {
    version: 2,
    format: 'all-unit-query:v2',
    snapshotId: sid,
    jobId: job,
    processCount: 1,
    impactCount: 1,
    calculationBundle: bundle,
    lciaChunks: [
      {
        path: 'results/lcia-000000.ndjson.gz',
        schemaVersion: 'tiangong.calculation-bundle.lcia.v1',
        compression: 'gzip',
        sha256: await sha256(chunk),
        byteSize: chunk.byteLength,
        recordCount: 1,
        firstProcessIndex: 0,
        lastProcessIndex: 0,
      },
    ],
  };
  const state = {
    denied: false,
    wrongLatest: false,
    stale: false,
    corrupt: false,
    objectCalls: [] as string[],
    rpcCalls: [] as string[],
  };
  const bound = {
    ...fixtureValue.state.data,
    result: { ...fixtureValue.state.data.result, diagnostics: { calculation_bundle: bundle } },
    job: { ...fixtureValue.state.data.job, jobKind: 'lca.solve_all_unit' },
  };
  const indexBytes = encode(index),
    qBytes = encode(q),
    root = `lca_results/snapshots/${sid}/snapshot/`;
  const objects: Record<string, Uint8Array> = {
    [root + 'snapshot-index-v1.json']: indexBytes,
    [`lca_results/snapshots/${sid}/jobs/${job}/solve_all_unit_query.json`]: qBytes,
    [`lca_results/calculation-bundles/${job}/${bundle.bundleContentHash}/calculation-bundle.json`]:
      manifest,
    [`lca_results/calculation-bundles/${job}/${bundle.bundleContentHash}/results/lcia-000000.ndjson.gz`]:
      chunk,
  };
  const client = {
    rpc: async (fn: string) => {
      state.rpcCalls.push(fn);
      let data: unknown = bound;
      if (
        fn === 'svc_lca_read_result_projection' &&
        (state.denied || (state.stale && state.rpcCalls.filter((x) => x === fn).length > 1))
      )
        data = null;
      if (fn === 'svc_lca_snapshot_candidates')
        data = [
          {
            snapshotId: sid,
            artifact: {
              artifactUrl: `${trusted}/storage/v1/s3/lca_results/${root}snapshot.h5`,
              snapshotIndexSha256: await sha256(indexBytes),
              processCount: 1,
              impactCount: 1,
            },
          },
        ];
      if (fn === 'svc_lca_latest_all_unit_result')
        data = {
          resultId: state.wrongLatest ? old : id,
          snapshotId: sid,
          jobId: job,
          workerJobId: worker,
          status: 'ready',
          queryArtifactUrl: `${trusted}/storage/v1/s3/lca_results/lca_results/snapshots/${sid}/jobs/${job}/solve_all_unit_query.json`,
          queryArtifactFormat: 'all-unit-query:v2',
          queryArtifactByteSize: qBytes.byteLength,
          queryArtifactSha256: await sha256(qBytes),
        };
      return { data: { ok: true, data }, error: null };
    },
    storage: {
      from: () => ({
        download: async (path: string) => {
          state.objectCalls.push(path);
          const value = objects[path];
          return {
            data: value ? new Blob([state.corrupt ? new Uint8Array([0]) : value]) : null,
            error: value ? null : {},
          };
        },
      }),
    },
  } as unknown as HistoricalClient;
  return { client, state, pid, impact };
}
for (const mode of ['process_all_impacts', 'processes_one_impact'])
  Deno.test(
    `historical query ${mode} preserves signed scores through private v2 bundle`,
    async () => {
      const { client, state, pid, impact } = await queryFixture();
      const r = await historicalQuery(
        client,
        old,
        {
          original_result_id: old,
          allow_fallback: false,
          mode,
          ...(mode === 'process_all_impacts' ? { process_id: pid } : { impact_id: impact }),
        },
        trusted,
      );
      assertEquals(r.status, 200);
      const body = await r.json();
      assertEquals(body.values[0].value, -3.25);
      assertEquals(body.fallback_used, false);
      assertEquals(body.result_id, id);
      assertEquals(state.objectCalls.length, 4);
      assertEquals(state.rpcCalls, [
        'svc_lca_read_result_projection',
        'svc_lca_snapshot_candidates',
        'svc_lca_latest_all_unit_result',
        'svc_lca_read_result_projection',
      ]);
    },
  );
for (const fault of ['denied', 'wrongLatest', 'stale', 'corrupt'] as const)
  Deno.test(`historical unit query rejects ${fault} without any solve request`, async () => {
    const { client, state, pid } = await queryFixture();
    state[fault] = true;
    const r = await historicalQuery(
      client,
      old,
      {
        original_result_id: old,
        allow_fallback: false,
        mode: 'process_all_impacts',
        process_id: pid,
      },
      trusted,
    );
    assertEquals(r.status, 409);
    assertEquals(
      state.rpcCalls.some((x) => x.includes('queue') || x.includes('solve')),
      false,
    );
  });

import { createLcaResultsHandler } from '../supabase/functions/lca_results/index.ts';
import { createLcaQueryResultsHandler } from '../supabase/functions/lca_query_results/index.ts';
import type { AuthResult } from '../supabase/functions/_shared/auth.ts';
const auth: AuthResult = {
  isAuthenticated: true,
  principal: { userId: old, authMethod: 'supabase_jwt', assurance: 'claims' },
};
Deno.test(
  'actual result handler authenticates optional download and preserves ordinary response',
  async () => {
    const { client, state } = await fixture();
    const h = createLcaResultsHandler({
      authenticate: () => Promise.resolve(auth),
      client,
      storageClient: client,
      trustedStorageUrl: trusted,
    });
    const r = await h(
      new Request(`https://offline.invalid/lca_results?result_id=${old}&download=true`),
    );
    assertEquals(r.status, 200);
    assertEquals(new Uint8Array(await r.arrayBuffer()), bytes);
    const normal = await h(new Request(`https://offline.invalid/lca_results?result_id=${old}`));
    assertEquals(normal.status, 200);
    assertEquals((await normal.json()).result_id, id);
    assertEquals(state.reads, 1);
    const denied = createLcaResultsHandler({
      authenticate: () =>
        Promise.resolve({
          isAuthenticated: false,
          response: new Response('denied', { status: 401 }),
        }),
      client,
      storageClient: client,
    });
    assertEquals(
      (
        await denied(
          new Request(`https://offline.invalid/lca_results?result_id=${old}&download=true`),
        )
      ).status,
      401,
    );
    assertEquals(state.reads, 1);
  },
);
Deno.test(
  'actual historical query handler enforces actor authentication and explicit branch',
  async () => {
    const { client, state, pid } = await queryFixture();
    const body = {
      original_result_id: old,
      allow_fallback: false,
      mode: 'process_all_impacts',
      process_id: pid,
    };
    const request = () =>
      new Request('https://offline.invalid/lca_query_results', {
        method: 'POST',
        body: JSON.stringify(body),
      });
    const h = createLcaQueryResultsHandler({
      authenticate: () => Promise.resolve(auth),
      historicalClient: client,
      trustedStorageUrl: trusted,
    });
    assertEquals((await h(request())).status, 200);
    const denied = createLcaQueryResultsHandler({
      authenticate: () =>
        Promise.resolve({
          isAuthenticated: false,
          response: new Response('denied', { status: 401 }),
        }),
      historicalClient: client,
    });
    const n = state.rpcCalls.length;
    assertEquals((await denied(request())).status, 401);
    assertEquals(state.rpcCalls.length, n);
    assertEquals(
      (
        await h(
          new Request('https://offline.invalid/lca_query_results', {
            method: 'POST',
            body: JSON.stringify({ mode: 'invalid' }),
          }),
        )
      ).status,
      400,
    );
    assertEquals(state.rpcCalls.length, n);
  },
);

Deno.test('original UUID casing cannot turn an ordinary result into a replacement', async () => {
  const { state, client } = await fixture();
  state.data.result.resultId = 'abcdefab-abcd-4def-8abc-123456789abc';
  assertEquals(
    (await historicalDownload(client, old, state.data.result.resultId.toUpperCase(), trusted))
      .status,
    409,
  );
  assertEquals(state.reads, 0);
});
Deno.test('a valid snapshot alone cannot authorize a different job artifact', async () => {
  const { state, client } = await fixture();
  state.data.result.artifact.artifactUrl = url.replace(job, worker);
  assertEquals((await historicalDownload(client, old, old, trusted)).status, 409);
  assertEquals(state.reads, 0);
});
