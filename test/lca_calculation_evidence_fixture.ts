import {
  LCA_CALCULATION_EVIDENCE_SCHEMA_VERSION,
  LCA_METHOD_FACTOR_SOURCE_SNAPSHOT_SCHEMA_VERSION,
  LCA_STATIC_CACHE_BUNDLE_MANIFEST_PATH,
  LCA_STATIC_CACHE_BUNDLE_MANIFEST_SHA256,
  LCA_STATIC_CACHE_BUNDLE_VERSION,
  LCA_STATIC_CACHE_FACTOR_MANIFEST_SHA256,
  LCA_STATIC_CACHE_METHOD_COUNT,
  LCA_STATIC_CACHE_METHOD_IDENTITY_MANIFEST_SHA256,
  LCA_STATIC_CACHE_METHOD_MANIFEST_SHA256,
  LCA_STATIC_CACHE_SOURCE_SNAPSHOT_SHA256,
  type LcaCalculationEvidenceBinding,
} from '../supabase/functions/_shared/lca_snapshot_scope.ts';

export function buildCalculationEvidenceV2(
  scopeManifestSha256: string,
): LcaCalculationEvidenceBinding {
  return {
    schema_version: LCA_CALCULATION_EVIDENCE_SCHEMA_VERSION,
    scope_manifest_sha256: scopeManifestSha256,
    lcia_method_factor_source: {
      schema_version: LCA_METHOD_FACTOR_SOURCE_SNAPSHOT_SCHEMA_VERSION,
      source_kind: 'static_cache_bundle',
      bundle_manifest_path: LCA_STATIC_CACHE_BUNDLE_MANIFEST_PATH,
      bundle_manifest_sha256: LCA_STATIC_CACHE_BUNDLE_MANIFEST_SHA256,
      bundle_version: LCA_STATIC_CACHE_BUNDLE_VERSION,
      source_snapshot_sha256: LCA_STATIC_CACHE_SOURCE_SNAPSHOT_SHA256,
      method_manifest_sha256: LCA_STATIC_CACHE_METHOD_MANIFEST_SHA256,
      factor_manifest_sha256: LCA_STATIC_CACHE_FACTOR_MANIFEST_SHA256,
      method_identity_manifest_sha256: LCA_STATIC_CACHE_METHOD_IDENTITY_MANIFEST_SHA256,
      method_count: LCA_STATIC_CACHE_METHOD_COUNT,
    },
  };
}
