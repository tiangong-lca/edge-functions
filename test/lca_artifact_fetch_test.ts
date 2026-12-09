import { assertEquals } from 'jsr:@std/assert';
import type { SupabaseClient } from '@supabase/supabase-js@2';

import {
  deriveSnapshotIndexUrl,
  fetchLcaArtifactBytes,
  fetchLcaArtifactJson,
  fetchSnapshotArtifactMeta,
  parseStoragePathFromArtifactUrl,
} from '../supabase/functions/_shared/lca_artifact_fetch.ts';

Deno.test('deriveSnapshotIndexUrl and parseStoragePathFromArtifactUrl parse canonical URLs', () => {
  assertEquals(
    deriveSnapshotIndexUrl('https://example.supabase.co/storage/v1/s3/lca/snap-1/snapshot.bin'),
    'https://example.supabase.co/storage/v1/s3/lca/snap-1/snapshot-index-v1.json',
  );
  assertEquals(deriveSnapshotIndexUrl('snap-1'), 'snap-1/snapshot-index-v1.json');

  assertEquals(
    parseStoragePathFromArtifactUrl(
      'https://example.supabase.co/storage/v1/s3/lca-artifacts/snapshots/snap%201/index.json',
    ),
    { bucket: 'lca-artifacts', objectPath: 'snapshots/snap 1/index.json' },
  );
  assertEquals(parseStoragePathFromArtifactUrl('https://cdn.example.com/public/index.json'), null);
  assertEquals(parseStoragePathFromArtifactUrl('not a url'), null);
  assertEquals(
    parseStoragePathFromArtifactUrl('https://example.supabase.co/storage/v1/s3/bucket-only'),
    null,
  );
});

Deno.test(
  'fetchLcaArtifactJson and fetchLcaArtifactBytes use storage first and fall back to HTTP cleanly',
  async () => {
    const storageUrl = 'https://example.supabase.co/storage/v1/s3/lca/snap/index.json';

    // Storage download succeeds: HTTP fetch is not called.
    {
      let httpCalls = 0;
      const supabase = {
        storage: {
          from(bucket: string) {
            assertEquals(bucket, 'lca');
            return {
              download(path: string) {
                assertEquals(path, 'snap/index.json');
                return Promise.resolve({
                  data: new Blob([JSON.stringify({ ok: true })]),
                  error: null,
                });
              },
            };
          },
        },
      } as unknown as SupabaseClient;

      const jsonRes = await fetchLcaArtifactJson<{ ok: boolean }>(supabase, storageUrl, () => {
        httpCalls += 1;
        return Promise.resolve(new Response('unexpected', { status: 500 }));
      });
      assertEquals(jsonRes, { ok: true, data: { ok: true } });
      assertEquals(httpCalls, 0);

      const bytesRes = await fetchLcaArtifactBytes(supabase, storageUrl, () => {
        httpCalls += 1;
        return Promise.resolve(new Response('unexpected', { status: 500 }));
      });
      assertEquals(bytesRes.ok, true);
      if (bytesRes.ok) {
        assertEquals(new TextDecoder().decode(bytesRes.data), '{"ok":true}');
      }
      assertEquals(httpCalls, 0);
    }

    // Storage JSON parse failure returns json_parse_failed without HTTP fallback.
    {
      let httpCalls = 0;
      const supabase = {
        storage: {
          from() {
            return {
              download() {
                return Promise.resolve({ data: new Blob(['{broken']), error: null });
              },
            };
          },
        },
      } as unknown as SupabaseClient;

      const res = await fetchLcaArtifactJson(supabase, storageUrl, () => {
        httpCalls += 1;
        return Promise.resolve(new Response('{}', { status: 200 }));
      });
      assertEquals(res.ok, false);
      if (!res.ok) {
        assertEquals(res.error.startsWith('json_parse_failed:'), true);
      }
      assertEquals(httpCalls, 0);
    }

    // Storage failure falls back to HTTP, and combined failures preserve both causes.
    {
      const supabase = {
        storage: {
          from() {
            return {
              download() {
                return Promise.resolve({ data: null, error: { message: 'object_missing' } });
              },
            };
          },
        },
      } as unknown as SupabaseClient;

      const fallbackOk = await fetchLcaArtifactJson<{ from: string }>(supabase, storageUrl, () =>
        Promise.resolve(new Response(JSON.stringify({ from: 'http' }), { status: 200 })),
      );
      assertEquals(fallbackOk, { ok: true, data: { from: 'http' } });

      const bothFailedJson = await fetchLcaArtifactJson(supabase, storageUrl, () =>
        Promise.resolve(new Response('nope', { status: 404 })),
      );
      assertEquals(bothFailedJson, {
        ok: false,
        error: 'storage_download_failed:object_missing;http_404',
      });

      const bothFailedBytes = await fetchLcaArtifactBytes(supabase, storageUrl, () =>
        Promise.resolve(new Response('nope', { status: 503 })),
      );
      assertEquals(bothFailedBytes, {
        ok: false,
        error: 'storage_download_failed:object_missing;http_503',
      });
    }
  },
);

Deno.test(
  'fetchSnapshotArtifactMeta maps candidate rows, missing snapshots, and RPC failures',
  async () => {
    const okClient = {
      rpc(fn: string, args: Record<string, unknown>) {
        assertEquals(fn, 'svc_lca_snapshot_candidates');
        assertEquals(args.p_snapshot_id, 'snap-1');
        return Promise.resolve({
          data: {
            ok: true,
            data: [
              {
                snapshotId: 'snap-1',
                scope: 'full_library',
                processFilter: { all_states: false },
                createdAt: '2026-12-07T00:00:00Z',
                isActive: true,
                artifact: {
                  artifactUrl: 'https://example.supabase.co/storage/v1/s3/lca/snap-1/a.bin',
                },
              },
            ],
          },
          error: null,
        });
      },
    } as unknown as SupabaseClient;

    assertEquals(await fetchSnapshotArtifactMeta(okClient, 'snap-1'), {
      ok: true,
      data: {
        snapshot_id: 'snap-1',
        artifact_url: 'https://example.supabase.co/storage/v1/s3/lca/snap-1/a.bin',
        process_filter: { all_states: false },
      },
    });

    const emptyClient = {
      rpc: () => Promise.resolve({ data: { ok: true, data: [] }, error: null }),
    } as unknown as SupabaseClient;
    assertEquals(await fetchSnapshotArtifactMeta(emptyClient, 'snap-missing'), {
      ok: false,
      error: 'snapshot_not_ready',
      status: 404,
    });

    const errorClient = {
      rpc: () => Promise.resolve({ data: null, error: { code: 'XX000', message: 'boom' } }),
    } as unknown as SupabaseClient;
    assertEquals(await fetchSnapshotArtifactMeta(errorClient, 'snap-err'), {
      ok: false,
      error: 'snapshot_artifact_lookup_failed',
      status: 500,
    });
  },
);
