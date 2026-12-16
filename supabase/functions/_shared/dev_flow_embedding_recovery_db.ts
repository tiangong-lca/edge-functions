import postgres from 'postgres';
import { net } from 'postgres-socket';
import { DEV44_PROJECT_REF } from './dev_process_embedding_recovery.ts';
import {
  FlowRecoveryError,
  type FlowEntry,
  type FlowMode,
  type FlowObservation,
  type FlowRecoveryDatabase,
  type FlowRecoveryEnv,
  type FlowRecoveryTransaction,
  type FlowVector,
} from './dev_flow_embedding_recovery.ts';
import { embeddingFtPostgresOptions } from './embedding_ft_postgres.ts';

type Sql = ReturnType<typeof postgres>;
/** A local view of the already pinned driver's socket, including its TLS hooks. */
export type FlowRecoverySocket = {
  raw?: Deno.Conn | null;
  hostname?: string;
  success: (raw: Deno.Conn) => unknown;
  connect: (portOrPath: number | string, hostname?: string) => unknown;
  once: (event: string, listener: (...args: unknown[]) => void) => unknown;
  destroy: () => void;
};
export type FlowRecoveryConnector = (
  socket: FlowRecoverySocket,
  target: { hostname: string; port: number },
) => void;

export type FlowRecoveryTransport =
  | FlowRecoveryConnector
  | {
      kind: 'plaintext-unix-test';
      connect: FlowRecoveryConnector;
    };

function ownedSockets(
  target: { hostname: string; port: number },
  connector: FlowRecoveryConnector | undefined,
  plaintextUnix: boolean,
) {
  const releases = new Set<() => void>();
  return {
    async connect() {
      const socket = new net.Socket() as unknown as FlowRecoverySocket;
      let released = false;
      const raws = new Set<Deno.Conn>();
      const success = socket.success;
      // The pinned TLS upgrader calls this hook with the new TLS connection.
      socket.success = (raw) => {
        if (released) {
          raw.close();
          return;
        }
        raws.add(raw);
        return success(raw);
      };
      const release = () => {
        released = true;
        socket.destroy();
        if (socket.raw) raws.add(socket.raw);
        for (const raw of raws) {
          try {
            raw.close();
          } catch (e) {
            if (!(e instanceof Deno.errors.BadResource)) throw e;
          }
        }
      };
      releases.add(release);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          release();
          reject(error('CONNECT_TIMEOUT'));
        }, 5000);
        const fail = () => {
          clearTimeout(timer);
          release();
          reject(error('CONNECT_FAILED'));
        };
        socket.once('connect', () => {
          // A Deno.connect that completes after cancellation still belongs to us.
          if (socket.raw) raws.add(socket.raw);
          if (released) {
            release();
            return;
          }
          if (plaintextUnix && socket.raw?.remoteAddr.transport !== 'unix') {
            fail();
            return;
          }
          socket.hostname = target.hostname;
          clearTimeout(timer);
          resolve();
        });
        socket.once('error', fail);
        socket.once('close', () => {
          if (!released) fail();
        });
        try {
          if (connector) connector(socket, target);
          else socket.connect(target.port, target.hostname);
        } catch {
          fail();
        }
      });
      if (released) throw error('CONNECT_FAILED');
      return socket;
    },
    release() {
      for (const close of releases) close();
      releases.clear();
    },
  };
}

const error = (code = 'SOURCE_DRIFT') => new FlowRecoveryError(code, 409);
const uuid = /[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/gi;
const forbidden =
  /worldsteel|world[ _-]+steel[ _-]+association|世界钢铁协会|世界鋼鐵協會|国际钢铁协会/i;
async function digest(value: string) {
  const data = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(data), (x) => x.toString(16).padStart(2, '0')).join('');
}

