import { z } from 'zod';
import { authenticateRequest, AuthMethod } from './auth.ts';
import { constantTimeEqual } from './portal_hmac.ts';

export const DEV44_PROJECT_REF = 'submidrhbtknjxfympna';
export const DEV44_ENDPOINT = 'huggingface-pytorch-inference-2026-01-29-18-53-23-705';
export const DEV44_MAX_RECORDS = 44;
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const positiveId = z
  .string()
  .regex(/^[1-9][0-9]{0,18}$/)
  .refine((x) => BigInt(x) <= 9223372036854775807n);
const timestamp = z.string().refine((x) => Number.isFinite(Date.parse(x)));
const entrySchema = z
  .object({
    failureId: positiveId,
    messageId: positiveId,
    id: z.string().regex(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/),
    version: z.string().regex(/^[0-9]{2}\.[0-9]{2}\.[0-9]{3}$/),
    failureMessageSha256: hex,
    failureAt: timestamp,
    failureReason: z.string().regex(/^read_ct reached retry cap [1-9][0-9]*$/),
    readCount: z.number().int().positive(),
    rowXmin: positiveId,
    modifiedAt: timestamp,
    embeddingFtAt: timestamp.nullable(),
    bodyMd5: z.string().regex(/^[a-f0-9]{32}$/),
    bodySha256: hex,
    ownerSha256: hex,
    mdSha256: hex,
    searchSha256: hex,
    inputSha256: hex,
    inputBytes: z.number().int().positive().max(16777216),
    ruleVerification: z.boolean().nullable(),
  })
  .strict();
const manifestSchema = z
  .object({
    schema: z.literal('dev-process-embedding-recovery.manifest.v1'),
    projectRef: z.literal(DEV44_PROJECT_REF),
    pilotFailureId: positiveId,
    entries: z.array(entrySchema).min(1).max(DEV44_MAX_RECORDS),
  })
  .strict();
const configSchema = z
  .object({
    schema: z.literal('dev-process-embedding-recovery.config.v1'),
    enabled: z.literal(true),
    expiresAt: timestamp,
    stage: z.enum(['pilot', 'remaining']),
    manifestSha256: hex,
    manifest: manifestSchema,
    pilotVectorSha256: hex.optional(),
    pilotEmbeddingFtAt: timestamp.optional(),
  })
  .strict();
const wireConfigSchema = configSchema.extend({ manifest: manifestSchema.omit({ entries: true }) });
const requestSchema = z
  .object({
    schema: z.literal('dev-process-embedding-recovery.request.v1'),
    manifestSha256: hex,
    failureId: positiveId,
    operationId: z.string().regex(/^[A-Za-z0-9_-]{16,96}$/),
    mode: z.enum(['recover', 'readback']),
  })
  .strict();

export type DevRecoveryEntry = z.infer<typeof entrySchema>;
export type DevRecoveryConfig = z.infer<typeof configSchema>;
export type DevRecoveryRequest = z.infer<typeof requestSchema>;
export type RecoverySource = {
  entry: DevRecoveryEntry;
  stateCode: number;
  standalone: boolean;
  latest: boolean;
  scopeClear: boolean;
  jsonSync: boolean;
  wireClosed: boolean;
  failureMembers: number;
  queued: number;
  pending: number;
  input: string;
  vector: { dimensions: number; sha256: string; at: string } | null;
};
export type RecoveryWrite = { dimensions: number; sha256: string; at: string };
export interface RecoveryTransaction {
  tryLock(failureId: string): Promise<boolean>;
  read(entry: DevRecoveryEntry, lock: boolean): Promise<RecoverySource | null>;
  write(entry: DevRecoveryEntry, vector: number[]): Promise<RecoveryWrite | null>;
}
export interface RecoveryDatabase {
  transaction<T>(work: (tx: RecoveryTransaction) => Promise<T>): Promise<T>;
}
export type RecoveryEnvironment = (key: string) => string | undefined;
export type RecoveryDependencies = {
  env?: RecoveryEnvironment;
  now?: () => number;
  authenticate?: typeof authenticateRequest;
  database: () => RecoveryDatabase;
  infer: (input: string, signal: AbortSignal) => Promise<number[]>;
};

export class DevRecoveryError extends Error {
  constructor(
    public code: string,
    public status = 409,
  ) {
    super(code);
  }
}

