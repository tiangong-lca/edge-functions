import '@supabase/functions-js/edge-runtime.d.ts';

import {
  createCommandHandler,
  type CommandHandlerOptions,
} from '../_shared/command_runtime/command.ts';
import { readBoundedJsonBody } from '../_shared/command_runtime/request.ts';
import {
  executeSaveDraftBatchCommand,
  MAX_BATCH_REQUEST_BYTES,
  parseSaveDraftBatchCommand,
} from '../_shared/commands/dataset/save_draft_batch.ts';
import type { SaveDraftBatchRequest } from '../_shared/commands/dataset/types.ts';

export function createAppDatasetSaveDraftBatchHandler(
  overrides: Partial<CommandHandlerOptions<SaveDraftBatchRequest>> = {},
) {
  return createCommandHandler<SaveDraftBatchRequest>({
    parse: parseSaveDraftBatchCommand,
    execute: executeSaveDraftBatchCommand,
    readBody: (req) => readBoundedJsonBody(req, MAX_BATCH_REQUEST_BYTES),
    ...overrides,
  });
}

export const handleAppDatasetSaveDraftBatch = createAppDatasetSaveDraftBatchHandler();

if (import.meta.main) {
  Deno.serve(handleAppDatasetSaveDraftBatch);
}
