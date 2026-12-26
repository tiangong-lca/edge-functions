import { assertEquals, assertThrows } from 'jsr:@std/assert';

import { buildCommandAuditPayload } from '../supabase/functions/_shared/command_runtime/audit_log.ts';
import { createReviewCommandRepository } from '../supabase/functions/_shared/commands/review/repository.ts';
import {
  rejectReviewRequestSchema,
  saveAssignmentDraftRequestSchema,
  saveCommentDraftRequestSchema,
  submitCommentRequestSchema,
} from '../supabase/functions/_shared/commands/review/validation.ts';
import {
  buildReviewApproveRpcArgs,
  buildReviewRejectRpcArgs,
  buildReviewSaveCommentDraftRpcArgs,
  buildReviewSubmitCommentRpcArgs,
  buildSimpleReviewDecisionRpcArgs,
  callReviewApproveRpc,
  callReviewRejectRpc,
  callReviewSaveAssignmentDraftRpc,
  callReviewSaveCommentDraftRpc,
  type ReviewRpcResult,
} from '../supabase/functions/_shared/db_rpc/review_commands.ts';

Deno.test('saveAssignmentDraftRequestSchema rejects unexpected fields', () => {
  const parsed = saveAssignmentDraftRequestSchema.safeParse({
    reviewId: '11111111-1111-4111-8111-111111111111',
    reviewerIds: ['22222222-2222-4222-8222-222222222222'],
    deadline: '2026-04-10T12:00:00.000Z',
  });

  assertEquals(parsed.success, false);
});

Deno.test('submitCommentRequestSchema rejects server-owned fields', () => {
  const parsed = submitCommentRequestSchema.safeParse({
    reviewId: '11111111-1111-4111-8111-111111111111',
    json: {},
    submittedAt: '2026-04-10T12:00:00.000Z',
  });

  assertEquals(parsed.success, false);
});

Deno.test('submitCommentRequestSchema rejects invalid commentState values', () => {
  const parsed = submitCommentRequestSchema.safeParse({
    reviewId: '11111111-1111-4111-8111-111111111111',
    json: {},
    commentState: 0,
  });

  assertEquals(parsed.success, false);
});

Deno.test('rejectReviewRequestSchema requires non-empty reason', () => {
  const parsed = rejectReviewRequestSchema.safeParse({
    table: 'processes',
    reviewId: '11111111-1111-4111-8111-111111111111',
    reason: '   ',
  });

  assertEquals(parsed.success, false);
});

Deno.test('createReviewCommandRepository requires an explicit Supabase client', () => {
  assertThrows(
    () => createReviewCommandRepository(undefined as never),
    Error,
    'Review command repository requires an explicit Supabase client',
  );
});

class FakeRpcSupabase {
  rpcCalls: Array<{ fn: string; args: unknown }> = [];

  constructor(private readonly result: { data: unknown; error: unknown }) {}

  rpc(fn: string, args: unknown) {
    this.rpcCalls.push({ fn, args: structuredClone(args) });
    return Promise.resolve(this.result);
  }
}

const saveAssignmentDraftRequest = {
  reviewId: '11111111-1111-4111-8111-111111111111',
  reviewerIds: ['22222222-2222-4222-8222-222222222222'],
};

const approveRequest = {
  table: 'processes' as const,
  reviewId: '11111111-1111-4111-8111-111111111111',
};

const saveCommentDraftRequest = {
  reviewId: '11111111-1111-4111-8111-111111111111',
  json: { blocks: [] },
};
const revisionChecksum = 'abcdef01'.repeat(8);

Deno.test('saveCommentDraftRequestSchema preserves the exact legacy payload', () => {
  assertEquals(
    saveCommentDraftRequestSchema.parse(saveCommentDraftRequest),
    saveCommentDraftRequest,
  );
});

Deno.test('saveCommentDraftRequestSchema rejects non-pending expectedCommentState', () => {
  for (const expectedCommentState of [1, -3, '0', null]) {
    assertEquals(
      saveCommentDraftRequestSchema.safeParse({
        ...saveCommentDraftRequest,
        expectedCommentState,
      }).success,
      false,
      `expectedCommentState: ${JSON.stringify(expectedCommentState)}`,
    );
  }
});

