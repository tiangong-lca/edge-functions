import type { SupabaseClient } from '@supabase/supabase-js@2';

import { queryLcaSnapshotCandidates } from './lca_snapshot_capabilities.ts';

export type LcaSnapshotArtifactMeta = {
  snapshot_id: string;
  artifact_url: string;
  process_filter?: unknown;
};

export function deriveSnapshotIndexUrl(snapshotArtifactUrl: string): string {
  const slash = snapshotArtifactUrl.lastIndexOf('/');
  if (slash < 0) {
    return `${snapshotArtifactUrl}/snapshot-index-v1.json`;
  }
  return `${snapshotArtifactUrl.slice(0, slash + 1)}snapshot-index-v1.json`;
}

export function parseStoragePathFromArtifactUrl(
  artifactUrl: string,
): { bucket: string; objectPath: string } | null {
  try {
    const url = new URL(artifactUrl);
    const marker = '/storage/v1/s3/';
    const markerIndex = url.pathname.indexOf(marker);
    if (markerIndex < 0) {
      return null;
    }
    const remainder = url.pathname.slice(markerIndex + marker.length);
    const splitIndex = remainder.indexOf('/');
    if (splitIndex <= 0 || splitIndex >= remainder.length - 1) {
      return null;
    }
    const bucket = decodeURIComponent(remainder.slice(0, splitIndex));
    const objectPath = decodeURIComponent(remainder.slice(splitIndex + 1));
    if (!bucket || !objectPath) {
      return null;
    }
    return { bucket, objectPath };
  } catch (_error) {
    return null;
  }
}

async function fetchJsonByHttp<T>(
  url: string,
  fetchImpl: typeof fetch,
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
      },
    });
    if (!response.ok) {
      return { ok: false, error: `http_${response.status}` };
    }
    const parsed = (await response.json()) as T;
    return { ok: true, data: parsed };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'fetch_failed' };
  }
}

export async function fetchLcaArtifactJson<T>(
  supabase: SupabaseClient,
  artifactUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  const storagePath = parseStoragePathFromArtifactUrl(artifactUrl);
  let storageError: string | null = null;
  if (storagePath) {
    const downloaded = await supabase.storage
      .from(storagePath.bucket)
      .download(storagePath.objectPath);
    if (!downloaded.error) {
      try {
        const parsed = JSON.parse(await downloaded.data.text()) as T;
        return { ok: true, data: parsed };
      } catch (error) {
        return {
          ok: false,
          error:
            error instanceof Error ? `json_parse_failed:${error.message}` : 'json_parse_failed',
        };
      }
    } else {
      storageError = `storage_download_failed:${downloaded.error.message}`;
    }
  }
  const httpResult = await fetchJsonByHttp<T>(artifactUrl, fetchImpl);
  if (!httpResult.ok && storageError) {
    return { ok: false, error: `${storageError};${httpResult.error}` };
  }
  return httpResult;
}

export async function fetchLcaArtifactBytes(
  supabase: SupabaseClient,
  artifactUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; data: Uint8Array } | { ok: false; error: string }> {
  const storagePath = parseStoragePathFromArtifactUrl(artifactUrl);
  let storageError: string | null = null;
  if (storagePath) {
    const downloaded = await supabase.storage
      .from(storagePath.bucket)
      .download(storagePath.objectPath);
    if (!downloaded.error) {
      return { ok: true, data: new Uint8Array(await downloaded.data.arrayBuffer()) };
    }
    storageError = `storage_download_failed:${downloaded.error.message}`;
  }

  try {
    const response = await fetchImpl(artifactUrl, { method: 'GET' });
    if (!response.ok) {
      const httpError = `http_${response.status}`;
      return {
        ok: false,
        error: storageError ? `${storageError};${httpError}` : httpError,
      };
    }
    return { ok: true, data: new Uint8Array(await response.arrayBuffer()) };
  } catch (error) {
    const httpError = error instanceof Error ? error.message : 'fetch_failed';
    return {
      ok: false,
      error: storageError ? `${storageError};${httpError}` : httpError,
    };
  }
}

export async function fetchSnapshotArtifactMeta(
  supabase: SupabaseClient,
  snapshotId: string,
): Promise<
  { ok: true; data: LcaSnapshotArtifactMeta } | { ok: false; error: string; status: number }
> {
  const result = await queryLcaSnapshotCandidates(supabase, {
    scope: 'full_library',
    snapshotId,
    limit: 1,
  });

  if (!result.ok) {
    console.error('query lca_snapshot_artifacts failed', {
      code: result.code,
      snapshot_id: snapshotId,
    });
    return { ok: false, error: 'snapshot_artifact_lookup_failed', status: 500 };
  }

  const row = result.data[0];
  if (!row) {
    return { ok: false, error: 'snapshot_not_ready', status: 404 };
  }

  return {
    ok: true,
    data: {
      snapshot_id: row.snapshotId,
      artifact_url: row.artifact.artifactUrl,
      process_filter: row.processFilter,
    },
  };
}
