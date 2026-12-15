import {
  historicalBinding,
  recheckHistoricalBinding,
  privateHistoricalBytes,
  record,
  historicalError,
  historicalStoragePath,
  type HistoricalClient,
} from '../_shared/lca_historical_read.ts';
import { queryLcaSnapshotCandidates } from '../_shared/lca_snapshot_capabilities.ts';
import { deriveSnapshotIndexUrl } from '../_shared/lca_artifact_fetch.ts';
import {
  parseAllUnitQueryArtifact,
  readProcessImpactRow,
  readImpactColumn,
} from '../_shared/lca_all_unit_query_artifact.ts';
import { corsHeaders } from '../_shared/cors.ts';

export async function historicalQuery(
  client: HistoricalClient,
  actor: string,
  body: Record<string, unknown>,
  trusted?: string,
) {
  try {
    const allowed = [
      'original_result_id',
      'mode',
      'scope',
      'snapshot_id',
      'allow_fallback',
      'process_id',
      'process_version',
      'impact_id',
    ];
    if (
      Object.keys(body).some((k) => !allowed.includes(k)) ||
      body.allow_fallback !== false ||
      (body.scope !== undefined && body.scope !== 'full_library')
    )
      return historicalError(400);
    if (body.mode !== 'process_all_impacts' && body.mode !== 'processes_one_impact')
      return historicalError(400);
    const bound = await historicalBinding(client, actor, body.original_result_id);
    if (
      bound.job.jobKind !== 'lca.solve_all_unit' ||
      (body.snapshot_id !== undefined && body.snapshot_id !== bound.result.snapshotId)
    )
      return historicalError();
    const sid = String(bound.result.snapshotId);
    const found = await queryLcaSnapshotCandidates(client, {
      scope: 'full_library',
      snapshotId: sid,
      limit: 1,
    });
    if (!found.ok || found.data.length !== 1 || found.data[0].snapshotId !== sid)
      return historicalError();
    const a = found.data[0].artifact;
    if (typeof a.snapshotIndexSha256 !== 'string') return historicalError();
    const index = record(
      JSON.parse(
        new TextDecoder().decode(
          await privateHistoricalBytes(
            client,
            deriveSnapshotIndexUrl(a.artifactUrl),
            sid,
            undefined,
            a.snapshotIndexSha256,
            trusted,
          ),
        ),
      ),
    );
    if (
      index.snapshot_id !== sid ||
      index.process_count !== a.processCount ||
      index.impact_count !== a.impactCount ||
      !Array.isArray(index.process_map) ||
      !Array.isArray(index.impact_map) ||
      index.process_map.length !== a.processCount ||
      index.impact_map.length !== a.impactCount
    )
      return historicalError();
    const response = await client.rpc('svc_lca_latest_all_unit_result', {
      p_snapshot_id: sid,
      p_requested_by: actor,
    });
    const envelope = record(response.data),
      row = record(envelope.data);
    if (
      response.error ||
      envelope.ok !== true ||
      row.resultId !== bound.result.resultId ||
      row.snapshotId !== sid ||
      row.status !== 'ready' ||
      row.jobId !== bound.job.legacyJobId ||
      row.workerJobId !== bound.job.workerJobId ||
      historicalStoragePath(row.queryArtifactUrl, sid, trusted).path !==
        `lca_results/snapshots/${sid}/jobs/${bound.job.legacyJobId}/solve_all_unit_query.json` ||
      row.queryArtifactFormat !== 'all-unit-query:v2' ||
      row.queryArtifactByteSize === undefined ||
      row.queryArtifactSha256 === undefined
    )
      return historicalError();
    const q = record(
      JSON.parse(
        new TextDecoder().decode(
          await privateHistoricalBytes(
            client,
            row.queryArtifactUrl,
            sid,
            row.queryArtifactByteSize,
            row.queryArtifactSha256,
            trusted,
          ),
        ),
      ),
    );
    const bundle = record(q.calculationBundle),
      evidence = record(record(bound.result.diagnostics).calculation_bundle);
    if (
      q.jobId !== bound.job.legacyJobId ||
      bundle.calculationId !== bound.job.legacyJobId ||
      Object.keys(bundle).sort().join() !== Object.keys(evidence).sort().join() ||
      Object.keys(bundle).some((k) => bundle[k] !== evidence[k])
    )
      return historicalError();
    if (bundle.manifestByteSize === undefined || bundle.manifestSha256 === undefined)
      return historicalError();
    const bundleScope = {
      jobId: String(bound.job.legacyJobId),
      hash: String(bundle.bundleContentHash),
    };
    await privateHistoricalBytes(
      client,
      bundle.manifestUrl,
      sid,
      bundle.manifestByteSize,
      bundle.manifestSha256,
      trusted,
      bundleScope,
    );
    const impacts = index.impact_map
      .map(record)
      .sort((a, b) => Number(a.impact_index) - Number(b.impact_index));
    const processes = index.process_map
      .map(record)
      .sort((a, b) => Number(a.process_index) - Number(b.process_index));
    if (
      impacts.some((x, i) => x.impact_index !== i || typeof x.impact_id !== 'string') ||
      processes.some((x, i) => x.process_index !== i || typeof x.process_id !== 'string')
    )
      return historicalError();
    const parsed = parseAllUnitQueryArtifact(q, {
      expectedFormat: 'all-unit-query:v2',
      snapshotId: sid,
      processCount: Number(index.process_count),
      impacts: impacts as { impact_id: string; impact_index: number }[],
    });
    if (!parsed.ok) return historicalError();
    const fetchBytes = async (url: string) => ({
      ok: true as const,
      data: await privateHistoricalBytes(
        client,
        url,
        sid,
        undefined,
        undefined,
        trusted,
        bundleScope,
      ),
    });
    let values: unknown;
    if (body.mode === 'process_all_impacts') {
      const selected = processes.filter(
        (p) =>
          p.process_id === body.process_id &&
          (body.process_version === undefined || p.process_version === body.process_version),
      );
      if (selected.length !== 1) return historicalError(400);
      const read = await readProcessImpactRow(
        parsed.data,
        impacts as { impact_id: string; impact_index: number }[],
        Number(selected[0].process_index),
        fetchBytes,
      );
      if (!read.ok) return historicalError();
      values = impacts.map((p, i) => ({ ...p, value: read.data[i] }));
    } else if (body.mode === 'processes_one_impact') {
      const selected = impacts.filter((p) => p.impact_id === body.impact_id);
      if (selected.length !== 1) return historicalError(400);
      const read = await readImpactColumn(
        parsed.data,
        impacts as { impact_id: string; impact_index: number }[],
        Number(selected[0].impact_index),
        null,
        fetchBytes,
      );
      if (!read.ok) return historicalError();
      values = processes.map((p) => ({ ...p, value: read.data.get(Number(p.process_index)) }));
    } else return historicalError(400);
    await recheckHistoricalBinding(client, bound);
    return new Response(
      JSON.stringify({
        historical: true,
        original_result_id: body.original_result_id,
        result_id: bound.result.resultId,
        snapshot_id: sid,
        mode: body.mode,
        fallback_used: false,
        values,
      }),
      {
        headers: {
          ...corsHeaders,
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
        },
      },
    );
  } catch {
    return historicalError();
  }
}
