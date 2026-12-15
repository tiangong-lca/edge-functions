#!/usr/bin/env node

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const validTargets = new Set(['dev', 'main']);
const disposableR0Function = 'portal_r0_hmac_verify_v1';
const devOnlyFunctions = new Set(['dev_process_embedding_recovery', 'dev_flow_embedding_recovery']);
const localOnlyFunctions = new Set(['embedding_ft_local']);
const disabledFunctionPrefixes = ['antchain_'];

function main(options = {}) {
  const [target, ...functionNames] = options.argv ?? process.argv.slice(2);
  const run = Object.hasOwn(options, 'spawnSyncImpl') ? options.spawnSyncImpl : spawnSync;
  if (typeof run !== 'function') throw new TypeError('spawnSyncImpl must be a function');
  const environment = options.environment ?? process.env;

  if (!validTargets.has(target) || functionNames.length === 0) {
    console.error('Usage: pnpm deploy:<dev|main> <function-name> [more-function-names...]');
    return 1;
  }

  if (target !== 'dev' && functionNames.some((name) => devOnlyFunctions.has(name))) {
    console.error('Temporary embedding recovery is available only on Dev.');
    return 1;
  }

  if (functionNames.includes(disposableR0Function)) {
    console.error('Disposable Portal R0 can only use the dedicated Preview/test deploy guard.');
    return 1;
  }

  const blockedLocalOnly = functionNames.filter((name) => localOnlyFunctions.has(name));
  if (blockedLocalOnly.length > 0) {
    console.error(
      `Local-only functions cannot be deployed remotely: ${blockedLocalOnly.join(', ')}.`,
    );
    return 1;
  }

  const blockedDisabled = functionNames.filter((name) =>
    disabledFunctionPrefixes.some((prefix) => name.startsWith(prefix)),
  );
  if (blockedDisabled.length > 0) {
    console.error(
      `Retired/disabled functions cannot be deployed remotely: ${blockedDisabled.join(', ')}.`,
    );
    return 1;
  }

  const repoRoot = path.resolve(__dirname, '..');
  const packageJson = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  const cliVersion = packageJson.config?.supabaseCliVersion;
  const installedCliVersion = packageJson.devDependencies?.supabase;
  const projectRefs = {
    dev: packageJson.config?.supabaseProjectRefDev,
    main: packageJson.config?.supabaseProjectRefMain,
  };
  const projectRef = projectRefs[target];

  if (!cliVersion || installedCliVersion !== cliVersion || !projectRef) {
    console.error('Missing Supabase CLI version or project ref config in package.json.');
    return 1;
  }

  for (const functionName of functionNames) {
    console.log(`[deploy:${target}] ${functionName} -> ${projectRef}`);
    const result = run(
      'pnpm',
      [
        'exec',
        'supabase',
        'functions',
        'deploy',
        functionName,
        `--remote=${projectRef}`,
        '--no-verify-jwt',
        '--import-map',
        path.join('supabase', 'functions', 'deno.json'),
      ],
      {
        cwd: repoRoot,
        stdio: 'inherit',
        env: environment,
      },
    );

    if (result.status !== 0) return result.status ?? 1;
  }
  return 0;
}

module.exports = { main };
if (require.main === module) process.exitCode = main();
