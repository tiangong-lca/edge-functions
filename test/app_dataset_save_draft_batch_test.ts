import { assertEquals } from 'jsr:@std/assert';
import type { SupabaseClient } from '@supabase/supabase-js@2';

import { buildCommandAuditPayload } from '../supabase/functions/_shared/command_runtime/audit_log.ts';
import { createDatasetCommandRepository } from '../supabase/functions/_shared/commands/dataset/repository.ts';
import {
  executeSaveDraftBatchCommand,
  MAX_BATCH_REQUEST_BYTES,
  MAX_SAVE_DRAFT_BATCH_ITEMS,
  parseSaveDraftBatchCommand,
  saveDraftBatchRequestSchema,
} from '../supabase/functions/_shared/commands/dataset/save_draft_batch.ts';
import {
  BATCH_SAVE_DRAFT_TABLES,
  type SaveDraftBatchItem,
} from '../supabase/functions/_shared/commands/dataset/types.ts';
import { buildDatasetSaveDraftBatchRpcArgs } from '../supabase/functions/_shared/db_rpc/dataset_commands.ts';
import { createAppDatasetSaveDraftBatchHandler } from '../supabase/functions/app_dataset_save_draft_batch/index.ts';

const TEST_USER_ID = '11111111-1111-4111-8111-111111111111';
const TEST_DATASET_ID = '22222222-2222-4222-8222-222222222222';
const TEST_DATASET_ID_2 = '5914757a-0000-0000-0000-000000000001';
const TEST_MODEL_ID = '33333333-3333-4333-8333-333333333333';
const TEST_MODEL_VERSION = '01.01.021';

class FakeRpcSupabase {
  rpcCalls: Array<{ fn: string; args: unknown }> = [];

  constructor(
    private readonly result: { data: unknown; error: unknown } = {
      data: {
        ok: true,
        data: {
          savedCount: 1,
          items: [{ table: 'processes', id: TEST_DATASET_ID, version: '01.00.000' }],
        },
      },
      error: null,
    },
  ) {}

  rpc(fn: string, args: unknown) {
    this.rpcCalls.push({
      fn,
      args: structuredClone(args),
    });

    return Promise.resolve(this.result);
  }
}

function buildActor(supabase: FakeRpcSupabase) {
  return {
    userId: TEST_USER_ID,
    accessToken: 'access-token',
    supabase: supabase as unknown as SupabaseClient,
  };
}

function buildBatchItem(overrides: Partial<SaveDraftBatchItem> = {}): SaveDraftBatchItem {
  return {
    table: 'processes',
    id: TEST_DATASET_ID,
    version: '01.00.000',
    jsonOrdered: { processDataSet: { name: 'after' } },
    expectedJsonOrdered: { processDataSet: { name: 'before' } },
    ...overrides,
  };
}

function buildUniqueItems(count: number): SaveDraftBatchItem[] {
  return Array.from({ length: count }, (_, index) => {
    const suffix = String(index + 1).padStart(12, '0');
    return buildBatchItem({
      table: BATCH_SAVE_DRAFT_TABLES[index % BATCH_SAVE_DRAFT_TABLES.length],
      id: `22222222-2222-4222-8222-${suffix}`,
      version: '01.00.000',
    });
  });
}

function postBatchRequest(body: BodyInit, headers: Record<string, string> = {}) {
  return new Request('http://localhost/functions/v1/app_dataset_save_draft_batch', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer access-token',
      'Content-Type': 'application/json',
      ...headers,
    },
    body,
  });
}

Deno.test(
  'app_dataset_save_draft_batch rejects unauthenticated requests with 401 before reading body or calling RPC',
  async () => {
    let bodyReadCount = 0;
    const handler = createAppDatasetSaveDraftBatchHandler({
      readBody: () => {
        bodyReadCount += 1;
        return Promise.resolve({ ok: true, value: { items: [buildBatchItem()] } });
      },
    });

    const response = await handler(
      new Request('http://localhost/functions/v1/app_dataset_save_draft_batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: [buildBatchItem()] }),
      }),
    );

    assertEquals(response.status, 401);
    assertEquals(await response.json(), {
      ok: false,
      code: 'AUTH_REQUIRED',
      message: 'Authentication required',
    });
    assertEquals(bodyReadCount, 0);
  },
);

