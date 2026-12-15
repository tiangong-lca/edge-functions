import { z } from 'zod';
import { authenticateRequest, AuthMethod } from './auth.ts';
import { constantTimeEqual } from './portal_hmac.ts';
import { DEV44_PROJECT_REF, verifyDevRuntime } from './dev_process_embedding_recovery.ts';

export const DEV_FLOW_MAX_ENTRIES = 49521;
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const identifier = z
  .string()
  .regex(/^[1-9][0-9]{0,18}$/)
  .refine((s) => BigInt(s) <= 9223372036854775807n);
const stamp = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}(?::?\d{2})?)$/)
  .refine((s) => Number.isFinite(Date.parse(s)));
const operationId = z.string().regex(/^[A-Za-z0-9_-]{16,96}$/);
const entrySchema = z
  .object({
    id: z.string().regex(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/),
    version: z.string().regex(/^\d{2}\.\d{2}\.\d{3}$/),
    rowXmin: identifier,
    modifiedAt: stamp,
    embeddingFtAt: stamp.nullable(),
    bodySha256: hex,
    ownerSha256: hex,
    inputSha256: hex,
    inputBytes: z.number().int().positive().max(16777216),
    searchSha256: hex.nullable(),
    ruleVerification: z.boolean().nullable(),
    scopeSha256: hex,
    messages: z
      .array(
        z
          .object({
            messageId: identifier,
            rowXmin: identifier,
            messageSha256: hex,
            visibleAt: stamp,
            readCount: z.literal(0),
          })
          .strict(),
      )
      .max(2),
    failure: z
      .object({
        failureId: identifier,
        messageId: identifier,
        messageSha256: hex,
        failedAt: stamp,
        readCount: z.number().int().positive().max(2147483647),
        reason: z.string().regex(/^read_ct reached retry cap [1-9][0-9]{0,8}$/),
      })
      .strict()
      .nullable(),
  })
  .strict()
  .superRefine((entry, ctx) => {
    if (
      (!entry.messages.length && !entry.failure) ||
      new Set(entry.messages.map((m) => m.messageId)).size !== entry.messages.length ||
      entry.messages.some(
        (m, i) => i > 0 && BigInt(entry.messages[i - 1].messageId) >= BigInt(m.messageId),
      )
    ) {
      ctx.addIssue({ code: 'custom', message: 'Exact ordered queue identity required' });
    }
  });
const vectorSchema = z.object({ dimensions: z.literal(1024), sha256: hex, at: stamp }).strict();
const receiptSchema = z
  .object({
    schema: z.literal('dev-flow-embedding-recovery.receipt.v1'),
    operationId,
    manifestRoot: hex,
    entrySha256: hex,
    inputSha256: hex,
    status: z.literal('recovered'),
    wrote: z.literal(true),
    vector: vectorSchema,
  })
  .strict();
const configSchema = z
  .object({
    schema: z.literal('dev-flow-embedding-recovery.config.v1'),
    enabled: z.literal(true),
    projectRef: z.literal(DEV44_PROJECT_REF),
    issuedAt: stamp,
    expiresAt: stamp,
    stage: z.enum(['pilot', 'remaining']),
    manifestRoot: hex,
    entryCount: z.number().int().min(1).max(DEV_FLOW_MAX_ENTRIES),
    pilot: z
      .object({ entry: entrySchema, receipt: receiptSchema, receiptSha256: hex, signature: hex })
      .strict()
      .optional(),
  })
  .strict();
const proofSchema = z
  .object({ index: z.number().int().min(0), siblings: z.array(hex).max(16) })
  .strict();
const requestSchema = z
  .object({
    schema: z.literal('dev-flow-embedding-recovery.request.v1'),
    operationId,
    manifestRoot: hex,
    mode: z.enum(['recover', 'readback']),
    entry: entrySchema,
    proof: proofSchema,
  })
  .strict();