export function canonicalRecoveryJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalRecoveryJson).join(',')}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalRecoveryJson(object[key])}`)
    .join(',')}}`;
}
export async function recoverySha256(text: string): Promise<string> {
  const result = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(result), (x) => x.toString(16).padStart(2, '0')).join('');
}
export function verifyDevRuntime(env: RecoveryEnvironment) {
  const url = new URL(env('SUPABASE_URL') ?? 'https://disabled.invalid');
  if (
    url.origin !== `https://${DEV44_PROJECT_REF}.supabase.co` ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  ) {
    throw new DevRecoveryError('DEV_ONLY', 503);
  }
}
export async function recoveryConfig(
  env: RecoveryEnvironment,
  now: number,
): Promise<DevRecoveryConfig> {
  verifyDevRuntime(env);
  const raw = env('DEV44_RECOVERY_CONFIG') ?? '';
  if (new TextEncoder().encode(raw).byteLength > 4096)
    throw new DevRecoveryError('CONFIG_INVALID', 503);
  let config: DevRecoveryConfig;
  try {
    const wire = wireConfigSchema.parse(JSON.parse(raw));
    const entries = [];
    for (let i = 1; i <= 4; i++) {
      const part = env(`DEV44_RECOVERY_ENTRIES_${i}`) ?? '';
      if (new TextEncoder().encode(part).byteLength > 16384) throw new Error('large manifest part');
      entries.push(...z.array(entrySchema).length(11).parse(JSON.parse(part)));
    }
    config = configSchema.parse({ ...wire, manifest: { ...wire.manifest, entries } });
  } catch {
    throw new DevRecoveryError('CONFIG_INVALID', 503);
  }
  const expires = Date.parse(config.expiresAt);
  if (expires <= now || expires > now + 86400000) throw new DevRecoveryError('CONFIG_EXPIRED', 503);
  const entries = config.manifest.entries;
  if (
    entries.length !== DEV44_MAX_RECORDS ||
    !entries.some((x) => x.failureId === config.manifest.pilotFailureId) ||
    new Set(entries.map((x) => x.failureId)).size !== entries.length ||
    new Set(entries.map((x) => x.messageId)).size !== entries.length ||
    new Set(entries.map((x) => `${x.id}@${x.version}`)).size !== entries.length ||
    entries.some((x, i) => i > 0 && BigInt(entries[i - 1].failureId) >= BigInt(x.failureId)) ||
    (config.stage === 'remaining' && (!config.pilotVectorSha256 || !config.pilotEmbeddingFtAt)) ||
    (await recoverySha256(canonicalRecoveryJson(config.manifest))) !== config.manifestSha256
  ) {
    throw new DevRecoveryError('MANIFEST_INVALID', 503);
  }
  return config;
}
function secret(env: RecoveryEnvironment, name: string): string {
  const value = env(name) ?? '';
  if (!/^[A-Za-z0-9_-]{43,256}$/.test(value)) throw new DevRecoveryError('CONFIG_INVALID', 503);
  return value;
}
async function readRequest(req: Request): Promise<DevRecoveryRequest> {
  if (req.headers.get('content-type')?.split(';')[0].trim() !== 'application/json')
    throw new DevRecoveryError('JSON_REQUIRED', 415);
  const reader = req.body?.getReader();
  if (!reader) throw new DevRecoveryError('REQUEST_INVALID', 400);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let text = '';
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 4096) throw new DevRecoveryError('REQUEST_TOO_LARGE', 413);
      text += decoder.decode(part.value, { stream: true });
    }
    text += decoder.decode();
    return requestSchema.parse(JSON.parse(text));
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (error instanceof DevRecoveryError) throw error;
    throw new DevRecoveryError('REQUEST_INVALID', 400);
  } finally {
    reader.releaseLock();
  }
}
function sameInstant(a: string | null, b: string | null) {
  if (a === null || b === null) return a === b;
  const micros = (raw: string) => {
    const match =
      /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}(?::?\d{2})?)$/.exec(
        raw,
      );
    if (!match) return null;
    const zone = /^[+-]\d{2}$/.test(match[4]) ? `${match[4]}:00` : match[4];
    const milliseconds = Date.parse(`${match[1]}T${match[2]}${zone}`);
    return Number.isFinite(milliseconds)
      ? BigInt(milliseconds) * 1000n + BigInt((match[3] ?? '').padEnd(6, '0'))
      : null;
  };
  const first = micros(a);
  return first !== null && first === micros(b);
}
export async function verifyRecoverySource(source: RecoverySource | null, entry: DevRecoveryEntry) {
  if (!source) throw new DevRecoveryError('SOURCE_MISSING');
  const observed = source.entry;
  for (const key of [
    'failureId',
    'messageId',
    'id',
    'version',
    'failureMessageSha256',
    'failureReason',
    'readCount',
    'bodyMd5',
    'bodySha256',
    'ownerSha256',
    'mdSha256',
    'searchSha256',
    'inputSha256',
    'inputBytes',
    'ruleVerification',
  ] as const) {
    if (entry[key] !== observed[key]) throw new DevRecoveryError('SOURCE_DRIFT');
  }
  if (
    !sameInstant(observed.failureAt, entry.failureAt) ||
    !sameInstant(observed.modifiedAt, entry.modifiedAt) ||
    source.stateCode !== 100 ||
    !source.standalone ||
    !source.latest ||
    !source.scopeClear ||
    !source.jsonSync ||
    !source.wireClosed ||
    source.failureMembers !== 1 ||
    source.queued !== 0 ||
    source.pending !== 0 ||
    new TextEncoder().encode(source.input).byteLength !== entry.inputBytes ||
    (await recoverySha256(source.input)) !== entry.inputSha256
  )
    throw new DevRecoveryError('SOURCE_DRIFT');
  if (
    !source.vector &&
    (observed.rowXmin !== entry.rowXmin ||
      !sameInstant(observed.embeddingFtAt, entry.embeddingFtAt))
  ) {
    throw new DevRecoveryError('SOURCE_DRIFT');
  }
  return source;
}
function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

