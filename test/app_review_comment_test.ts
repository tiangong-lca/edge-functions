import { assert, assertEquals } from 'jsr:@std/assert';
import type { SupabaseClient } from '@supabase/supabase-js@2';

import {
  executeSaveCommentDraftCommand,
  parseSaveCommentDraftCommand,
} from '../supabase/functions/_shared/commands/review/save_comment_draft.ts';
import { executeSubmitCommentCommand } from '../supabase/functions/_shared/commands/review/submit_comment.ts';

const TEST_USER_ID = '11111111-1111-4111-8111-111111111111';
const TEST_REVIEW_ID = '22222222-2222-4222-8222-222222222222';
const TEST_REVISION_CHECKSUM = 'abcdef01'.repeat(8);

class FakeRpcSupabase {
  rpcCalls: Array<{ fn: string; args: unknown }> = [];

  constructor(
    private readonly result: { data: unknown; error: unknown } = {
      data: { review_id: TEST_REVIEW_ID },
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

Deno.test(
  'executeSaveCommentDraftCommand forwards comment draft save to cmd_review_save_comment_draft',
  async () => {
    const supabase = new FakeRpcSupabase();
    const json = { blocks: [{ type: 'paragraph', text: 'Needs adjustments' }] };
    const request = { reviewId: TEST_REVIEW_ID, json };
    const parsed = parseSaveCommentDraftCommand(request);

    assert(parsed.ok);
    assertEquals(parsed.value, request);
    const result = await executeSaveCommentDraftCommand(parsed.value, buildActor(supabase));

    assertEquals(result, {
      ok: true,
      status: 200,
      body: {
        ok: true,
        command: 'review_save_comment_draft',
        data: { review_id: TEST_REVIEW_ID },
      },
    });
    assertEquals(supabase.rpcCalls, [
      {
        fn: 'cmd_review_save_comment_draft',
        args: {
          p_review_id: TEST_REVIEW_ID,
          p_json: json,
          p_audit: {
            command: 'review_save_comment_draft',
            actorUserId: TEST_USER_ID,
            targetTable: 'reviews',
            targetId: TEST_REVIEW_ID,
            targetVersion: '',
            payload: {
              hasJson: true,
            },
          },
        },
      },
    ]);
  },
);

for (const { name, input, audit, rpc } of [
  {
    name: 'pending-state assertion only',
    input: { expectedCommentState: 0 as const },
    audit: { expectedCommentState: 0 as const },
    rpc: {},
  },
  {
    name: 'checksum assertion only',
    input: { expectedRevisionChecksum: ` ${TEST_REVISION_CHECKSUM.toUpperCase()} ` },
    audit: { expectedRevisionChecksum: TEST_REVISION_CHECKSUM },
    rpc: { p_expected_revision_checksum: TEST_REVISION_CHECKSUM },
  },
  {
    name: 'pending-state and checksum assertions',
    input: {
      expectedCommentState: 0 as const,
      expectedRevisionChecksum: TEST_REVISION_CHECKSUM.toUpperCase(),
    },
    audit: { expectedCommentState: 0 as const, expectedRevisionChecksum: TEST_REVISION_CHECKSUM },
    rpc: { p_expected_revision_checksum: TEST_REVISION_CHECKSUM },
  },
]) {
  Deno.test(`executeSaveCommentDraftCommand supports ${name}`, async () => {
    const supabase = new FakeRpcSupabase();
    const json = { blocks: [{ type: 'paragraph', text: 'CLI draft' }] };
    const parsed = parseSaveCommentDraftCommand({ reviewId: TEST_REVIEW_ID, json, ...input });

    assert(parsed.ok);
    assertEquals(parsed.value, { reviewId: TEST_REVIEW_ID, json, ...audit });
    const result = await executeSaveCommentDraftCommand(parsed.value, buildActor(supabase));

    assertEquals(result.ok, true);
    assertEquals(supabase.rpcCalls, [
      {
        fn: 'cmd_review_save_comment_draft',
        args: {
          p_review_id: TEST_REVIEW_ID,
          p_json: json,
          p_audit: {
            command: 'review_save_comment_draft',
            actorUserId: TEST_USER_ID,
            targetTable: 'reviews',
            targetId: TEST_REVIEW_ID,
            targetVersion: '',
            payload: { hasJson: true, ...audit },
          },
          ...rpc,
        },
      },
    ]);
  });
}

for (const failure of [
  {
    ok: false as const,
    status: 409,
    code: 'REVIEW_COMMENT_ALREADY_SUBMITTED',
    message: 'Review comment has already been submitted',
    details: { review_id: TEST_REVIEW_ID, comment_state: 1 },
  },
  {
    ok: false as const,
    status: 409,
    code: 'REVIEW_REVISION_MISMATCH',
    message: 'Review revision has changed',
    details: {
      expected_revision_checksum: TEST_REVISION_CHECKSUM,
      actual_revision_checksum: '12345678'.repeat(8),
    },
  },
  {
    ok: false as const,
    status: 400,
    code: 'INVALID_REVISION_CHECKSUM',
    message: 'Invalid revision checksum',
  },
]) {
  Deno.test(`executeSaveCommentDraftCommand preserves ${failure.code} without retry`, async () => {
    const supabase = new FakeRpcSupabase({ data: failure, error: null });
    const result = await executeSaveCommentDraftCommand(
      {
        reviewId: TEST_REVIEW_ID,
        json: {},
        expectedCommentState: 0,
        expectedRevisionChecksum: TEST_REVISION_CHECKSUM,
      },
      buildActor(supabase),
    );

    assertEquals(result, failure);
    assertEquals(supabase.rpcCalls.length, 1);
  });
}

Deno.test(
  'executeSaveCommentDraftCommand preserves OAuth route denial as 403 without retry',
  async () => {
    const error = {
      code: '42501',
      message: 'OAuth client is not authorized for this API route',
      details: 'cmd_review_save_comment_draft',
    };
    const supabase = new FakeRpcSupabase({ data: null, error });
    const result = await executeSaveCommentDraftCommand(
      { reviewId: TEST_REVIEW_ID, json: {} },
      buildActor(supabase),
    );

    assertEquals(result, { ok: false, ...error, status: 403 });
    assertEquals(supabase.rpcCalls.length, 1);
  },
);

Deno.test(
  'executeSubmitCommentCommand forwards comment submission to cmd_review_submit_comment',
  async () => {
    const supabase = new FakeRpcSupabase();
    const json = { summary: 'Approved with comments' };
    const result = await executeSubmitCommentCommand(
      {
        reviewId: TEST_REVIEW_ID,
        json,
      },
      buildActor(supabase),
    );

    assertEquals(result.ok, true);
    assertEquals(supabase.rpcCalls, [
      {
        fn: 'cmd_review_submit_comment',
        args: {
          p_review_id: TEST_REVIEW_ID,
          p_json: json,
          p_comment_state: 1,
          p_audit: {
            command: 'review_submit_comment',
            actorUserId: TEST_USER_ID,
            targetTable: 'reviews',
            targetId: TEST_REVIEW_ID,
            targetVersion: '',
            payload: {
              hasJson: true,
              commentState: 1,
            },
          },
        },
      },
    ]);
  },
);

Deno.test(
  'executeSubmitCommentCommand forwards reviewer rejection through cmd_review_submit_comment',
  async () => {
    const supabase = new FakeRpcSupabase();
    const json = { summary: 'Rejected by reviewer' };
    const result = await executeSubmitCommentCommand(
      {
        reviewId: TEST_REVIEW_ID,
        json,
        commentState: -3,
      },
      buildActor(supabase),
    );

    assertEquals(result.ok, true);
    assertEquals(supabase.rpcCalls, [
      {
        fn: 'cmd_review_submit_comment',
        args: {
          p_review_id: TEST_REVIEW_ID,
          p_json: json,
          p_comment_state: -3,
          p_audit: {
            command: 'review_submit_comment',
            actorUserId: TEST_USER_ID,
            targetTable: 'reviews',
            targetId: TEST_REVIEW_ID,
            targetVersion: '',
            payload: {
              hasJson: true,
              commentState: -3,
            },
          },
        },
      },
    ]);
  },
);

Deno.test('executeSubmitCommentCommand rejects invalid commentState before RPC call', async () => {
  const supabase = new FakeRpcSupabase();
  const result = await executeSubmitCommentCommand(
    {
      reviewId: TEST_REVIEW_ID,
      json: { summary: 'Invalid state' },
      commentState: 0 as never,
    },
    buildActor(supabase),
  );

  assertEquals(result.ok, false);
  if (!result.ok) {
    assertEquals(result.code, 'INVALID_COMMENT_STATE');
    assertEquals(result.status, 400);
  }
  assertEquals(supabase.rpcCalls.length, 0);
});