Deno.test(
  'app_dataset_save_draft_batch preserves OPTIONS preflight and rejects non-POST with 405',
  async () => {
    const handler = createAppDatasetSaveDraftBatchHandler();

    const preflight = await handler(
      new Request('http://localhost/functions/v1/app_dataset_save_draft_batch', {
        method: 'OPTIONS',
      }),
    );
    assertEquals(preflight.status, 200);
    await preflight.body?.cancel();

    const getResp = await handler(
      new Request('http://localhost/functions/v1/app_dataset_save_draft_batch', {
        method: 'GET',
      }),
    );
    assertEquals(getResp.status, 405);
    assertEquals((await getResp.json()).code, 'METHOD_NOT_ALLOWED');
  },
);

Deno.test(
  'app_dataset_save_draft_batch rejects oversized payloads with 413 PAYLOAD_TOO_LARGE via Content-Length and streamed body',
  async () => {
    const supabase = new FakeRpcSupabase();
    const handler = createAppDatasetSaveDraftBatchHandler({
      resolveActor: () => Promise.resolve({ ok: true as const, value: buildActor(supabase) }),
    });

    const headerOversized = await handler(
      postBatchRequest(JSON.stringify({ items: [buildBatchItem()] }), {
        'Content-Length': String(MAX_BATCH_REQUEST_BYTES + 1),
      }),
    );
    assertEquals(headerOversized.status, 413);
    assertEquals((await headerOversized.json()).code, 'PAYLOAD_TOO_LARGE');

    const chunk = new Uint8Array(1024 * 1024);
    let emitted = 0;
    const oversizedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (emitted < 9) {
          emitted += 1;
          controller.enqueue(chunk);
          return;
        }
        controller.close();
      },
    });

    const streamedOversized = await handler(postBatchRequest(oversizedStream));
    assertEquals(streamedOversized.status, 413);
    assertEquals((await streamedOversized.json()).code, 'PAYLOAD_TOO_LARGE');
    assertEquals(supabase.rpcCalls, []);
  },
);

Deno.test(
  'saveDraftBatchRequestSchema rejects invalid counts, missing expectedJsonOrdered, duplicates, and unsupported tables',
  async () => {
    const supabase = new FakeRpcSupabase();
    const handler = createAppDatasetSaveDraftBatchHandler({
      resolveActor: () => Promise.resolve({ ok: true as const, value: buildActor(supabase) }),
    });

    const invalidBodies: unknown[] = [
      { items: [] },
      { items: buildUniqueItems(MAX_SAVE_DRAFT_BATCH_ITEMS + 1) },
      {
        items: [
          {
            table: 'processes',
            id: TEST_DATASET_ID,
            version: '01.00.000',
            jsonOrdered: { foo: 'bar' },
          },
        ],
      },
      {
        items: [
          {
            ...buildBatchItem(),
            expectedJsonOrdered: null,
          },
        ],
      },
      {
        items: [
          {
            ...buildBatchItem(),
            expectedJsonOrdered: ['not-an-object'],
          },
        ],
      },
      {
        items: [
          {
            ...buildBatchItem(),
            jsonOrdered: null,
          },
        ],
      },
      {
        items: [buildBatchItem(), buildBatchItem()],
      },
      {
        items: [
          buildBatchItem({ id: 'abcdef12-2222-4222-8222-222222222222' }),
          buildBatchItem({ id: 'ABCDEF12-2222-4222-8222-222222222222' }),
        ],
      },
      {
        items: [
          {
            ...buildBatchItem(),
            table: 'lifecyclemodels',
          },
        ],
      },
      {
        items: [
          {
            ...buildBatchItem(),
            table: 'lciamethods',
          },
        ],
      },
      {
        items: [
          {
            ...buildBatchItem(),
            unexpectedField: true,
          },
        ],
      },
      {
        items: [buildBatchItem()],
        extraTopLevel: true,
      },
    ];

    for (const body of invalidBodies) {
      assertEquals(saveDraftBatchRequestSchema.safeParse(body).success, false);
      const response = await handler(postBatchRequest(JSON.stringify(body)));
      assertEquals(response.status, 400);
      assertEquals((await response.json()).code, 'INVALID_PAYLOAD');
    }

    assertEquals(supabase.rpcCalls, []);
  },
);

