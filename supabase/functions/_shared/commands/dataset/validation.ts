import { z } from 'zod';

import type { CommandParseResult } from '../../command_runtime/command.ts';
import {
  type AssignTeamRequest,
  BATCH_SAVE_DRAFT_TABLES,
  type CreateRequest,
  type CreateVersionRequest,
  DATASET_TABLES,
  type DeleteRequest,
  type PublishRequest,
  type SaveDraftBatchRequest,
  type SaveDraftRequest,
  type SubmitReviewRequest,
} from './types.ts';

export const MAX_SAVE_DRAFT_BATCH_ITEMS = 25;

const versionPattern = /^\d{2}\.\d{2}\.\d{3}$/;
const canonicalUuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const datasetTableSchema = z.enum(DATASET_TABLES);
const batchSaveDraftTableSchema = z.enum(BATCH_SAVE_DRAFT_TABLES);
const datasetIdSchema = z.string().uuid();
const canonicalUuidSchema = z.string().regex(canonicalUuidPattern, 'must be a canonical UUID');
const jsonObjectSchema = z.record(z.string(), z.unknown());
const versionSchema = z.string().regex(versionPattern, 'version must be in 00.00.000 format');
const modelVersionSchema = z
  .string()
  .regex(versionPattern, 'modelVersion must be in 00.00.000 format');
const datasetIdTableSchema = z
  .object({
    table: datasetTableSchema,
    id: datasetIdSchema,
  })
  .strict();

const datasetBaseRequestSchema = datasetIdTableSchema
  .extend({
    version: versionSchema,
  })
  .strict();

export const saveDraftRequestSchema = datasetBaseRequestSchema
  .extend({
    jsonOrdered: z.unknown(),
    expectedJsonOrdered: jsonObjectSchema.optional(),
    modelId: z.string().uuid().optional(),
    modelVersion: modelVersionSchema.nullable().optional(),
    ruleVerification: z.boolean().nullable().optional(),
  })
  .strict();

export const saveDraftBatchItemSchema = z
  .object({
    table: batchSaveDraftTableSchema,
    id: canonicalUuidSchema,
    version: versionSchema,
    jsonOrdered: jsonObjectSchema,
    expectedJsonOrdered: jsonObjectSchema,
    modelId: canonicalUuidSchema.nullable().optional(),
    modelVersion: modelVersionSchema.nullable().optional(),
    ruleVerification: z.boolean().nullable().optional(),
  })
  .strict();

export const saveDraftBatchRequestSchema = z
  .object({
    items: z.array(saveDraftBatchItemSchema).min(1).max(MAX_SAVE_DRAFT_BATCH_ITEMS),
  })
  .strict()
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    value.items.forEach((item, index) => {
      const key = `${item.table}:${item.id.toLowerCase()}:${item.version}`;
      if (seen.has(key)) {
        ctx.addIssue({
          code: 'custom',
          path: ['items', index],
          message: `Duplicate dataset target (${item.table}, ${item.id}, ${item.version}) in batch`,
        });
      } else {
        seen.add(key);
      }
    });
  });

export const createRequestSchema = datasetIdTableSchema
  .extend({
    jsonOrdered: z.unknown(),
    modelId: z.string().uuid().nullable().optional(),
    modelVersion: modelVersionSchema.nullable().optional(),
    ruleVerification: z.boolean().nullable().optional(),
  })
  .strict();

export const createVersionRequestSchema = datasetIdTableSchema
  .extend({
    sourceVersion: versionSchema,
    jsonOrdered: z.unknown(),
    modelId: z.string().uuid().nullable().optional(),
    modelVersion: modelVersionSchema.nullable().optional(),
    ruleVerification: z.boolean().nullable().optional(),
  })
  .strict();

export const deleteRequestSchema = datasetBaseRequestSchema.strict();

export const assignTeamRequestSchema = datasetBaseRequestSchema
  .extend({
    teamId: z.string().uuid(),
  })
  .strict();

export const publishRequestSchema = datasetBaseRequestSchema.strict();

const expectedScopeTargetSchema = z
  .object({
    table: datasetTableSchema,
    id: datasetIdSchema,
    version: versionSchema,
    proposedStateCode: z.number().int().optional(),
  })
  .strict();

export const submitReviewRequestSchema = datasetBaseRequestSchema
  .extend({
    expectedScopeDigest: z
      .string()
      .regex(/^[0-9a-f]{64}$/, 'expectedScopeDigest must be a 64-character lowercase hex digest')
      .optional(),
    expectedScopeTargets: z.array(expectedScopeTargetSchema).min(1).optional(),
  })
  .strict();

function invalidPayload<T>(message: string, error: z.ZodError): CommandParseResult<T> {
  return {
    ok: false,
    message,
    details: error.flatten(),
  };
}

export function parseSaveDraftRequest(body: unknown): CommandParseResult<SaveDraftRequest> {
  const parsed = saveDraftRequestSchema.safeParse(body);
  if (!parsed.success) {
    return invalidPayload('Invalid dataset save draft payload', parsed.error);
  }

  return {
    ok: true,
    value: parsed.data,
  };
}

export function parseSaveDraftBatchRequest(
  body: unknown,
): CommandParseResult<SaveDraftBatchRequest> {
  const parsed = saveDraftBatchRequestSchema.safeParse(body);
  if (!parsed.success) {
    return invalidPayload('Invalid dataset save draft batch payload', parsed.error);
  }

  return {
    ok: true,
    value: parsed.data,
  };
}

export function parseCreateRequest(body: unknown): CommandParseResult<CreateRequest> {
  const parsed = createRequestSchema.safeParse(body);
  if (!parsed.success) {
    return invalidPayload('Invalid dataset create payload', parsed.error);
  }

  return {
    ok: true,
    value: parsed.data,
  };
}

export function parseCreateVersionRequest(body: unknown): CommandParseResult<CreateVersionRequest> {
  const parsed = createVersionRequestSchema.safeParse(body);
  if (!parsed.success) {
    return invalidPayload('Invalid dataset create-version payload', parsed.error);
  }

  return {
    ok: true,
    value: parsed.data,
  };
}

export function parseDeleteRequest(body: unknown): CommandParseResult<DeleteRequest> {
  const parsed = deleteRequestSchema.safeParse(body);
  if (!parsed.success) {
    return invalidPayload('Invalid dataset delete payload', parsed.error);
  }

  return {
    ok: true,
    value: parsed.data,
  };
}

export function parseAssignTeamRequest(body: unknown): CommandParseResult<AssignTeamRequest> {
  const parsed = assignTeamRequestSchema.safeParse(body);
  if (!parsed.success) {
    return invalidPayload('Invalid dataset assign-team payload', parsed.error);
  }

  return {
    ok: true,
    value: parsed.data,
  };
}

export function parsePublishRequest(body: unknown): CommandParseResult<PublishRequest> {
  const parsed = publishRequestSchema.safeParse(body);
  if (!parsed.success) {
    return invalidPayload('Invalid dataset publish payload', parsed.error);
  }

  return {
    ok: true,
    value: parsed.data,
  };
}

export function parseSubmitReviewRequest(body: unknown): CommandParseResult<SubmitReviewRequest> {
  const parsed = submitReviewRequestSchema.safeParse(body);
  if (!parsed.success) {
    return invalidPayload('Invalid dataset submit-review payload', parsed.error);
  }

  return {
    ok: true,
    value: parsed.data,
  };
}
