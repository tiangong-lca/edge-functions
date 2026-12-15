import { assertEquals } from 'jsr:@std/assert';
import { AuthMethod, type AuthResult } from '../supabase/functions/_shared/auth.ts';
import { createLcaJobsHandler } from '../supabase/functions/lca_jobs/index.ts';
import { createLcaResultsHandler } from '../supabase/functions/lca_results/index.ts';

import {
  callLcaReadJobProjectionRpc,
  callLcaReadLatestSingleSolveResultRpc,
  callLcaReadResultProjectionRpc,
} from '../supabase/functions/_shared/db_rpc/lca_results.ts';

const TEST_USER_ID = '11111111-1111-4111-8111-111111111111';
const TEST_WORKER_JOB_ID = '22222222-2222-4222-8222-222222222222';
const TEST_LEGACY_JOB_ID = '33333333-3333-4333-8333-333333333333';
const TEST_RESULT_ID = '44444444-4444-4444-8444-444444444444';
const TEST_SNAPSHOT_ID = '55555555-5555-4555-8555-555555555555';

class FakeRpcSupabase {
  calls: Array<{ fn: string; args: unknown }> = [];

  constructor(private readonly result: { data: unknown; error: unknown }) {}

  rpc(fn: string, args: unknown) {
    this.calls.push({ fn, args: structuredClone(args) });
    return Promise.resolve(this.result);
  }
}

Deno.test('callLcaReadJobProjectionRpc forwards worker and legacy lookup args', async () => {
  const supabase = new FakeRpcSupabase({
    data: {
      ok: true,
      data: {
        job: {
          workerJobId: TEST_WORKER_JOB_ID,
          legacyJobId: TEST_LEGACY_JOB_ID,
        },
      },
    },
    error: null,
  });

  const result = await callLcaReadJobProjectionRpc(supabase as never, {
    requestedBy: TEST_USER_ID,
    workerJobId: TEST_WORKER_JOB_ID,
    legacyJobId: TEST_LEGACY_JOB_ID,
    includeInternal: true,
  });

  assertEquals(result, {
    ok: true,
    data: {
      job: {
        workerJobId: TEST_WORKER_JOB_ID,
        legacyJobId: TEST_LEGACY_JOB_ID,
      },
    },
  });
  assertEquals(supabase.calls, [
    {
      fn: 'svc_lca_read_job_projection',
      args: {
        p_requested_by: TEST_USER_ID,
        p_worker_job_id: TEST_WORKER_JOB_ID,
        p_legacy_job_id: TEST_LEGACY_JOB_ID,
        p_include_internal: true,
      },
    },
  ]);
});

Deno.test('callLcaReadResultProjectionRpc forwards result auth and format args', async () => {
  const supabase = new FakeRpcSupabase({
    data: {
      ok: true,
      data: {
        result: {
          resultId: TEST_RESULT_ID,
        },
      },
    },
    error: null,
  });

  const result = await callLcaReadResultProjectionRpc(supabase as never, {
    requestedBy: TEST_USER_ID,
    resultId: TEST_RESULT_ID,
    requiredArtifactFormat: 'contribution-path:v1',
  });

  assertEquals(result, {
    ok: true,
    data: {
      result: {
        resultId: TEST_RESULT_ID,
      },
    },
  });
  assertEquals(supabase.calls, [
    {
      fn: 'svc_lca_read_result_projection',
      args: {
        p_requested_by: TEST_USER_ID,
        p_result_id: TEST_RESULT_ID,
        p_required_artifact_format: 'contribution-path:v1',
        p_include_internal: false,
      },
    },
  ]);
});

Deno.test('callLcaReadLatestSingleSolveResultRpc forwards snapshot process args', async () => {
  const supabase = new FakeRpcSupabase({
    data: {
      ok: true,
      data: null,
    },
    error: null,
  });

  const result = await callLcaReadLatestSingleSolveResultRpc(supabase as never, {
    requestedBy: TEST_USER_ID,
    snapshotId: TEST_SNAPSHOT_ID,
    processIndex: 7,
  });

  assertEquals(result, {
    ok: true,
    data: null,
  });
  assertEquals(supabase.calls, [
    {
      fn: 'svc_lca_read_latest_single_solve_result',
      args: {
        p_requested_by: TEST_USER_ID,
        p_snapshot_id: TEST_SNAPSHOT_ID,
        p_process_index: 7,
      },
    },
  ]);
});