Deno.test(
  'saveDraftBatchRequestSchema accepts 1..25 unique items across all 6 editable tables',
  () => {
    const maxBatch = buildUniqueItems(MAX_SAVE_DRAFT_BATCH_ITEMS);
    const parsed = parseSaveDraftBatchCommand({ items: maxBatch });
    assertEquals(parsed.ok, true);

    const nonRfcUuidParsed = parseSaveDraftBatchCommand({
      items: [buildBatchItem({ id: TEST_DATASET_ID_2 })],
    });
    assertEquals(nonRfcUuidParsed.ok, true);
  },
);

Deno.test(
  'executeSaveDraftBatchCommand enforces process-only modelId and modelVersion policy before RPC',
  async () => {
    const supabase = new FakeRpcSupabase();

    const nonProcessModelId = await executeSaveDraftBatchCommand(
      {
        items: [buildBatchItem({ table: 'flows', modelId: TEST_MODEL_ID })],
      },
      buildActor(supabase),
    );
    assertEquals(nonProcessModelId, {
      ok: false,
      code: 'MODEL_ID_NOT_ALLOWED',
      message: 'modelId is only allowed for process dataset drafts',
      status: 400,
      details: {
        index: 0,
        table: 'flows',
        id: TEST_DATASET_ID,
        version: '01.00.000',
      },
    });

    const missingModelId = await executeSaveDraftBatchCommand(
      {
        items: [buildBatchItem({ table: 'processes', modelVersion: TEST_MODEL_VERSION })],
      },
      buildActor(supabase),
    );
    assertEquals(missingModelId, {
      ok: false,
      code: 'MODEL_ID_REQUIRED_FOR_MODEL_VERSION',
      message: 'modelId is required when modelVersion is provided',
      status: 400,
      details: {
        index: 0,
        table: 'processes',
        id: TEST_DATASET_ID,
        version: '01.00.000',
      },
    });

    const nonProcessModelVersion = await executeSaveDraftBatchCommand(
      {
        items: [buildBatchItem({ table: 'contacts', modelVersion: TEST_MODEL_VERSION })],
      },
      buildActor(supabase),
    );
    assertEquals(nonProcessModelVersion, {
      ok: false,
      code: 'MODEL_VERSION_NOT_ALLOWED',
      message: 'modelVersion is only allowed for process dataset drafts',
      status: 400,
      details: {
        index: 0,
        table: 'contacts',
        id: TEST_DATASET_ID,
        version: '01.00.000',
      },
    });

    assertEquals(supabase.rpcCalls, []);
  },
);

Deno.test(
  'app_dataset_save_draft_batch rejects malformed JSON and invalid UTF-8 with 400',
  async () => {
    const supabase = new FakeRpcSupabase();
    const handler = createAppDatasetSaveDraftBatchHandler({
      resolveActor: () => Promise.resolve({ ok: true as const, value: buildActor(supabase) }),
    });

    const invalidJson = await handler(postBatchRequest('{not-valid-json'));
    assertEquals(invalidJson.status, 400);
    assertEquals((await invalidJson.json()).code, 'INVALID_PAYLOAD');

    const invalidUtf8 = await handler(postBatchRequest(new Uint8Array([0xff, 0xfe, 0xfd])));
    assertEquals(invalidUtf8.status, 400);
    assertEquals((await invalidUtf8.json()).code, 'INVALID_PAYLOAD');

    assertEquals(supabase.rpcCalls, []);
  },
);

