import type { SupabaseClient } from '@supabase/supabase-js@2';
import { callLcaReadResultProjectionRpc } from './db_rpc/lca_results.ts';
import { getSupabaseUrl } from './supabase_client.ts';
import { corsHeaders } from './cors.ts';

export type HistoricalClient = Pick<SupabaseClient, 'rpc' | 'storage'>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_BYTES = 32 * 1024 * 1024;
export function record(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}
export function historicalError(status = 409): Response {
  return new Response(JSON.stringify({ error: 'historical_result_unavailable' }), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}
export async function historicalBinding(
  client: Pick<SupabaseClient, 'rpc'>,
  actor: string,
  original: unknown,
) {
  if (typeof original !== 'string' || !UUID.test(original)) throw new Error('invalid_binding');
  const p = await callLcaReadResultProjectionRpc(client, {
    requestedBy: actor,
    resultId: original,
  });
  if (!p.ok) throw new Error('invalid_binding');
  const data = record(p.data),
    result = record(data.result),
    job = record(data.job);
  if (
    typeof result.resultId !== 'string' ||
    !UUID.test(result.resultId) ||
    result.resultId.toLowerCase() === original.toLowerCase() ||
    typeof job.legacyJobId !== 'string' ||
    typeof job.workerJobId !== 'string' ||
    !UUID.test(job.legacyJobId) ||
    !UUID.test(job.workerJobId) ||
    result.legacyJobId !== job.legacyJobId ||
    result.workerJobId !== job.workerJobId ||
    result.snapshotId !== job.snapshotId ||
    typeof result.snapshotId !== 'string' ||
    !UUID.test(result.snapshotId) ||
    !['lca.solve_one', 'lca.solve_all_unit'].includes(String(job.jobKind)) ||
    job.status !== 'completed'
  ) {
    throw new Error('invalid_binding');
  }
  return { data, result, job, original, actor, serialized: JSON.stringify(data) };
}
export async function recheckHistoricalBinding(
  client: Pick<SupabaseClient, 'rpc'>,
  binding: Awaited<ReturnType<typeof historicalBinding>>,
) {
  if (
    (await historicalBinding(client, binding.actor, binding.original)).serialized !==
    binding.serialized
  ) {
    throw new Error('stale_binding');
  }
}
// Only project-local private Storage downloads. No HTTP fallback or caller-selected object.
export function historicalStoragePath(
  raw: unknown,
  snapshot: string,
  trusted = getSupabaseUrl(),
  bundle?: { jobId: string; hash: string },
) {
  if (typeof raw !== 'string') throw new Error('invalid_location');
  const base = new URL(trusted),
    u = new URL(raw);
  if (
    base.protocol !== 'https:' ||
    u.protocol !== 'https:' ||
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    u.port ||
    ![base.hostname, base.hostname.replace('.supabase.co', '.storage.supabase.co')].includes(
      u.hostname,
    ) ||
    raw !== u.href ||
    /%|\\/.test(u.pathname)
  )
    throw new Error('invalid_location');
  const m = /^\/storage\/v1\/s3\/(lca_results)\/(lca_results\/snapshots\/[^/]+\/.+)$/.exec(
    u.pathname,
  );
  if (
    m &&
    m[2].startsWith(`lca_results/snapshots/${snapshot}/`) &&
    !m[2].split('/').some((x) => x === '.' || x === '..')
  )
    return { bucket: m[1], path: m[2] };
  const b = /^\/storage\/v1\/s3\/(lca_results)\/(lca_results\/calculation-bundles\/.+)$/.exec(
    u.pathname,
  );
  if (
    b &&
    bundle &&
    UUID.test(bundle.jobId) &&
    /^[0-9a-f]{64}$/.test(bundle.hash) &&
    b[2].startsWith(`lca_results/calculation-bundles/${bundle.jobId}/${bundle.hash}/`) &&
    !b[2].split('/').some((x) => x === '.' || x === '..')
  )
    return { bucket: b[1], path: b[2] };
  throw new Error('invalid_location');
}
export async function privateHistoricalBytes(
  client: Pick<SupabaseClient, 'storage'>,
  url: unknown,
  snapshot: string,
  size?: unknown,
  sha?: unknown,
  trusted?: string,
  bundle?: { jobId: string; hash: string },
) {
  if (
    size !== undefined &&
    (!Number.isSafeInteger(size) || Number(size) < 1 || Number(size) > MAX_BYTES)
  )
    throw new Error('invalid_size');
  if (sha !== undefined && (typeof sha !== 'string' || !/^[0-9a-f]{64}$/.test(sha)))
    throw new Error('invalid_digest');
  const location = historicalStoragePath(url, snapshot, trusted, bundle);
  const value = await client.storage.from(location.bucket).download(location.path);
  if (
    value.error ||
    !value.data ||
    value.data.size < 1 ||
    value.data.size > MAX_BYTES ||
    (size !== undefined && value.data.size !== size)
  )
    throw new Error('download_failed');
  const bytes = new Uint8Array(await value.data.arrayBuffer());
  if (sha !== undefined && (await sha256(bytes)) !== sha) throw new Error('digest_mismatch');
  return bytes;
}
export async function sha256(bytes: Uint8Array) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map((x) => x.toString(16).padStart(2, '0'))
    .join('');
}
export async function historicalDownload(
  client: HistoricalClient,
  actor: string,
  original: unknown,
  trusted?: string,
) {
  try {
    const binding = await historicalBinding(client, actor, original),
      a = record(binding.result.artifact);
    if (
      a.artifactByteSize === undefined ||
      a.artifactSha256 === undefined ||
      !['hdf5:v1'].includes(String(a.artifactFormat))
    )
      throw new Error('invalid_format');
    const file = binding.job.jobKind === 'lca.solve_one' ? 'result.h5' : 'solve_all_unit.h5';
    const path = historicalStoragePath(a.artifactUrl, String(binding.result.snapshotId), trusted);
    if (
      path.path !==
      `lca_results/snapshots/${binding.result.snapshotId}/jobs/${binding.job.legacyJobId}/${file}`
    )
      throw new Error('invalid_result_path');
    const bytes = await privateHistoricalBytes(
      client,
      a.artifactUrl,
      String(binding.result.snapshotId),
      a.artifactByteSize,
      a.artifactSha256,
      trusted,
    );
    await recheckHistoricalBinding(client, binding);
    return new Response(bytes, {
      headers: {
        ...corsHeaders,
        'Content-Type': 'application/octet-stream',
        'Cache-Control': 'no-store',
        'Content-Disposition': `attachment; filename="historical-${binding.result.resultId}.h5"`,
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch {
    return historicalError();
  }
}
