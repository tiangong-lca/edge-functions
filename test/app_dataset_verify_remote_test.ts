import { assertEquals } from 'jsr:@std/assert';
import type { SupabaseClient } from '@supabase/supabase-js@2';

import type { DatasetCommandExecutionResult } from '../supabase/functions/_shared/commands/dataset/types.ts';
import {
  executeVerifyRemoteCommand,
  parseVerifyRemoteCommand,
  stableJsonSha256,
  VERIFY_REMOTE_LOOKUP_CONCURRENCY,
  type RemoteVerifyLookup,
  type RemoteVerifyReference,
} from '../supabase/functions/_shared/commands/dataset/verify_remote.ts';

const TEST_USER_ID = '11111111-1111-4111-8111-111111111111';
const PROCESS_ID = '22222222-2222-4222-8222-222222222222';
const FLOW_ID = '33333333-3333-4333-8333-333333333333';
const SOURCE_ID = '44444444-4444-4444-8444-444444444444';

type Row = {
  id: string;
  version: string;
  state_code?: number | null;
  user_id?: string | null;
  modified_at?: string | null;
  json_ordered?: unknown;
};

type RecordedQuery = {
  table: string;
  columns: string;
  filters: Array<{ field: string; value: unknown }>;
  orderField: string | null;
  ascending: boolean;
};

class FakeQuery {
  private selectedColumns = '';
  private filters: Array<{ field: string; value: unknown }> = [];
  private orderField: string | null = null;
  private ascending = true;

  constructor(
    private table: string,
    private rows: Row[],
    private error: { message: string; code?: string } | null = null,
    private recordedQueries: RecordedQuery[] = [],
  ) {}

  select(columns: string) {
    this.selectedColumns = columns;
    return this;
  }

  eq(field: string, value: unknown) {
    this.filters.push({ field, value });
    return this;
  }

  order(field: string, options: { ascending?: boolean } = {}) {
    this.orderField = field;
    this.ascending = options.ascending ?? true;
    return this;
  }

  range(from: number, to: number) {
    this.recordedQueries.push({
      table: this.table,
      columns: this.selectedColumns,
      filters: [...this.filters],
      orderField: this.orderField,
      ascending: this.ascending,
    });

    if (this.error) {
      return Promise.resolve({ data: null, error: this.error });
    }

    let rows = this.rows.filter((row) =>
      this.filters.every(
        (filter) => (row as unknown as Record<string, unknown>)[filter.field] === filter.value,
      ),
    );

    if (this.orderField) {
      rows = rows.toSorted((left, right) => {
        const leftValue = String(
          (left as unknown as Record<string, unknown>)[this.orderField ?? ''] ?? '',
        );
        const rightValue = String(
          (right as unknown as Record<string, unknown>)[this.orderField ?? ''] ?? '',
        );
        return this.ascending
          ? leftValue.localeCompare(rightValue)
          : rightValue.localeCompare(leftValue);
      });
    }

    const selectedFields = this.selectedColumns
      .split(',')
      .map((field) => field.trim())
      .filter((field) => field.length > 0);

    const projected = rows.slice(from, to + 1).map((row) => {
      const record = row as unknown as Record<string, unknown>;
      const output: Record<string, unknown> = {};
      for (const field of selectedFields) {
        if (field in record) {
          output[field] = record[field];
        }
      }
      return output;
    });

    return Promise.resolve({ data: projected, error: null });
  }
}

class FakeSupabase {
  errors = new Map<string, { message: string; code?: string }>();
  queries: RecordedQuery[] = [];

  constructor(private rowsByTable: Record<string, Row[]>) {}

  schema(schema: string) {
    assertEquals(schema, 'public');
    return this;
  }

  from(table: string) {
    return new FakeQuery(
      table,
      this.rowsByTable[table] ?? [],
      this.errors.get(table) ?? null,
      this.queries,
    );
  }
}

function buildActor(supabase: FakeSupabase) {
  return {
    userId: TEST_USER_ID,
    accessToken: 'access-token',
    supabase: supabase as unknown as SupabaseClient,
  };
}

function commandBody<T>(result: DatasetCommandExecutionResult): T {
  if (!result.ok) {
    throw new Error(`Expected command success, got ${result.code}`);
  }

  return result.body as T;
}

Deno.test('parseVerifyRemoteCommand rejects malformed payloads', () => {
  const result = parseVerifyRemoteCommand({
    references: [{ table: 'processes', id: 'not-a-uuid', version: '1' }],
  });

  assertEquals(result.ok, false);
});

