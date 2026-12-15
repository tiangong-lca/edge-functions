'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const scriptPath = path.join(__dirname, 'deno-check-all.cjs');

test('checks the exact inventory in bounded shared graph batches', () => {
  const source = fs.readFileSync(scriptPath, 'utf8');
  assert.match(source, /module\.exports\s*=/u);

  const { MAX_ROOTS_PER_BATCH, buildCheckBatches, discoverTargets, runDenoChecks } = require(
    scriptPath,
  );
  const targets = discoverTargets();

  assert.equal(targets.length, 203);
  assert.ok(targets.includes('test/dev_flow_embedding_recovery_test.ts'));
  assert.ok(targets.includes('test/dev_flow_embedding_recovery_db_test.ts'));
  assert.ok(targets.includes('supabase/functions/dev_flow_embedding_recovery/index.ts'));
  assert.ok(targets.includes('test/lca_historical_read_test.ts'));
  assert.ok(targets.includes('test/embedding_ft_queue_test.ts'));
  assert.ok(targets.includes('test/runtime_sdk_wire_test.ts'));
  assert.ok(targets.includes('test/dev_process_embedding_recovery_test.ts'));
  assert.ok(targets.includes('supabase/functions/dev_process_embedding_recovery/index.ts'));
  assert.ok(targets.includes('test/supabase_sdk_wire_test.ts'));
  assert.ok(targets.includes('test/zod_consumer_compatibility_test.ts'));
  assert.deepEqual(targets, [...new Set(targets)].sort());
  assert.equal(
    targets.some((target) => target.includes('/antchain_')),
    false,
  );
  // Includes published-result query authorization and transport proof (#513) and Phase-2 tests (#628).
  assert.equal(targets.filter((target) => target.startsWith('test/')).length, 121);
  assert.ok(targets.includes('test/identity_center_handlers_test.ts'));
  assert.ok(targets.includes('test/lca_artifact_fetch_test.ts'));
  assert.equal(targets.includes('test/update_data_review_guard_test.ts'), false);
  assert.ok(targets.includes('test/app_dataset_save_draft_batch_test.ts'));
  assert.ok(targets.includes('test/result_query_v2_test.ts'));
  assert.ok(targets.includes('test/portal_index_dispatch_test.ts'));
  assert.ok(targets.includes('test/lca_study_api_v1_contract_test.ts'));
  assert.ok(targets.includes('test/study_runtime_test.ts'));
  assert.ok(targets.includes('test/study_reporting_test.ts'));
  assert.ok(targets.includes('test/study_method_owner_test.ts'));
  assert.ok(targets.includes('test/study_review_contract_test.ts'));
  assert.ok(targets.includes('test/study_review_runtime_test.ts'));
  assert.ok(targets.includes('test/study_reporting_fixture.ts'));
  for (const name of [
    'contract_test',
    'facts_test',
    'fixture',
    'numeric_test',
    'review_fixture',
    'review_runtime_test',
    'runtime_test',
  ])
    assert.ok(targets.includes(`test/study_advanced_${name}.ts`));
  assert.ok(targets.includes('supabase/functions/app_dataset_save_draft_batch/index.ts'));
  assert.ok(targets.includes('supabase/functions/app_lca_study/index.ts'));
  assert.ok(targets.includes('supabase/functions/dispatch_portal_index_notifications/index.ts'));

  const batches = buildCheckBatches(targets);
  assert.equal(MAX_ROOTS_PER_BATCH, 200);
  assert.deepEqual(
    batches.map((batch) => batch.length),
    [200, 3],
  );
  assert.deepEqual(batches.flat(), targets);

  const calls = [];
  const status = runDenoChecks({
    logger: () => {},
    spawnSyncImpl(command, args, options) {
      calls.push({ command, args, options });
      return { status: 0 };
    },
  });
  assert.equal(status, 0);
  assert.equal(calls.length, batches.length);
  for (const [index, { command, args, options }] of calls.entries()) {
    assert.equal(command, 'deno');
    assert.deepEqual(args, [
      'check',
      '--config',
      path.join('supabase', 'functions', 'deno.json'),
      ...batches[index],
    ]);
    assert.equal(options.cwd, path.resolve(__dirname, '..'));
    assert.equal(options.stdio, 'inherit');
  }
  let attempts = 0;
  assert.equal(
    runDenoChecks({
      logger: () => {},
      spawnSyncImpl: () => ({ status: ++attempts === 2 ? 29 : 0 }),
    }),
    29,
  );
  assert.equal(attempts, 2);
});