function excludedIdentities(env: FlowRecoveryEnv): Set<string> {
  const raw = env('DEV_FLOW_RECOVERY_EXCLUDED_SHA256') ?? '';
  if (new TextEncoder().encode(raw).length > 16384) throw error('EXCLUSIONS_INVALID');
  let items: unknown;
  try {
    items = JSON.parse(raw);
  } catch {
    throw error('EXCLUSIONS_INVALID');
  }
  if (
    !Array.isArray(items) ||
    items.length < 136 ||
    items.length > 240 ||
    items.some((x) => typeof x !== 'string' || !/^[a-f0-9]{64}$/.test(x)) ||
    new Set(items).size !== items.length
  )
    throw error('EXCLUSIONS_INVALID');
  return new Set(items as string[]);
}

function managedTlsBinding(env: FlowRecoveryEnv, url: string): (() => Promise<void>) | null {
  const raw = env('DEV_FLOW_RECOVERY_DATABASE_TLS_BINDING');
  if (raw === undefined) return null;
  let value: unknown;
  try {
    if (new TextEncoder().encode(raw).length > 1024) throw error('DEV_DATABASE_TLS_BINDING');
    value = JSON.parse(raw);
  } catch {
    throw error('DEV_DATABASE_TLS_BINDING');
  }
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(',') !==
      'expiresAt,managedUrlSha256,projectRef,schema,verifiedOnly'
  )
    throw error('DEV_DATABASE_TLS_BINDING');
  const binding = value as Record<string, unknown>;
  const expires = typeof binding.expiresAt === 'string' ? Date.parse(binding.expiresAt) : NaN;
  const valid = () =>
    Number.isFinite(expires) && expires > Date.now() && expires <= Date.now() + 86400000;
  if (
    binding.schema !== 'dev-flow-verified-tls.v1' ||
    binding.projectRef !== DEV44_PROJECT_REF ||
    binding.verifiedOnly !== true ||
    typeof binding.expiresAt !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(binding.expiresAt) ||
    typeof binding.managedUrlSha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(binding.managedUrlSha256) ||
    !valid()
  )
    throw error('DEV_DATABASE_TLS_BINDING');
  return async () => {
    if (!valid()) throw error('DEV_DATABASE_TLS_BINDING');
    if ((await digest(url)) !== binding.managedUrlSha256)
      throw error('DEV_DATABASE_TLS_BINDING_MISMATCH');
    if (!valid()) throw error('DEV_DATABASE_TLS_BINDING');
  };
}