Deno.test(
  'executeVerifyRemoteCommand passes exact rows with expected state and payload hash',
  async () => {
    const payload = { b: 2, a: { z: true, c: [3, 1] } };
    const expectedHash = await stableJsonSha256(payload);
    const supabase = new FakeSupabase({
      processes: [
        {
          id: PROCESS_ID,
          version: '01.01.000',
          state_code: 0,
          user_id: TEST_USER_ID,
          modified_at: '2026-05-23T00:00:00Z',
          json_ordered: payload,
        },
      ],
    });

    const result = await executeVerifyRemoteCommand(
      {
        rootPolicy: 'existing',
        references: [
          {
            table: 'processes',
            id: PROCESS_ID,
            version: '01.01.000',
            role: 'root',
            expectedStateCodes: [0],
            expectedJsonSha256: expectedHash,
            requirePayload: true,
          },
        ],
      },
      buildActor(supabase),
    );

    assertEquals(result.ok, true);
    assertEquals(result.status, 200);
    const body = commandBody<{
      ok: boolean;
      data: { status: string; checks: Array<{ actual_json_sha256: string | null }> };
    }>(result);

    assertEquals(body.ok, true);
    assertEquals(body.data.status, 'passed_remote_verification');
    assertEquals(body.data.checks[0]?.actual_json_sha256, expectedHash);
  },
);

Deno.test(
  'executeVerifyRemoteCommand blocks missing versions and outdated exact versions',
  async () => {
    const supabase = new FakeSupabase({
      flows: [
        { id: FLOW_ID, version: '01.00.000', state_code: 100, json_ordered: {} },
        { id: FLOW_ID, version: '01.01.000', state_code: 100, json_ordered: {} },
      ],
      sources: [{ id: SOURCE_ID, version: '20.20.002', state_code: 100, json_ordered: {} }],
    });

    const result = await executeVerifyRemoteCommand(
      {
        rootPolicy: 'existing',
        references: [
          { table: 'flows', id: FLOW_ID, version: '01.00.000', role: 'reference' },
          { table: 'sources', id: SOURCE_ID, version: '01.00.000', role: 'reference' },
        ],
      },
      buildActor(supabase),
    );

    const body = commandBody<{
      ok: boolean;
      data: { counts: { blockers: number }; checks: Array<{ status: string }> };
    }>(result);

    assertEquals(result.ok, true);
    assertEquals(result.status, 409);
    assertEquals(body.ok, false);
    assertEquals(body.data.counts.blockers, 2);
    assertEquals(
      body.data.checks.map((check) => check.status),
      ['version_outdated', 'missing_version'],
    );
  },
);

Deno.test(
  'executeVerifyRemoteCommand allows new candidate roots but still blocks missing nested references',
  async () => {
    const supabase = new FakeSupabase({
      processes: [{ id: PROCESS_ID, version: '01.00.000', state_code: 0, json_ordered: {} }],
      sources: [],
    });

    const result = await executeVerifyRemoteCommand(
      {
        rootPolicy: 'candidate',
        references: [
          { table: 'processes', id: PROCESS_ID, version: '01.01.000', role: 'root' },
          {
            table: 'sources',
            id: SOURCE_ID,
            version: '20.20.002',
            role: 'reference',
            path: '/source',
          },
        ],
      },
      buildActor(supabase),
    );

    const body = commandBody<{
      ok: boolean;
      data: {
        counts: { blockers: number };
        checks: Array<{ status: string; path: string | null }>;
      };
    }>(result);

    assertEquals(result.status, 409);
    assertEquals(body.ok, false);
    assertEquals(body.data.counts.blockers, 1);
    assertEquals(
      body.data.checks.map((check) => check.status),
      ['candidate_root', 'missing_dataset'],
    );
    assertEquals(body.data.checks[1]?.path, '/source');
  },
);

Deno.test('executeVerifyRemoteCommand blocks state and payload hash mismatches', async () => {
  const supabase = new FakeSupabase({
    processes: [
      {
        id: PROCESS_ID,
        version: '01.01.000',
        state_code: 20,
        json_ordered: { value: 'actual' },
      },
    ],
    flows: [
      { id: FLOW_ID, version: '01.00.000', state_code: 100, json_ordered: { value: 'actual' } },
    ],
  });

  const result = await executeVerifyRemoteCommand(
    {
      rootPolicy: 'existing',
      references: [
        {
          table: 'processes',
          id: PROCESS_ID,
          version: '01.01.000',
          role: 'root',
          expectedStateCodes: [0],
        },
        {
          table: 'flows',
          id: FLOW_ID,
          version: '01.00.000',
          role: 'reference',
          expectedJsonSha256: await stableJsonSha256({ value: 'expected' }),
        },
      ],
    },
    buildActor(supabase),
  );

  const body = commandBody<{ data: { checks: Array<{ status: string }> } }>(result);

  assertEquals(result.status, 409);
  assertEquals(
    body.data.checks.map((check) => check.status),
    ['state_code_mismatch', 'payload_hash_mismatch'],
  );
});