Deno.test(
  'app_dataset_save_draft_batch forwards exact p_items and p_audit to cmd_dataset_save_draft_batch and returns 200',
  async () => {
    const rpcData = {
      savedCount: 2,
      items: [
        { table: 'processes', id: TEST_DATASET_ID, version: '01.00.000' },
        { table: 'flows', id: TEST_DATASET_ID_2, version: '01.00.001' },
      ],
    };
    const supabase = new FakeRpcSupabase({
      data: { ok: true, data: rpcData },
      error: null,
    });
    const handler = createAppDatasetSaveDraftBatchHandler({
      resolveActor: () => Promise.resolve({ ok: true as const, value: buildActor(supabase) }),
    });

    const items: SaveDraftBatchItem[] = [
      buildBatchItem({
        table: 'processes',
        id: TEST_DATASET_ID,
        version: '01.00.000',
        jsonOrdered: { processDataSet: { title: 'updated' } },
        expectedJsonOrdered: { processDataSet: { title: 'original' } },
        modelId: TEST_MODEL_ID,
        modelVersion: TEST_MODEL_VERSION,
        ruleVerification: true,
      }),
      buildBatchItem({
        table: 'flows',
        id: TEST_DATASET_ID_2,
        version: '01.00.001',
        jsonOrdered: { flowDataSet: { title: 'flow-updated' } },
        expectedJsonOrdered: { flowDataSet: { title: 'flow-original' } },
      }),
    ];

    const response = await handler(postBatchRequest(JSON.stringify({ items })));

    assertEquals(response.status, 200);
    assertEquals(await response.json(), {
      ok: true,
      command: 'dataset_save_draft_batch',
      data: rpcData,
    });
    assertEquals(supabase.rpcCalls, [
      {
        fn: 'cmd_dataset_save_draft_batch',
        args: {
          p_items: [
            {
              table: 'processes',
              id: TEST_DATASET_ID,
              version: '01.00.000',
              jsonOrdered: { processDataSet: { title: 'updated' } },
              expectedJsonOrdered: { processDataSet: { title: 'original' } },
              modelId: TEST_MODEL_ID,
              modelVersion: TEST_MODEL_VERSION,
              ruleVerification: true,
            },
            {
              table: 'flows',
              id: TEST_DATASET_ID_2,
              version: '01.00.001',
              jsonOrdered: { flowDataSet: { title: 'flow-updated' } },
              expectedJsonOrdered: { flowDataSet: { title: 'flow-original' } },
              modelId: null,
              modelVersion: null,
              ruleVerification: null,
            },
          ],
          p_audit: {
            command: 'dataset_save_draft_batch',
            actorUserId: TEST_USER_ID,
            targetTable: 'batch',
            targetId: 'batch',
            targetVersion: '',
            payload: {
              itemCount: 2,
              tables: ['flows', 'processes'],
              targets: [
                {
                  table: 'processes',
                  id: TEST_DATASET_ID,
                  version: '01.00.000',
                  modelId: TEST_MODEL_ID,
                  modelVersion: TEST_MODEL_VERSION,
                },
                {
                  table: 'flows',
                  id: TEST_DATASET_ID_2,
                  version: '01.00.001',
                },
              ],
            },
          },
        },
      },
    ]);
  },
);

Deno.test(
  'app_dataset_save_draft_batch propagates upstream 409 DATASET_BEFORE_CONTENT_CHANGED without retry or fallback',
  async () => {
    const conflict = {
      ok: false as const,
      code: 'DATASET_BEFORE_CONTENT_CHANGED',
      status: 409,
      message: 'Draft content changed since it was read',
      details: {
        table: 'processes',
        id: TEST_DATASET_ID,
        version: '01.00.000',
      },
    };
    const supabase = new FakeRpcSupabase({ data: conflict, error: null });
    const handler = createAppDatasetSaveDraftBatchHandler({
      resolveActor: () => Promise.resolve({ ok: true as const, value: buildActor(supabase) }),
    });

    const response = await handler(postBatchRequest(JSON.stringify({ items: [buildBatchItem()] })));

    assertEquals(response.status, 409);
    assertEquals(await response.json(), {
      ok: false,
      code: 'DATASET_BEFORE_CONTENT_CHANGED',
      message: 'Draft content changed since it was read',
      details: {
        table: 'processes',
        id: TEST_DATASET_ID,
        version: '01.00.000',
      },
    });
    assertEquals(
      supabase.rpcCalls.map((call) => call.fn),
      ['cmd_dataset_save_draft_batch'],
    );
  },
);

Deno.test(
  'createDatasetCommandRepository.saveDraftBatch builds exact RPC args and fails closed on missing RPC',
  async () => {
    const supabase = new FakeRpcSupabase({
      data: null,
      error: { code: 'PGRST202', message: 'Could not find the function' },
    });
    const repository = createDatasetCommandRepository(supabase as unknown as SupabaseClient);
    const request = { items: [buildBatchItem()] };
    const audit = buildCommandAuditPayload({
      command: 'dataset_save_draft_batch',
      actorUserId: TEST_USER_ID,
      targetTable: 'processes',
      targetId: TEST_DATASET_ID,
      targetVersion: '01.00.000',
      payload: { itemCount: 1 },
    });

    const result = await repository.saveDraftBatch(request, audit);

    assertEquals(result, {
      ok: false,
      code: 'PGRST202',
      status: 400,
      message: 'Could not find the function',
      details: null,
    });
    assertEquals(supabase.rpcCalls, [
      {
        fn: 'cmd_dataset_save_draft_batch',
        args: buildDatasetSaveDraftBatchRpcArgs(request, audit),
      },
    ]);
  },
);
