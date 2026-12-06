import type { SupabaseClient } from '@supabase/supabase-js@2';

import type { CommandAuditPayload } from '../../command_runtime/audit_log.ts';
import {
  callDatasetAssignTeamRpc,
  callDatasetCreateRpc,
  callDatasetCreateVersionRpc,
  callDatasetDeleteRpc,
  callDatasetPublishRpc,
  callDatasetSaveDraftBatchRpc,
  callDatasetSaveDraftGuardedRpc,
  callDatasetSaveDraftRpc,
  callDatasetSubmitReviewRpc,
  type DatasetRpcResult,
} from '../../db_rpc/dataset_commands.ts';
import type {
  AssignTeamRequest,
  CreateRequest,
  CreateVersionRequest,
  DeleteRequest,
  PublishRequest,
  SaveDraftBatchRequest,
  SaveDraftRequest,
  SubmitReviewRequest,
} from './types.ts';

type RpcClient = Pick<SupabaseClient, 'rpc'>;

export type DatasetCommandRepository = {
  create: (request: CreateRequest, audit: CommandAuditPayload) => Promise<DatasetRpcResult>;
  createVersion: (
    request: CreateVersionRequest,
    audit: CommandAuditPayload,
  ) => Promise<DatasetRpcResult>;
  delete: (request: DeleteRequest, audit: CommandAuditPayload) => Promise<DatasetRpcResult>;
  saveDraft: (request: SaveDraftRequest, audit: CommandAuditPayload) => Promise<DatasetRpcResult>;
  saveDraftBatch: (
    request: SaveDraftBatchRequest,
    audit: CommandAuditPayload,
  ) => Promise<DatasetRpcResult>;
  assignTeam: (request: AssignTeamRequest, audit: CommandAuditPayload) => Promise<DatasetRpcResult>;
  publish: (request: PublishRequest, audit: CommandAuditPayload) => Promise<DatasetRpcResult>;
  submitReview: (
    request: SubmitReviewRequest,
    audit: CommandAuditPayload,
  ) => Promise<DatasetRpcResult>;
};

function requireExplicitClient(supabase: RpcClient | null | undefined): RpcClient {
  if (!supabase || typeof supabase.rpc !== 'function') {
    throw new Error('Dataset command repository requires an explicit Supabase client');
  }

  return supabase;
}

export function createDatasetCommandRepository(supabase: RpcClient): DatasetCommandRepository {
  const client = requireExplicitClient(supabase);

  return {
    create: (request, audit) => callDatasetCreateRpc(client, request, audit),
    createVersion: (request, audit) => callDatasetCreateVersionRpc(client, request, audit),
    delete: (request, audit) => callDatasetDeleteRpc(client, request, audit),
    saveDraft: (request, audit) =>
      request.expectedJsonOrdered === undefined
        ? callDatasetSaveDraftRpc(client, request, audit)
        : callDatasetSaveDraftGuardedRpc(client, request, audit),
    saveDraftBatch: (request, audit) => callDatasetSaveDraftBatchRpc(client, request, audit),
    assignTeam: (request, audit) => callDatasetAssignTeamRpc(client, request, audit),
    publish: (request, audit) => callDatasetPublishRpc(client, request, audit),
    submitReview: (request, audit) => callDatasetSubmitReviewRpc(client, request, audit),
  };
}