Deno.test('executeVerifyRemoteCommand maps lookup errors to classified blockers', async () => {
  const supabase = new FakeSupabase({ processes: [] });
  supabase.errors.set('processes', { code: '42501', message: 'permission denied' });

  const result = await executeVerifyRemoteCommand(
    {
      rootPolicy: 'existing',
      references: [{ table: 'processes', id: PROCESS_ID, version: '01.01.000', role: 'root' }],
    },
    buildActor(supabase),
  );

  const body = commandBody<{
    data: {
      counts: { blockers: number };
      blockers: Array<{
        code: string;
        message: string;
        index: number;
        table: string;
        id: string;
        version: string | null;
        role: string;
        path: string | null;
      }>;
    };
  }>(result);

  assertEquals(result.status, 409);
  assertEquals(body.data.counts.blockers, 1);
  assertEquals(body.data.blockers[0], {
    code: 'lookup_failed',
    message: 'permission denied',
    index: 0,
    table: 'processes',
    id: PROCESS_ID,
    version: '01.01.000',
    role: 'root',
    path: null,
  });
});

Deno.test(
  'executeVerifyRemoteCommand omits json_ordered and skips exact query when latest matches requested version',
  async () => {
    const supabase = new FakeSupabase({
      processes: [
        {
          id: PROCESS_ID,
          version: '01.01.000',
          state_code: 100,
          user_id: TEST_USER_ID,
          modified_at: '2026-05-23T00:00:00Z',
          json_ordered: { huge: 'payload' },
        },
      ],
      flows: [
        {
          id: FLOW_ID,
          version: '02.00.000',
          state_code: 100,
          user_id: TEST_USER_ID,
          modified_at: '2026-05-23T00:00:00Z',
          json_ordered: { huge: 'payload' },
        },
      ],
      sources: [],
    });

    const result = await executeVerifyRemoteCommand(
      {
        rootPolicy: 'existing',
        references: [
          {
            table: 'processes',
            id: PROCESS_ID,
            version: '01.01.000',
            role: 'root',
            expectedStateCodes: [100],
          },
          {
            table: 'flows',
            id: FLOW_ID,
            version: '02.00.000',
            role: 'reference',
          },
          {
            table: 'sources',
            id: SOURCE_ID,
            version: '01.00.000',
            role: 'reference',
          },
        ],
      },
      buildActor(supabase),
    );

    // Each reference executes only 1 query (latest reused on match, exact skipped when dataset missing).
    assertEquals(supabase.queries.length, 3);
    for (const query of supabase.queries) {
      assertEquals(query.columns.includes('json_ordered'), false);
      assertEquals(query.orderField, 'version');
    }

    const body = commandBody<{
      data: {
        checks: Array<{
          status: string;
          exact_version: string | null;
          latest_version: string | null;
          payload_present: boolean | null;
        }>;
      };
    }>(result);

    assertEquals(result.status, 409);
    assertEquals(
      body.data.checks.map((check) => ({
        status: check.status,
        exact_version: check.exact_version,
        latest_version: check.latest_version,
        payload_present: check.payload_present,
      })),
      [
        {
          status: 'ok',
          exact_version: '01.01.000',
          latest_version: '01.01.000',
          payload_present: null,
        },
        {
          status: 'ok',
          exact_version: '02.00.000',
          latest_version: '02.00.000',
          payload_present: null,
        },
        {
          status: 'missing_dataset',
          exact_version: null,
          latest_version: null,
          payload_present: null,
        },
      ],
    );
  },
);