Deno.test('saveCommentDraftRequestSchema rejects malformed expectedRevisionChecksum', () => {
  for (const expectedRevisionChecksum of [
    'a'.repeat(63),
    'a'.repeat(65),
    'g'.repeat(64),
    '',
    42,
    null,
  ]) {
    assertEquals(
      saveCommentDraftRequestSchema.safeParse({
        ...saveCommentDraftRequest,
        expectedRevisionChecksum,
      }).success,
      false,
      `expectedRevisionChecksum: ${JSON.stringify(expectedRevisionChecksum)}`,
    );
  }

  assertThrows(
    () =>
      saveCommentDraftRequestSchema.parse({
        ...saveCommentDraftRequest,
        expectedRevisionChecksum: 'not-a-digest',
      }),
    Error,
    'expectedRevisionChecksum must be a 64-character hex digest',
  );
});

Deno.test('saveCommentDraftRequestSchema rejects unknown fields with or without assertions', () => {
  for (const assertions of [
    {},
    { expectedCommentState: 0, expectedRevisionChecksum: revisionChecksum },
  ]) {
    assertEquals(
      saveCommentDraftRequestSchema.safeParse({
        ...saveCommentDraftRequest,
        ...assertions,
        submittedAt: '2026-04-10T12:00:00.000Z',
      }).success,
      false,
    );
  }
});

const submitCommentRequest = {
  reviewId: '11111111-1111-4111-8111-111111111111',
  json: { summary: 'looks good' },
  commentState: -3 as const,
};

const rejectRequest = {
  table: 'lifecyclemodels' as const,
  reviewId: '11111111-1111-4111-8111-111111111111',
  reason: 'Insufficient evidence',
};

const auditPayload = buildCommandAuditPayload({
  command: 'review_save_assignment_draft',
  actorUserId: '33333333-3333-4333-8333-333333333333',
  targetTable: 'reviews',
  targetId: '11111111-1111-4111-8111-111111111111',
  targetVersion: '',
  payload: {},
});

Deno.test('callReviewSaveCommentDraftRpc forwards normalized CLI revision assertions', async () => {
  const request = saveCommentDraftRequestSchema.parse({
    ...saveCommentDraftRequest,
    expectedCommentState: 0,
    expectedRevisionChecksum: ` ${revisionChecksum.toUpperCase()} `,
  });
  assertEquals(request, {
    ...saveCommentDraftRequest,
    expectedCommentState: 0,
    expectedRevisionChecksum: revisionChecksum,
  });
  const data = { review_id: request.reviewId };
  const supabase = new FakeRpcSupabase({ data: { ok: true, data }, error: null });
  const result = await callReviewSaveCommentDraftRpc(supabase as never, request, auditPayload);

  assertEquals(result, { ok: true, data });
  assertEquals(supabase.rpcCalls, [
    {
      fn: 'cmd_review_save_comment_draft',
      args: {
        p_review_id: request.reviewId,
        p_json: request.json,
        p_audit: auditPayload,
        p_expected_revision_checksum: revisionChecksum,
      },
    },
  ]);
});