export type FlowEntry = z.infer<typeof entrySchema>;
export type FlowVector = z.infer<typeof vectorSchema>;
export type FlowMode = 'recover' | 'readback';
export type FlowRecoveryEnv = (name: string) => string | undefined;
export type FlowObservation = { input: string; vector: null | FlowVector };
export interface FlowRecoveryTransaction {
  read(entry: FlowEntry, mode: FlowMode): Promise<FlowObservation>;
  write(entry: FlowEntry, vector: number[]): Promise<FlowVector>;
}
export interface FlowRecoveryDatabase {
  transaction<T>(work: (tx: FlowRecoveryTransaction) => Promise<T>): Promise<T>;
}
export class FlowRecoveryError extends Error {
  constructor(
    public readonly code: string,
    public readonly status = 409,
  ) {
    super(code);
  }
}
export type FlowRecoveryConfig = z.infer<typeof configSchema>;
export type FlowRecoveryRequest = z.infer<typeof requestSchema>;
export type FlowRecoveryDependencies = {
  env?: FlowRecoveryEnv;
  now?: () => number;
  deadlineMs?: number;
  authenticate?: typeof authenticateRequest;
  database: () => FlowRecoveryDatabase;
  infer: (input: string, signal: AbortSignal) => Promise<number[]>;
};

export function canonicalFlowRecoveryJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalFlowRecoveryJson).join(',')}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalFlowRecoveryJson(object[k])}`)
    .join(',')}}`;
}
export async function flowRecoverySha256(text: string): Promise<string> {
  const bytes = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)),
  );
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
export const flowRecoveryEntryHash = (entry: FlowEntry) =>
  flowRecoverySha256(canonicalFlowRecoveryJson(entry));
export const flowRecoveryLeaf = (entry: FlowEntry) =>
  flowRecoverySha256(`dev-flow-recovery.leaf.v1\n${canonicalFlowRecoveryJson(entry)}`);
export const flowRecoveryNode = (left: string, right: string) =>
  flowRecoverySha256(`dev-flow-recovery.node.v1\n${left}${right}`);