Deno.test(
  'executeVerifyRemoteCommand never selects json_ordered on latest when a specific version is requested',
  async () => {
    const payload = { k: 'v' };
    const expectedHash = await stableJsonSha256(payload);
    const supabase = new FakeSupabase({
      processes: [
        {
          id: PROCESS_ID,
          version: '01.01.000',
          state_code: 0,
          json_ordered: payload,
        },
      ],
      flows: [
        {
          id: FLOW_ID,
          version: '01.01.000',
          state_code: 100,
          json_ordered: null,
        },
      ],
    });

    const result = await executeVerifyRemoteCommand(
      {
        rootPolicy: 'existing',
        references: [
          {
            table: 'processes',
            id: PROCESS_ID,
            version: '01.01.000',
            role: 'root',
            expectedJsonSha256: expectedHash,
          },
          {
            table: 'flows',
            id: FLOW_ID,
            role: 'reference',
            requirePayload: true,
          },
        ],
      },
      buildActor(supabase),
    );

    const processQueries = supabase.queries.filter((query) => query.table === 'processes');
    assertEquals(processQueries.length, 2);
    // Latest lookup for versioned ref omits json_ordered; exact lookup selects it.
    assertEquals(processQueries[0]?.orderField, 'version');
    assertEquals(processQueries[0]?.columns.includes('json_ordered'), false);
    assertEquals(processQueries[1]?.orderField, null);
    assertEquals(processQueries[1]?.columns.includes('json_ordered'), true);

    const flowQueries = supabase.queries.filter((query) => query.table === 'flows');
    // Unversioned ref with requirePayload fetches json_ordered once on latest.
    assertEquals(flowQueries.length, 1);
    assertEquals(flowQueries[0]?.orderField, 'version');
    assertEquals(flowQueries[0]?.columns.includes('json_ordered'), true);

    const body = commandBody<{
      data: {
        checks: Array<{
          status: string;
          payload_present: boolean | null;
          actual_json_sha256: string | null;
        }>;
      };
    }>(result);

    assertEquals(result.status, 409);
    assertEquals(body.data.checks[0]?.status, 'ok');
    assertEquals(body.data.checks[0]?.payload_present, true);
    assertEquals(body.data.checks[0]?.actual_json_sha256, expectedHash);
    assertEquals(body.data.checks[1]?.status, 'payload_missing');
    assertEquals(body.data.checks[1]?.payload_present, false);
  },
);

Deno.test(
  'executeVerifyRemoteCommand runs lookups with bounded concurrency and preserves response order',
  async () => {
    const references: RemoteVerifyReference[] = Array.from({ length: 20 }, (_, index) => ({
      table: 'flows',
      id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      version: '01.00.000',
      role: index === 0 ? 'root' : 'reference',
      path: `/ref/${index}`,
    }));

    let inFlight = 0;
    let maxInFlight = 0;
    const pending: Array<{ index: number; resolve: () => void }> = [];

    const lookupImpl = async (
      _supabase: unknown,
      reference: RemoteVerifyReference,
    ): Promise<
      { ok: true; lookup: RemoteVerifyLookup } | { ok: false; message: string; details: unknown }
    > => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const index = Number(reference.path?.replace('/ref/', '') ?? '0');

      await new Promise<void>((resolve) => {
        pending.push({ index, resolve });
        if (pending.length >= VERIFY_REMOTE_LOOKUP_CONCURRENCY || index >= 12) {
          // Resolve in reverse order to prove response ordering is independent of completion order.
          while (pending.length > 0) {
            pending.pop()!.resolve();
          }
        }
      });

      inFlight -= 1;

      if (index % 5 === 0) {
        return {
          ok: true,
          lookup: { exact: null, latest: null },
        };
      }

      return {
        ok: true,
        lookup: {
          exact: {
            id: reference.id,
            version: '01.00.000',
            state_code: 100,
            user_id: TEST_USER_ID,
            modified_at: '2026-05-23T00:00:00Z',
          },
          latest: {
            id: reference.id,
            version: '01.00.000',
            state_code: 100,
            user_id: TEST_USER_ID,
            modified_at: '2026-05-23T00:00:00Z',
          },
        },
      };
    };

    const result = await executeVerifyRemoteCommand(
      { rootPolicy: 'existing', references },
      buildActor(new FakeSupabase({})),
      lookupImpl as never,
    );

    assertEquals(maxInFlight, VERIFY_REMOTE_LOOKUP_CONCURRENCY);

    const body = commandBody<{
      data: {
        checks: Array<{ index: number; id: string; status: string }>;
        blockers: Array<{ index: number; id: string; code: string }>;
      };
    }>(result);

    assertEquals(result.status, 409);
    assertEquals(
      body.data.checks.map((check) => check.index),
      references.map((_, index) => index),
    );
    assertEquals(
      body.data.checks.map((check) => check.id),
      references.map((reference) => reference.id),
    );
    assertEquals(
      body.data.blockers.map((blocker) => blocker.index),
      [0, 5, 10, 15],
    );
  },
);