export function createDevProcessEmbeddingRecovery(deps: RecoveryDependencies) {
  const env = deps.env ?? ((key) => Deno.env.get(key));
  const now = deps.now ?? Date.now;
  const authenticate = deps.authenticate ?? authenticateRequest;
  return async (req: Request): Promise<Response> => {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const abort = new AbortController();
    const cancel = () => abort.abort();
    try {
      if (req.method !== 'POST') throw new DevRecoveryError('METHOD_NOT_ALLOWED', 405);
      const config = await recoveryConfig(env, now());
      const service = secret(env, 'DEV44_SERVICE_API_KEY');
      const guard = secret(env, 'DEV44_RECOVERY_GUARD');
      if (guard === service) throw new DevRecoveryError('CONFIG_INVALID', 503);
      if (
        !constantTimeEqual(
          new TextEncoder().encode(guard),
          new TextEncoder().encode(req.headers.get('x-dev44-recovery-guard') ?? ''),
        )
      )
        throw new DevRecoveryError('AUTH_REQUIRED', 401);
      const auth = await authenticate(req, {
        allowedMethods: [AuthMethod.SERVICE_API_KEY],
        serviceApiKey: service,
      });
      if (!auth.isAuthenticated) return auth.response ?? response({ error: 'AUTH_REQUIRED' }, 401);
      const request = await readRequest(req);
      const entry = config.manifest.entries.find((x) => x.failureId === request.failureId);
      if (!entry || request.manifestSha256 !== config.manifestSha256)
        throw new DevRecoveryError('NOT_DELEGATED', 403);
      const pilot = config.manifest.entries.find(
        (x) => x.failureId === config.manifest.pilotFailureId,
      )!;
      if (request.mode === 'recover' && config.stage === 'pilot' && entry !== pilot)
        throw new DevRecoveryError('PILOT_REQUIRED', 403);
      req.signal.addEventListener('abort', cancel, { once: true });
      if (req.signal.aborted) cancel();
      timeout = setTimeout(cancel, 25000);
      const result = await deps.database().transaction(async (tx) => {
        if (!(await tx.tryLock(entry.failureId))) throw new DevRecoveryError('IN_PROGRESS');
        if (request.mode === 'recover' && config.stage === 'remaining' && entry !== pilot) {
          const proof = await verifyRecoverySource(await tx.read(pilot, false), pilot);
          if (
            !proof.vector ||
            proof.vector.dimensions !== 1024 ||
            proof.vector.sha256 !== config.pilotVectorSha256 ||
            !sameInstant(proof.vector.at, config.pilotEmbeddingFtAt ?? null)
          )
            throw new DevRecoveryError('PILOT_REQUIRED');
        }
        const source = await verifyRecoverySource(await tx.read(entry, true), entry);
        const base = {
          schema: 'dev-process-embedding-recovery.receipt.v1',
          operationId: request.operationId,
          manifestSha256: config.manifestSha256,
          failureId: entry.failureId,
          messageId: entry.messageId,
          inputSha256: entry.inputSha256,
        };
        if (source.vector || request.mode === 'readback')
          return {
            ...base,
            status: source.vector ? 'already_present' : 'not_recovered',
            wrote: false,
            vector: source.vector,
          };
        if (abort.signal.aborted) throw new DevRecoveryError('DEADLINE', 504);
        const vector = await deps.infer(source.input, abort.signal);
        if (
          vector.length !== 1024 ||
          !vector.every((x) => Number.isFinite(x)) ||
          !vector.some((x) => x !== 0)
        )
          throw new DevRecoveryError('VECTOR_INVALID', 502);
        if (abort.signal.aborted || now() >= Date.parse(config.expiresAt))
          throw new DevRecoveryError('DEADLINE', 504);
        const updated = await tx.write(entry, vector);
        if (!updated || updated.dimensions !== 1024) throw new DevRecoveryError('WRITE_REFUSED');
        return { ...base, status: 'recovered', wrote: true, vector: updated };
      });
      return response(result);
    } catch (error) {
      if (error instanceof DevRecoveryError) return response({ error: error.code }, error.status);
      return response({ error: 'RECOVERY_UNAVAILABLE' }, 503);
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
      req.signal.removeEventListener('abort', cancel);
    }
  };
}