export async function verifyFlowRecoveryMembership(
  entry: FlowEntry,
  proof: z.infer<typeof proofSchema>,
  count: number,
  root: string,
): Promise<void> {
  if (proof.index >= count || proof.siblings.length !== Math.ceil(Math.log2(count)))
    throw new FlowRecoveryError('NOT_DELEGATED', 403);
  let current = await flowRecoveryLeaf(entry),
    index = proof.index,
    width = count;
  for (const sibling of proof.siblings) {
    if (index % 2 === 0 && index + 1 >= width && sibling !== current)
      throw new FlowRecoveryError('NOT_DELEGATED', 403);
    current =
      index % 2
        ? await flowRecoveryNode(sibling, current)
        : await flowRecoveryNode(current, sibling);
    index = Math.floor(index / 2);
    width = Math.ceil(width / 2);
  }
  if (current !== root) throw new FlowRecoveryError('NOT_DELEGATED', 403);
}
async function signature(secret: string, receipt: unknown): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signed = new Uint8Array(
    await crypto.subtle.sign(
      'HMAC',
      key,
      new TextEncoder().encode(
        `dev-flow-recovery.receipt.v1\n${canonicalFlowRecoveryJson(receipt)}`,
      ),
    ),
  );
  return Array.from(signed, (b) => b.toString(16).padStart(2, '0')).join('');
}
function equal(a: string, b: string) {
  return constantTimeEqual(new TextEncoder().encode(a), new TextEncoder().encode(b));
}
function secret(env: FlowRecoveryEnv, name: string) {
  const raw = env(name) ?? '';
  if (!/^[A-Za-z0-9_-]{43,256}$/.test(raw)) throw new FlowRecoveryError('CONFIG_INVALID', 503);
  return raw;
}
export async function flowRecoveryConfig(
  env: FlowRecoveryEnv,
  now: number,
): Promise<FlowRecoveryConfig> {
  try {
    verifyDevRuntime(env);
  } catch {
    throw new FlowRecoveryError('DEV_ONLY', 503);
  }
  const raw = env('DEV_FLOW_RECOVERY_CONFIG') ?? '';
  let config: FlowRecoveryConfig;
  try {
    if (new TextEncoder().encode(raw).length > 32768) throw new Error();
    config = configSchema.parse(JSON.parse(raw));
  } catch {
    throw new FlowRecoveryError('CONFIG_INVALID', 503);
  }
  const issued = Date.parse(config.issuedAt),
    expires = Date.parse(config.expiresAt);
  if (
    !Number.isFinite(now) ||
    issued > now ||
    expires <= now ||
    expires - issued > 86400000 ||
    expires <= issued
  )
    throw new FlowRecoveryError('CONFIG_EXPIRED', 503);
  if (config.stage === 'pilot' ? config.entryCount !== 1 || !!config.pilot : !config.pilot)
    throw new FlowRecoveryError('PILOT_REQUIRED', 503);
  return config;
}
async function readRequest(req: Request, signal: AbortSignal): Promise<FlowRecoveryRequest> {
  if (req.headers.get('content-type')?.split(';')[0].trim() !== 'application/json')
    throw new FlowRecoveryError('JSON_REQUIRED', 415);
  const reader = req.body?.getReader();
  if (!reader) throw new FlowRecoveryError('REQUEST_INVALID', 400);
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  if (signal.aborted) cancel();
  let length = 0,
    text = '';
  const decoder = new TextDecoder('utf-8', { fatal: true });
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.length;
      if (length > 65536) throw new FlowRecoveryError('REQUEST_TOO_LARGE', 413);
      text += decoder.decode(part.value, { stream: true });
    }
    text += decoder.decode();
    return requestSchema.parse(JSON.parse(text));
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (error instanceof FlowRecoveryError) throw error;
    throw new FlowRecoveryError('REQUEST_INVALID', 400);
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}
function vector(value: unknown): FlowVector {
  const parsed = vectorSchema.safeParse(value);
  if (!parsed.success) throw new FlowRecoveryError('VECTOR_INVALID', 502);
  return parsed.data;
}
async function verifyInput(source: FlowObservation, entry: FlowEntry): Promise<void> {
  if (
    new TextEncoder().encode(source.input).length !== entry.inputBytes ||
    (await flowRecoverySha256(source.input)) !== entry.inputSha256
  )
    throw new FlowRecoveryError('SOURCE_DRIFT');
  if (source.vector) vector(source.vector);
}
function bounded<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const cancel = () => reject(new FlowRecoveryError('DEADLINE', 504));
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
  });
}
const response = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