Deno.test('callLcaReadResultProjectionRpc preserves DB command failures', async () => {
  const supabase = new FakeRpcSupabase({
    data: {
      ok: false,
      code: 'UNSUPPORTED_LCA_RESULT_ARTIFACT_FORMAT',
      status: 409,
      message: 'format mismatch',
      details: {
        resultId: TEST_RESULT_ID,
      },
    },
    error: null,
  });

  const result = await callLcaReadResultProjectionRpc(supabase as never, {
    requestedBy: TEST_USER_ID,
    resultId: TEST_RESULT_ID,
    requiredArtifactFormat: 'contribution-path:v1',
  });

  assertEquals(result, {
    ok: false,
    code: 'UNSUPPORTED_LCA_RESULT_ARTIFACT_FORMAT',
    status: 409,
    message: 'format mismatch',
    details: {
      resultId: TEST_RESULT_ID,
    },
  });
});

// Handler fixtures replace only authentication and the transport-facing RPC client.
// They do not create users, issue JWTs, open a database or emulate its correction rules.
const handlers = [
  {
    make: createLcaJobsHandler,
    endpoint: 'lca_jobs',
    key: 'job_id',
    missing: 'job_not_found',
    failure: 'job_lookup_failed',
  },
  {
    make: createLcaResultsHandler,
    endpoint: 'lca_results',
    key: 'result_id',
    missing: 'result_not_found',
    failure: 'result_lookup_failed',
  },
] as const;
const authenticated: AuthResult = {
  isAuthenticated: true,
  principal: { userId: TEST_USER_ID, authMethod: 'supabase_jwt', assurance: 'claims' },
};
const ORIGINAL_ID = TEST_LEGACY_JOB_ID;
const REPLACEMENT_ID = '66666666-6666-4666-8666-666666666666';
const PRIVATE_MARKER = 'synthetic-private-database-details';

function lookupRequest(endpoint: string, key: string, method = 'POST', id = ORIGINAL_ID) {
  return new Request(
    `https://offline.invalid/${endpoint}${method === 'GET' ? `?${key}=${id}` : ''}`,
    {
      method,
      ...(method === 'POST'
        ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [key]: id }) }
        : {}),
    },
  );
}