for (const failure of [
  {
    ok: false as const,
    status: 409,
    code: 'REVIEW_COMMENT_ALREADY_SUBMITTED',
    message: 'Review comment has already been submitted',
    details: { review_id: saveCommentDraftRequest.reviewId, comment_state: -3 },
  },
  {
    ok: false as const,
    status: 409,
    code: 'REVIEW_REVISION_MISMATCH',
    message: 'Review revision has changed',
    details: {
      expected_revision_checksum: revisionChecksum,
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
  Deno.test(`callReviewSaveCommentDraftRpc preserves ${failure.code} without retry`, async () => {
    const supabase = new FakeRpcSupabase({ data: failure, error: null });
    const result = await callReviewSaveCommentDraftRpc(
      supabase as never,
      { ...saveCommentDraftRequest, expectedRevisionChecksum: revisionChecksum },
      auditPayload,
    );

    assertEquals(result, failure);
    assertEquals(supabase.rpcCalls.length, 1);
  });
}

Deno.test(
  'callReviewSaveCommentDraftRpc preserves OAuth route denial as 403 without retry',
  async () => {
    const error = {
      code: '42501',
      message: 'OAuth client is not authorized for this API route',
      details: 'cmd_review_save_comment_draft',
    };
    const supabase = new FakeRpcSupabase({ data: null, error });
    const result = await callReviewSaveCommentDraftRpc(
      supabase as never,
      saveCommentDraftRequest,
      auditPayload,
    );

    assertEquals(result, { ok: false, ...error, status: 403 });
    assertEquals(supabase.rpcCalls.length, 1);
  },
);

Deno.test(
  'callReviewSaveAssignmentDraftRpc unwraps success envelopes returned by cmd_review_* RPCs',
  async () => {
    const result = (await callReviewSaveAssignmentDraftRpc(
      new FakeRpcSupabase({
        data: {
          ok: true,
          data: {
            review_id: saveAssignmentDraftRequest.reviewId,
            reviewer_count: saveAssignmentDraftRequest.reviewerIds.length,
          },
        },
        error: null,
      }) as never,
      saveAssignmentDraftRequest,
      auditPayload,
    )) as ReviewRpcResult;

    assertEquals(result, {
      ok: true,
      data: {
        review_id: saveAssignmentDraftRequest.reviewId,
        reviewer_count: saveAssignmentDraftRequest.reviewerIds.length,
      },
    });
  },
);

Deno.test(
  'callReviewSaveAssignmentDraftRpc treats failure envelopes as command failures',
  async () => {
    const result = (await callReviewSaveAssignmentDraftRpc(
      new FakeRpcSupabase({
        data: {
          ok: false,
          code: 'REVIEW_NOT_FOUND',
          status: 404,
          message: 'Review not found',
          details: {
            review_id: saveAssignmentDraftRequest.reviewId,
          },
        },
        error: null,
      }) as never,
      saveAssignmentDraftRequest,
      auditPayload,
    )) as ReviewRpcResult;

    assertEquals(result, {
      ok: false,
      code: 'REVIEW_NOT_FOUND',
      status: 404,
      message: 'Review not found',
      details: {
        review_id: saveAssignmentDraftRequest.reviewId,
      },
    });
  },
);

Deno.test(
  'callReviewApproveRpc unwraps success envelopes returned by cmd_review_approve',
  async () => {
    const result = (await callReviewApproveRpc(
      new FakeRpcSupabase({
        data: {
          ok: true,
          data: {
            review_id: approveRequest.reviewId,
            approved: true,
          },
        },
        error: null,
      }) as never,
      approveRequest,
      auditPayload,
    )) as ReviewRpcResult;

    assertEquals(result, {
      ok: true,
      data: {
        review_id: approveRequest.reviewId,
        approved: true,
      },
    });
  },
);

Deno.test('callReviewRejectRpc treats failure envelopes as command failures', async () => {
  const result = (await callReviewRejectRpc(
    new FakeRpcSupabase({
      data: {
        ok: false,
        code: 'INVALID_STATE',
        status: 409,
        message: 'Review is not in an approvable state',
        details: {
          review_id: rejectRequest.reviewId,
          state_code: 10,
        },
      },
      error: null,
    }) as never,
    rejectRequest,
    auditPayload,
  )) as ReviewRpcResult;

  assertEquals(result, {
    ok: false,
    code: 'INVALID_STATE',
    status: 409,
    message: 'Review is not in an approvable state',
    details: {
      review_id: rejectRequest.reviewId,
      state_code: 10,
    },
  });
});

Deno.test('review comment RPC arg builders use the DB contract field names', () => {
  assertEquals(buildReviewSaveCommentDraftRpcArgs(saveCommentDraftRequest, auditPayload), {
    p_review_id: saveCommentDraftRequest.reviewId,
    p_json: saveCommentDraftRequest.json,
    p_audit: auditPayload,
  });

  assertEquals(buildReviewSubmitCommentRpcArgs(submitCommentRequest, auditPayload), {
    p_review_id: submitCommentRequest.reviewId,
    p_json: submitCommentRequest.json,
    p_comment_state: -3,
    p_audit: auditPayload,
  });
});

Deno.test(
  'draft RPC arg builder omits an undefined checksum even with a pending-state assertion',
  () => {
    assertEquals(
      buildReviewSaveCommentDraftRpcArgs(
        {
          ...saveCommentDraftRequest,
          expectedCommentState: 0,
          expectedRevisionChecksum: undefined,
        },
        auditPayload,
      ),
      {
        p_review_id: saveCommentDraftRequest.reviewId,
        p_json: saveCommentDraftRequest.json,
        p_audit: auditPayload,
      },
    );
  },
);

Deno.test('review decision RPC arg builders forward table and reason fields', () => {
  assertEquals(buildReviewApproveRpcArgs(approveRequest, auditPayload), {
    p_review_id: approveRequest.reviewId,
    p_audit: auditPayload,
  });

  assertEquals(buildReviewRejectRpcArgs(rejectRequest, auditPayload), {
    p_review_id: rejectRequest.reviewId,
    p_reason: rejectRequest.reason,
    p_audit: auditPayload,
  });
});

Deno.test('simple review decision RPC omits a reason for approval', () => {
  assertEquals(
    buildSimpleReviewDecisionRpcArgs(
      { reviewId: approveRequest.reviewId, decision: 'approve' },
      auditPayload,
    ),
    {
      p_review_id: approveRequest.reviewId,
      p_decision: 'approve',
      p_reason: null,
      p_audit: auditPayload,
    },
  );
});
