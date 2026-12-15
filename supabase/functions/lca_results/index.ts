// Setup type definitions for built-in Supabase Runtime APIs
import '@supabase/functions-js/edge-runtime.d.ts';

import { authenticateRequest, AuthMethod } from '../_shared/auth.ts';
import { corsHeaders } from '../_shared/cors.ts';
import { callLcaReadResultProjectionRpc } from '../_shared/db_rpc/lca_results.ts';
import { supabaseAuthClient, supabaseClient } from '../_shared/supabase_client.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type ResultLookupBody = { result_id?: string; download?: boolean };
import {
  historicalDownload,
  historicalError,
  type HistoricalClient,
} from '../_shared/lca_historical_read.ts';

type HandlerDependencies = {
  authenticate?: typeof authenticateRequest;
  storageClient?: HistoricalClient;
  trustedStorageUrl?: string;
  client?: Parameters<typeof callLcaReadResultProjectionRpc>[0];
};

export function createLcaResultsHandler({
  authenticate = authenticateRequest,
  client = supabaseClient,
  storageClient = supabaseClient,
  trustedStorageUrl,
}: HandlerDependencies = {}) {
  return async (req: Request) => {
    if (req.method === 'OPTIONS') {
      return new Response('ok', { headers: corsHeaders });
    }

    const authResult = await authenticate(req, {
      authClient: supabaseAuthClient,
      allowedMethods: [AuthMethod.JWT],
    });

    if (!authResult.isAuthenticated) {
      return authResult.response!;
    }

    const userId = authResult.principal?.userId;
    if (!userId) {
      return json({ error: 'unauthorized' }, 401);
    }

    if (req.method !== 'GET' && req.method !== 'POST') {
      return json({ error: 'method_not_allowed' }, 405);
    }

    const body = req.method === 'POST' ? await parseLookupBody(req) : null;
    if (req.method === 'POST' && body === null) {
      return json({ error: 'invalid_json' }, 400);
    }

    const resultId = resolveResultId(req.url, body);
    if (!resultId) {
      return json({ error: 'missing_result_id' }, 400);
    }

    if (!UUID_RE.test(resultId)) {
      return json({ error: 'invalid_result_id' }, 400);
    }

    const queryDownload = new URL(req.url).searchParams.get('download');
    if (
      (queryDownload !== null && queryDownload !== 'true' && queryDownload !== 'false') ||
      (body?.download !== undefined && typeof body.download !== 'boolean')
    )
      return historicalError(400);
    if (body?.download === true || queryDownload === 'true') {
      return await historicalDownload(
        { rpc: client.rpc.bind(client), storage: storageClient.storage },
        userId,
        resultId,
        trustedStorageUrl,
      );
    }

    const projection = await callLcaReadResultProjectionRpc(client, {
      requestedBy: userId,
      resultId,
    });

    if (!projection.ok) {
      if (projection.code === 'LCA_CORRECTION_STALE' && projection.status === 409) {
        return json({ error: 'LCA_CORRECTION_STALE' }, 409);
      }
      console.error('query lca result projection failed', {
        error: projection.message,
        code: projection.code,
        details: projection.details,
        user_id: userId,
        result_id: resultId,
      });
      return json({ error: 'result_lookup_failed' }, 500);
    }

    const projectionData = asRecord(projection.data);

    // Hide existence when the result does not belong to current user.
    if (!projectionData) {
      return json({ error: 'result_not_found' }, 404);
    }

    const resultRow = asRecord(projectionData.result);
    const jobRow = asRecord(projectionData.job);
    if (!resultRow || !jobRow) {
      console.error('lca result projection missing result or job payload', {
        user_id: userId,
        result_id: resultId,
      });
      return json({ error: 'result_lookup_failed' }, 500);
    }

    const artifact = asRecord(resultRow.artifact) ?? {};
    const timestamps = asRecord(jobRow.timestamps) ?? {};
    const response = {
      result_id: stringField(resultRow, 'resultId'),
      snapshot_id: stringField(resultRow, 'snapshotId'),
      created_at: resultRow.createdAt,
      diagnostics: resultRow.diagnostics ?? null,
      artifact: {
        artifact_url: artifact.artifactUrl ?? null,
        artifact_format: artifact.artifactFormat ?? null,
        artifact_byte_size: artifact.artifactByteSize ?? null,
        artifact_sha256: artifact.artifactSha256 ?? null,
      },
      job: {
        job_id: stringField(jobRow, 'legacyJobId') || stringField(jobRow, 'workerJobId'),
        worker_job_id: stringField(jobRow, 'workerJobId'),
        job_type: stringField(jobRow, 'jobType'),
        job_kind: stringField(jobRow, 'jobKind'),
        status: stringField(jobRow, 'status'),
        timestamps: {
          created_at: timestamps.createdAt ?? null,
          started_at: timestamps.startedAt ?? null,
          finished_at: timestamps.finishedAt ?? null,
          updated_at: timestamps.updatedAt ?? null,
        },
      },
    };

    return json(response, 200);
  };
}

export const handleLcaResults = createLcaResultsHandler();

if (import.meta.main) {
  Deno.serve(handleLcaResults);
}

async function parseLookupBody(req: Request): Promise<ResultLookupBody | null> {
  try {
    const parsed = (await req.json()) as ResultLookupBody;
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }
    return parsed;
  } catch (_error) {
    return null;
  }
}

function resolveResultId(rawUrl: string, body: ResultLookupBody | null): string | null {
  const bodyResultId = body?.result_id?.trim();
  if (bodyResultId) {
    return bodyResultId;
  }

  const url = new URL(rawUrl);
  const queryResultId = url.searchParams.get('result_id')?.trim();
  if (queryResultId) {
    return queryResultId;
  }

  const parts = url.pathname.split('/').filter(Boolean);
  const fnIdx = parts.lastIndexOf('lca_results');
  if (fnIdx >= 0 && parts.length > fnIdx + 1) {
    return parts[fnIdx + 1];
  }

  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stringField(record: Record<string, unknown>, field: string): string {
  const value = record[field];
  return typeof value === 'string' && value.trim().length > 0 ? value : '';
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json',
    },
  });
}