for (const route of handlers) {
  Deno.test(`${route.endpoint} exposes only the fixed correction-stale 409 code`, async () => {
    const client = new FakeRpcSupabase({
      data: {
        ok: false,
        code: 'LCA_CORRECTION_STALE',
        status: 409,
        message: PRIVATE_MARKER,
        details: { private: PRIVATE_MARKER },
      },
      error: null,
    });
    const handler = route.make({
      authenticate: () => Promise.resolve(authenticated),
      client: client as never,
    });
    for (const method of ['GET', 'POST']) {
      const response = await handler(lookupRequest(route.endpoint, route.key, method));
      assertEquals(response.status, 409);
      assertEquals(await response.json(), { error: 'LCA_CORRECTION_STALE' });
    }
    assertEquals(client.calls.length, 2);
    for (const call of client.calls) {
      const args = call.args as Record<string, unknown>;
      assertEquals(args.p_requested_by, TEST_USER_ID);
      assertEquals(args[route.key === 'job_id' ? 'p_legacy_job_id' : 'p_result_id'], ORIGINAL_ID);
    }
  });

  Deno.test(
    `${route.endpoint} keeps unrelated failures at 500 and denied lookups at 404`,
    async () => {
      const previous = console.error;
      console.error = () => {};
      try {
        for (const result of [
          {
            data: { ok: false, code: 'OTHER_DOMAIN_FAILURE', status: 409, message: PRIVATE_MARKER },
            error: null,
          },
          {
            data: { ok: false, code: 'LCA_CORRECTION_STALE', status: 500, message: PRIVATE_MARKER },
            error: null,
          },
          { data: null, error: { code: 'RPC_ERROR', message: PRIVATE_MARKER } },
        ]) {
          const client = new FakeRpcSupabase(result);
          const handler = route.make({
            authenticate: () => Promise.resolve(authenticated),
            client: client as never,
          });
          const response = await handler(lookupRequest(route.endpoint, route.key));
          assertEquals(response.status, 500);
          assertEquals(await response.json(), { error: route.failure });
        }
        const client = new FakeRpcSupabase({ data: { ok: true, data: null }, error: null });
        const handler = route.make({
          authenticate: () => Promise.resolve(authenticated),
          client: client as never,
        });
        const response = await handler(lookupRequest(route.endpoint, route.key));
        assertEquals(response.status, 404);
        assertEquals(await response.json(), { error: route.missing });
      } finally {
        console.error = previous;
      }
    },
  );

  Deno.test(
    `${route.endpoint} preserves authentication and request validation before lookup`,
    async () => {
      const client = new FakeRpcSupabase({ data: null, error: null });
      for (const auth of [
        { isAuthenticated: false, response: new Response('Unauthorized', { status: 401 }) },
        { isAuthenticated: true },
      ]) {
        const handler = route.make({
          authenticate: () => Promise.resolve(auth),
          client: client as never,
        });
        const response = await handler(lookupRequest(route.endpoint, route.key));
        assertEquals(response.status, 401);
      }
      let authCalls = 0;
      const handler = route.make({
        authenticate: (_request, options) => {
          authCalls += 1;
          assertEquals(options?.allowedMethods, [AuthMethod.JWT]);
          return Promise.resolve(authenticated);
        },
        client: client as never,
      });
      assertEquals(
        (await handler(lookupRequest(route.endpoint, route.key, 'GET', 'not-a-uuid'))).status,
        400,
      );
      assertEquals(
        (
          await handler(
            new Request(`https://offline.invalid/${route.endpoint}`, { method: 'DELETE' }),
          )
        ).status,
        405,
      );
      assertEquals(authCalls, 2);
      assertEquals(
        (
          await handler(
            new Request(`https://offline.invalid/${route.endpoint}`, { method: 'OPTIONS' }),
          )
        ).status,
        200,
      );
      assertEquals(authCalls, 2);
      assertEquals(client.calls, []);
    },
  );

  Deno.test(
    `${route.endpoint} reflects replacement then withdrawal on the same original ID`,
    async () => {
      function projection(id: string) {
        return {
          ok: true,
          data: {
            job: {
              workerJobId: TEST_WORKER_JOB_ID,
              legacyJobId: id,
              snapshotId: TEST_SNAPSHOT_ID,
              status: 'completed',
              jobKind: 'lca.solve_one',
              jobType: 'solve_one',
              timestamps: {},
            },
            result: {
              resultId: id,
              snapshotId: TEST_SNAPSHOT_ID,
              createdAt: '2026-01-01',
              artifact: { artifactUrl: 'storage://synthetic/' + id },
            },
          },
        };
      }
      const reply = { data: projection(REPLACEMENT_ID), error: null };
      const client = new FakeRpcSupabase(reply);
      const handler = route.make({
        authenticate: () => Promise.resolve(authenticated),
        client: client as never,
      });
      for (const id of [REPLACEMENT_ID, ORIGINAL_ID]) {
        reply.data = projection(id);
        const response = await handler(lookupRequest(route.endpoint, route.key));
        const body = await response.json();
        assertEquals(response.status, 200);
        assertEquals(route.key === 'job_id' ? body.result.result_id : body.result_id, id);
        assertEquals(route.key === 'job_id' ? body.job_id : body.job.job_id, id);
      }
      assertEquals(client.calls.length, 2);
      assertEquals(client.calls[0].args, client.calls[1].args);
    },
  );
}
