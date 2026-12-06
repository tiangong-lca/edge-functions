import type { ActorContext } from '../../command_runtime/actor_context.ts';
import { buildCommandAuditPayload } from '../../command_runtime/audit_log.ts';
import { assertSaveDraftBatchPolicy } from './policy.ts';
import { createDatasetCommandRepository, type DatasetCommandRepository } from './repository.ts';
import type { DatasetCommandExecutionResult, SaveDraftBatchRequest } from './types.ts';
import {
  MAX_SAVE_DRAFT_BATCH_ITEMS,
  parseSaveDraftBatchRequest,
  saveDraftBatchItemSchema,
  saveDraftBatchRequestSchema,
} from './validation.ts';

export const MAX_BATCH_REQUEST_BYTES = 8 * 1024 * 1024;

export { MAX_SAVE_DRAFT_BATCH_ITEMS, saveDraftBatchItemSchema, saveDraftBatchRequestSchema };

export function parseSaveDraftBatchCommand(body: unknown) {
  return parseSaveDraftBatchRequest(body);
}

export async function executeSaveDraftBatchCommand(
  request: SaveDraftBatchRequest,
  actor: ActorContext,
  repository: DatasetCommandRepository = createDatasetCommandRepository(actor.supabase),
): Promise<DatasetCommandExecutionResult> {
  const policy = assertSaveDraftBatchPolicy(request);
  if (!policy.ok) {
    return policy;
  }

  const tables = [...new Set(request.items.map((item) => item.table))].sort();
  const audit = buildCommandAuditPayload({
    command: 'dataset_save_draft_batch',
    actorUserId: actor.userId,
    targetTable: tables.length === 1 ? tables[0] : 'batch',
    targetId: request.items.length === 1 ? request.items[0].id : 'batch',
    targetVersion: request.items.length === 1 ? request.items[0].version : '',
    payload: {
      itemCount: request.items.length,
      tables,
      targets: request.items.map((item) => ({
        table: item.table,
        id: item.id,
        version: item.version,
        ...(item.modelId ? { modelId: item.modelId } : {}),
        ...(item.modelVersion ? { modelVersion: item.modelVersion } : {}),
      })),
    },
  });

  const result = await repository.saveDraftBatch(request, audit);
  if (!result.ok) {
    return result;
  }

  return {
    ok: true,
    status: 200,
    body: {
      ok: true,
      command: 'dataset_save_draft_batch',
      data: result.data,
    },
  };
}