export function devFlowRecoveryConnectionOptions(env: FlowRecoveryEnv) {
  let project: URL;
  try {
    project = new URL(env('SUPABASE_URL') ?? 'https://disabled.invalid');
  } catch {
    throw error('DEV_ONLY');
  }
  if (
    project.href !== 'https://' + DEV44_PROJECT_REF + '.supabase.co/' ||
    project.username ||
    project.password
  )
    throw error('DEV_ONLY');
  const url = env('SUPABASE_DB_URL') ?? '';
  if (new TextEncoder().encode(url).length > 16384) throw error('DEV_DATABASE_REQUIRED');
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw error('DEV_DATABASE_REQUIRED');
  }
  let username: string;
  let password: string;
  try {
    username = decodeURIComponent(parsed.username);
    password = decodeURIComponent(parsed.password);
  } catch {
    throw error('DEV_DATABASE_REQUIRED');
  }
  if (!username || /[\0\r\n]/.test(username) || /[\0\r\n]/.test(password))
    throw error('DEV_DATABASE_REQUIRED');
  if (
    !['postgres:', 'postgresql:'].includes(parsed.protocol) ||
    parsed.pathname !== '/postgres' ||
    parsed.hash ||
    !(
      parsed.hostname === 'db.' + DEV44_PROJECT_REF + '.supabase.co' ||
      (parsed.hostname.endsWith('.pooler.supabase.com') &&
        username.endsWith('.' + DEV44_PROJECT_REF))
    )
  )
    throw error('DEV_DATABASE_REQUIRED');
  const verifyManagedUrl = managedTlsBinding(env, url);
  const names = new Set<string>();
  let pooled = false;
  for (const [rawName, value] of parsed.searchParams) {
    const name = rawName.toLowerCase();
    if (names.has(name)) throw error('DEV_DATABASE_PARAMETER_DUPLICATE');
    names.add(name);
    if (
      names.size > 32 ||
      !/^[a-z][a-z0-9_]{0,63}$/.test(name) ||
      value.length > 1024 ||
      /[\0\r\n]/.test(value)
    )
      throw error('DEV_DATABASE_PARAMETER_METADATA');
    if (
      [
        'host',
        'hostaddr',
        'hostname',
        'port',
        'database',
        'db',
        'dbname',
        'user',
        'username',
        'password',
        'pass',
        'service',
        'servicefile',
        'path',
        'socket',
      ].includes(name)
    )
      throw error('DEV_DATABASE_PARAMETER_ROUTE');
    if (name.startsWith('ssl') || name === 'channel_binding') {
      const strong =
        ((name === 'sslmode' || name === 'ssl') && ['require', 'verify-full'].includes(value)) ||
        (name === 'sslrootcert' && value === 'system');
      const managedLibpqMode =
        verifyManagedUrl !== null &&
        name === 'sslmode' &&
        ['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full'].includes(value);
      if (!strong && !managedLibpqMode) throw error('DEV_DATABASE_PARAMETER_TLS');
    } else if (
      [
        'options',
        'role',
        'search_path',
        'session_authorization',
        'replication',
        'statement_timeout',
        'lock_timeout',
        'transaction_timeout',
        'idle_in_transaction_session_timeout',
        'client_encoding',
      ].includes(name)
    ) {
      throw error('DEV_DATABASE_PARAMETER_STARTUP');
    } else if (name === 'pgbouncer') {
      if (!['true', 'false'].includes(value)) throw error('DEV_DATABASE_PARAMETER_METADATA');
      pooled = value === 'true';
    } else if (
      (name === 'connect_timeout' && !/^[1-9][0-9]?$/.test(value)) ||
      (name === 'application_name' && (value.length === 0 || value.length > 128))
    ) {
      throw error('DEV_DATABASE_PARAMETER_METADATA');
    }
    // Unrecognized bounded metadata is deliberately discarded. No URL query
    // reaches the driver, startup parameters, socket, TLS, or session options.
  }
  const port = parsed.port ? Number(parsed.port) : 5432;
  if (![5432, 6543].includes(port)) throw error('DEV_DATABASE_REQUIRED');
  return {
    verifyManagedUrl,
    ...embeddingFtPostgresOptions(),
    ssl: 'verify-full' as const,
    sslnegotiation: null,
    connect_timeout: 5,
    target_session_attrs: 'read-write' as const,
    prepare: !pooled,
    connection: {
      application_name: 'dev-flow-embedding-recovery',
      statement_timeout: 10000,
      transaction_timeout: 30000,
      lock_timeout: 3000,
    },
    hostname: parsed.hostname,
    port,
    database: 'postgres',
    username,
    // A function keeps an explicitly empty password from falling back to PGPASSWORD.
    password: () => password,
    pooled,
  };
}