export function createDevFlowEmbeddingRecovery(deps: FlowRecoveryDependencies) {
  const env = deps.env ?? ((name) => Deno.env.get(name)),
    now = deps.now ?? Date.now;
  const authenticate = deps.authenticate ?? authenticateRequest;
  return async (req: Request): Promise<Response> => {
    const abort = new AbortController(),
      cancel = () => abort.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (req.method !== 'POST') throw new FlowRecoveryError('METHOD_NOT_ALLOWED', 405);
      const config = await flowRecoveryConfig(env, now());
      const service = secret(env, 'DEV_FLOW_SERVICE_API_KEY'),
        guard = secret(env, 'DEV_FLOW_RECOVERY_GUARD');
      if (service === guard) throw new FlowRecoveryError('CONFIG_INVALID', 503);
      if (!equal(guard, req.headers.get('x-dev-flow-recovery-guard') ?? ''))
        throw new FlowRecoveryError('AUTH_REQUIRED', 401);
      const auth = await authenticate(req, {
        allowedMethods: [AuthMethod.SERVICE_API_KEY],
        serviceApiKey: service,
      });
      if (!auth.isAuthenticated) throw new FlowRecoveryError('AUTH_REQUIRED', 401);
      req.signal.addEventListener('abort', cancel, { once: true });
      if (req.signal.aborted) cancel();
      timer = setTimeout(cancel, Math.min(25000, Math.max(1, deps.deadlineMs ?? 25000)));
      const request = await bounded(readRequest(req, abort.signal), abort.signal);
      if (request.manifestRoot !== config.manifestRoot)
        throw new FlowRecoveryError('NOT_DELEGATED', 403);
      await verifyFlowRecoveryMembership(
        request.entry,
        request.proof,
        config.entryCount,
        config.manifestRoot,
      );
      if (
        config.stage === 'pilot' &&
        (request.entry.messages.length !== 1 || request.entry.failure)
      )
        throw new FlowRecoveryError('PILOT_REQUIRED', 403);
      if (config.pilot) {
        const p = config.pilot,
          receipt = p.receipt;
        if (
          receipt.entrySha256 !== (await flowRecoveryEntryHash(p.entry)) ||
          receipt.inputSha256 !== p.entry.inputSha256 ||
          receipt.manifestRoot !== (await flowRecoveryLeaf(p.entry)) ||
          p.receiptSha256 !== (await flowRecoverySha256(canonicalFlowRecoveryJson(receipt))) ||
          !equal(p.signature, await signature(guard, receipt))
        )
          throw new FlowRecoveryError('PILOT_REQUIRED', 403);
      }
      // Drain SQL work before leaving the callback. Rejecting a race with a query
      // could otherwise queue ROLLBACK while the adapter is still issuing SQL.
      const requireTime = () => {
        if (abort.signal.aborted || now() >= Date.parse(config.expiresAt))
          throw new FlowRecoveryError('DEADLINE', 504);
      };
      requireTime();
      const result = await deps.database().transaction(async (tx) => {
        requireTime();
        if (config.pilot) {
          const p = config.pilot,
            observed = await tx.read(p.entry, 'readback');
          await verifyInput(observed, p.entry);
          requireTime();
          if (
            canonicalFlowRecoveryJson(observed.vector) !==
            canonicalFlowRecoveryJson(p.receipt.vector)
          )
            throw new FlowRecoveryError('PILOT_REQUIRED', 409);
        }
        const source = await tx.read(request.entry, request.mode);
        await verifyInput(source, request.entry);
        requireTime();
        const base = {
          schema: 'dev-flow-embedding-recovery.receipt.v1',
          operationId: request.operationId,
          manifestRoot: config.manifestRoot,
          entrySha256: await flowRecoveryEntryHash(request.entry),
          inputSha256: request.entry.inputSha256,
        };
        if (source.vector || request.mode === 'readback')
          return {
            ...base,
            status: source.vector ? 'already_present' : 'not_recovered',
            wrote: false,
            vector: source.vector,
          };
        if (abort.signal.aborted) throw new FlowRecoveryError('DEADLINE', 504);
        const values = await bounded(deps.infer(source.input, abort.signal), abort.signal);
        if (
          !Array.isArray(values) ||
          values.length !== 1024 ||
          !Array.from(values).every(
            (v) => typeof v === 'number' && Number.isFinite(Math.fround(v)),
          ) ||
          !values.some((v) => Math.fround(v) !== 0)
        )
          throw new FlowRecoveryError('VECTOR_INVALID', 502);
        requireTime();
        const written = vector(await tx.write(request.entry, values));
        requireTime();
        return { ...base, status: 'recovered', wrote: true, vector: written };
      });
      requireTime();
      if (!result.wrote) return response(result);
      return response({
        ...result,
        receiptSha256: await flowRecoverySha256(canonicalFlowRecoveryJson(result)),
        signature: await signature(guard, result),
      });
    } catch (error) {
      return error instanceof FlowRecoveryError
        ? response({ error: error.code }, error.status)
        : response({ error: 'RECOVERY_UNAVAILABLE' }, 503);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      req.signal.removeEventListener('abort', cancel);
    }
  };
}