/** The optional connector is for owned local fixtures; runtime admission still applies. */
export function devFlowRecoveryDatabase(
  env: FlowRecoveryEnv,
  transport?: FlowRecoveryTransport,
): FlowRecoveryDatabase {
  const { pooled: _pooled, verifyManagedUrl, ...identity } = devFlowRecoveryConnectionOptions(env);
  const target = { hostname: identity.hostname, port: identity.port };
  const excluded = excludedIdentities(env);
  const plaintextUnix =
    typeof transport === 'object' &&
    transport.kind === 'plaintext-unix-test' &&
    typeof transport.connect === 'function';
  if (transport !== undefined && typeof transport !== 'function' && !plaintextUnix) {
    throw error('TEST_TRANSPORT_INVALID');
  }
  const connector = typeof transport === 'function' ? transport : transport?.connect;
  return {
    async transaction<T>(work: (tx: FlowRecoveryTransaction) => Promise<T>): Promise<T> {
      // The trusted operator binding is rechecked before any socket or SQL can exist.
      await verifyManagedUrl?.();
      const sockets = ownedSockets(target, connector, plaintextUnix);
      const options = {
        ...identity,
        // No parsed URL, query string, or ambient TLS mode reaches this driver.
        ssl: plaintextUnix ? false : identity.ssl,
        socket: async () => await sockets.connect(),
      };
      // The pinned runtime supports socket; its bundled declaration omits it.
      const client = postgres(options);
      try {
        return (await client.begin(async (connection) => {
          const sql = connection as unknown as Sql;
          await sql`select set_config('lock_timeout','3s',true),
          set_config('statement_timeout','10s',true),
          set_config('transaction_timeout','30s',true),
          set_config('idle_in_transaction_session_timeout','40s',true),
          set_config('TimeZone','UTC',true)`;
          let admitted: string | undefined;
          let active = true;
          const pending = new Set<Promise<unknown>>();
          async function tracked<T>(work: () => Promise<T>): Promise<T> {
            if (!active) throw error('TRANSACTION_FINISHED');
            const operation = work();
            pending.add(operation);
            try {
              return await operation;
            } finally {
              pending.delete(operation);
            }
          }

          async function observe(entry: FlowEntry, mode: FlowMode): Promise<FlowObservation> {
            if (
              !/^[a-f0-9]{64}$/.test(entry.scopeSha256) ||
              entry.messages.length > 2 ||
              (entry.messages.length === 0 && !entry.failure) ||
              new Set(entry.messages.map((m) => m.messageId)).size !== entry.messages.length ||
              entry.messages.some(
                (m, i) =>
                  m.readCount !== 0 ||
                  (i > 0 && BigInt(entry.messages[i - 1].messageId) >= BigInt(m.messageId)),
              )
            )
              throw error();
            const [guard] = await sql`select pg_try_advisory_xact_lock(
            hashtext('dev-flow-embedding-recovery.serial')) as locked`;
            if (guard?.locked !== true) throw error('IN_PROGRESS');
            const base = sql`select f.id::text, f.user_id::text as owner,
            f.xmin::text as revision, f.state_code as state,
            f.json_ordered::text as body,
            encode(sha256(convert_to(f.json_ordered::text,'UTF8')),'hex') as body_sha,
            encode(sha256(convert_to(f.user_id::text,'UTF8')),'hex') as owner_sha,
            api.flows_embedding_ft_input(f) as input,
            encode(sha256(convert_to(api.flows_embedding_ft_input(f),'UTF8')),'hex') as input_sha,
            octet_length(convert_to(api.flows_embedding_ft_input(f),'UTF8')) as input_bytes,
            case when f.search_text is null then null else
              encode(sha256(convert_to(f.search_text::text,'UTF8')),'hex') end as search_sha,
            f.rule_verification as verified,
            f.json = f.json_ordered::jsonb as sync,
            f.modified_at = ${entry.modifiedAt}::text::timestamptz as modified_same,
            f.embedding_ft_at is not distinct from ${entry.embeddingFtAt}::text::timestamptz as vector_at_same,
            case when f.embedding_ft is null then null else jsonb_build_object(
              'dimensions',extensions.vector_dims(f.embedding_ft),
              'sha256',encode(sha256(convert_to(f.embedding_ft::text,'UTF8')),'hex'),
              'at',f.embedding_ft_at::text) end as vector
            from public.flows f where f.id=${entry.id}::uuid and f.version=${entry.version}`;
            const rows = await (mode === 'recover'
              ? sql`${base} for update of f`
              : sql`${base} for share of f`);
            if (rows.length !== 1) throw error();
            const f = rows[0];
            if (
              f.state !== 100 ||
              f.sync !== true ||
              f.body_sha !== entry.bodySha256 ||
              f.owner_sha !== entry.ownerSha256 ||
              f.input_sha !== entry.inputSha256 ||
              f.input_bytes !== entry.inputBytes ||
              f.search_sha !== entry.searchSha256 ||
              f.verified !== entry.ruleVerification ||
              typeof f.input !== 'string' ||
              f.input.length === 0 ||
              (!f.vector && (f.revision !== entry.rowXmin || !f.modified_same || !f.vector_at_same))
            )
              throw error();
            // Decode JSON escapes before checking names and every UUID, including mixed case.
            const decoded =
              JSON.stringify(JSON.parse(f.body)) +
              '\n' +
              f.body.replace(/\\u([a-f0-9]{4})/gi, (_: string, hex: string) =>
                String.fromCharCode(parseInt(hex, 16)),
              );
            if (forbidden.test(decoded)) throw error('SOURCE_EXCLUDED');
            const ids = new Set<string>([
              entry.id.toLowerCase(),
              String(f.owner).toLowerCase(),
              ...(decoded.match(uuid) ?? []).map((x) => x.toLowerCase()),
            ]);
            for (const id of ids) {
              if (excluded.has(await digest(id))) throw error('SOURCE_EXCLUDED');
            }
            const brands = await sql`select brand from private.dataset_display_settings
            where dataset_kind='flow' and dataset_id=${entry.id}::uuid
              and dataset_version=${entry.version}`;
            if (brands.some((r) => typeof r.brand === 'string' && forbidden.test(r.brand))) {
              throw error('SOURCE_EXCLUDED');
            }
            const [fences] = await sql`select
            (select count(*)::int from util.pending_embedding_jobs where
              schema_name='public' and table_name='flows' and record_id=${entry.id}
              and record_version=${entry.version} and status<>'discarded') as pending,
            (select count(*)::int from util.dataset_derivative_rebuild_requests where
              target_table='flows' and target_id=${entry.id}::uuid and target_version=${entry.version}
              and status not in ('completed','stale','failed')) as rebuild`;
            if (fences.pending !== 0 || fences.rebuild !== 0) throw error('SOURCE_BUSY');

            const queueQuery = sql`select msg_id::text as id,xmin::text as revision,
            read_ct as attempts,message,
            encode(sha256(convert_to(message::text,'UTF8')),'hex') as sha
            from pgmq.q_embedding_jobs where message->>'id'=${entry.id}
              and message->>'version'=${entry.version} order by msg_id`;
            const queued = await (mode === 'recover'
              ? sql`${queueQuery} for update`
              : sql`${queueQuery} for share`);
            const failureQuery = sql`select id::text as id,msg_id::text as message_id,queue_name,
            read_count,reason,message,
            encode(sha256(convert_to(message::text,'UTF8')),'hex') as sha,
            failed_at = ${entry.failure?.failedAt ?? null}::text::timestamptz as same_time
            from util.embedding_job_failures where message->>'id'=${entry.id}
              and message->>'version'=${entry.version} order by id`;
            const failures = await sql`${failureQuery} for share`;
            function normalMessage(message: Record<string, unknown>) {
              return (
                Object.keys(message).sort().join(',') ===
                  'contentFunction,edgeFunction,embeddingColumn,id,schema,table,version' &&
                message.schema === 'public' &&
                message.table === 'flows' &&
                message.id === entry.id &&
                message.version === entry.version &&
                message.edgeFunction === 'embedding_ft' &&
                message.contentFunction === 'flows_embedding_ft_input' &&
                message.embeddingColumn === 'embedding_ft'
              );
            }
            if (failures.length !== (entry.failure ? 1 : 0)) throw error();
            if (entry.failure) {
              const saved = entry.failure;
              const cap = /^read_ct reached retry cap ([1-9][0-9]*)$/.exec(saved.reason);
              if (
                !cap ||
                !Number.isSafeInteger(saved.readCount) ||
                saved.readCount < Number(cap[1])
              )
                throw error();
              const actual = failures[0];
              if (
                actual.id !== saved.failureId ||
                actual.message_id !== saved.messageId ||
                actual.queue_name !== 'embedding_jobs' ||
                actual.read_count !== saved.readCount ||
                actual.reason !== saved.reason ||
                actual.sha !== saved.messageSha256 ||
                actual.same_time !== true ||
                !normalMessage(actual.message)
              )
                throw error();
            }
            if (f.vector) {
              if (
                queued.length !== 0 ||
                f.vector.dimensions !== 1024 ||
                typeof f.vector.at !== 'string'
              )
                throw error();
              return { input: f.input, vector: f.vector as FlowVector };
            }
            if (queued.length !== entry.messages.length) throw error();
            for (let i = 0; i < queued.length; i++) {
              const actual = queued[i];
              const saved = entry.messages[i];
              if (
                actual.id !== saved.messageId ||
                actual.revision !== saved.rowXmin ||
                actual.attempts !== 0 ||
                actual.sha !== saved.messageSha256 ||
                !normalMessage(actual.message)
              )
                throw error();
              const [time] = await sql`select vt = ${saved.visibleAt}::text::timestamptz as same,
              vt <= clock_timestamp() as visible from pgmq.q_embedding_jobs where msg_id=${saved.messageId}::bigint`;
              if (time?.same !== true || time?.visible !== true) throw error('MESSAGE_IN_FLIGHT');
            }
            return { input: f.input, vector: null };
          }

          const tx: FlowRecoveryTransaction = {
            read(entry, mode) {
              return tracked(async () => {
                const result = await observe(entry, mode);
                admitted = mode === 'recover' && !result.vector ? JSON.stringify(entry) : undefined;
                return result;
              });
            },
            write(entry, vector) {
              return tracked(async () => {
                if (
                  admitted !== JSON.stringify(entry) ||
                  vector.length !== 1024 ||
                  vector.some((x) => typeof x !== 'number' || !Number.isFinite(x))
                )
                  throw error('WRITE_NOT_ADMITTED');
                const current = await observe(entry, 'recover');
                if (current.vector) throw error('WRITE_NOT_ADMITTED');
                const written = await sql`update public.flows f
              set embedding_ft=${JSON.stringify(vector)}::extensions.vector,embedding_ft_at=clock_timestamp()
              where f.id=${entry.id}::uuid and f.version=${entry.version}
                and f.xmin::text=${entry.rowXmin} and f.embedding_ft is null
              returning extensions.vector_dims(f.embedding_ft) as dimensions,
                encode(sha256(convert_to(f.embedding_ft::text,'UTF8')),'hex') as sha256,
                f.embedding_ft_at::text as at`;
                if (written.length !== 1) throw error('WRITE_CONFLICT');
                for (const message of entry.messages) {
                  const [ack] =
                    await sql`select pgmq.delete('embedding_jobs',${message.messageId}::bigint) as removed`;
                  if (ack?.removed !== true) throw error('ACK_FAILED');
                }
                const terminal = await observe(entry, 'recover');
                if (!terminal.vector || terminal.vector.sha256 !== written[0].sha256)
                  throw error('WRITE_CONFLICT');
                admitted = undefined;
                return written[0] as FlowVector;
              });
            },
          };
          try {
            return await work(tx);
          } finally {
            active = false;
            // A caller deadline cannot release this transaction while an SQL
            // continuation can still enqueue writes. Drain before COMMIT/ROLLBACK.
            await Promise.allSettled([...pending]);
          }
        })) as T;
      } finally {
        try {
          await client.end({ timeout: 1 });
        } finally {
          sockets.release();
        }
      }
    },
  };
}
