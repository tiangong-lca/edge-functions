import postgres from 'postgres';
import {
  DEV44_PROJECT_REF,
  type DevRecoveryEntry,
  DevRecoveryError,
  type RecoveryDatabase,
  type RecoveryEnvironment,
  type RecoverySource,
  type RecoveryTransaction,
  type RecoveryWrite,
} from './dev_process_embedding_recovery.ts';
import { embeddingFtPostgresOptions } from './embedding_ft_postgres.ts';

export function devRecoveryDatabase(env: RecoveryEnvironment): RecoveryDatabase {
  const url = env('SUPABASE_DB_URL') ?? '';
  const parsed = new URL(url);
  if (
    !['postgres:', 'postgresql:'].includes(parsed.protocol) ||
    parsed.pathname !== '/postgres' ||
    !(
      parsed.hostname === `db.${DEV44_PROJECT_REF}.supabase.co` ||
      (parsed.hostname.endsWith('.pooler.supabase.com') &&
        decodeURIComponent(parsed.username).endsWith(`.${DEV44_PROJECT_REF}`))
    )
  ) {
    throw new DevRecoveryError('DEV_DATABASE_REQUIRED', 503);
  }
  const client = postgres(url, {
    ...embeddingFtPostgresOptions(),
    connection: { application_name: 'dev44-process-recovery' },
  });
  return {
    async transaction<T>(work: (tx: RecoveryTransaction) => Promise<T>): Promise<T> {
      return (await client.begin(async (transaction) => {
        const sql = transaction as unknown as typeof client;
        await sql`select set_config('lock_timeout','5s',true),set_config('statement_timeout','10s',true),set_config('idle_in_transaction_session_timeout','40s',true),set_config('TimeZone','UTC',true)`;
        const tx: RecoveryTransaction = {
          async tryLock(failureId) {
            const [row] =
              await sql`select pg_try_advisory_xact_lock(hashtext('dev44.process-recovery.serial')) and pg_try_advisory_xact_lock(hashtext('dev44.process-recovery'),hashtext(${failureId})) as locked`;
            return row.locked === true;
          },
          async read(entry, lock) {
            // Read only the actual saved failure and its exact process. Queue reads
            // are duplicate guards and never claim, acknowledge, defer or send.
            const query = sql`
              select
                f.id::text as "failureId",f.msg_id::text as "messageId",
                encode(sha256(convert_to(f.message::text,'UTF8')),'hex') as "failureMessageSha256",
                f.failed_at::text as "failureAt",f.reason as "failureReason",f.read_count as "readCount",
                p.id::text as id,trim(p.version::text) as version,p.xmin::text as "rowXmin",
                p.modified_at::text as "modifiedAt",p.embedding_ft_at::text as "embeddingFtAt",
                md5(p.json_ordered::text) as "bodyMd5",
                encode(sha256(convert_to(p.json_ordered::text,'UTF8')),'hex') as "bodySha256",
                encode(sha256(convert_to(p.user_id::text,'UTF8')),'hex') as "ownerSha256",
                encode(sha256(convert_to(p.extracted_md,'UTF8')),'hex') as "mdSha256",
                encode(sha256(convert_to(p.search_text::text,'UTF8')),'hex') as "searchSha256",
                encode(sha256(convert_to(api.processes_embedding_ft_input(p),'UTF8')),'hex') as "inputSha256",
                octet_length(convert_to(api.processes_embedding_ft_input(p),'UTF8')) as "inputBytes",
                p.rule_verification as "ruleVerification",p.state_code as "stateCode",p.model_id is null as standalone,
                p.json=p.json_ordered::jsonb as "jsonSync",
                not exists(select 1 from public.processes newer where newer.id=p.id and newer.state_code=100 and newer.version>p.version) as latest,
                not exists(select 1 from private.dataset_display_settings d where d.dataset_kind='process'and d.dataset_id=p.id and d.dataset_version=p.version and d.brand='worldsteel') as "scopeClear",
                f.queue_name='embedding_jobs'and f.message->>'schema'='public'and f.message->>'table'='processes'
                  and f.message->>'id'=p.id::text and f.message->>'version'=trim(p.version::text)
                  and f.message->>'contentFunction'='processes_embedding_ft_input'and f.message->>'embeddingColumn'='embedding_ft'
                  and f.message->>'edgeFunction'='embedding_ft' as "wireClosed",
                (select count(*)::int from util.embedding_job_failures previous where previous.queue_name='embedding_jobs'and previous.message->>'schema'='public'and previous.message->>'table'='processes'and previous.message->>'id'=p.id::text and previous.message->>'version'=trim(p.version::text)and previous.message->>'embeddingColumn'='embedding_ft') as "failureMembers",
                (select count(*)::int from pgmq.q_embedding_jobs q where q.message->>'schema'='public'and q.message->>'table'='processes'and q.message->>'id'=p.id::text and q.message->>'version'=trim(p.version::text)and q.message->>'embeddingColumn'='embedding_ft') as queued,
                (select count(*)::int from util.pending_embedding_jobs q where q.schema_name='public'and q.table_name='processes'and q.record_id=p.id::text and q.record_version=trim(p.version::text)and q.embedding_column='embedding_ft'and q.status<>'discarded') as pending,
                api.processes_embedding_ft_input(p) as input,
                case when p.embedding_ft is null then null else jsonb_build_object('dimensions',extensions.vector_dims(p.embedding_ft),'sha256',encode(sha256(convert_to(p.embedding_ft::text,'UTF8')),'hex'),'at',p.embedding_ft_at::text)end as vector
              from public.processes p join util.embedding_job_failures f on f.id=${entry.failureId}::bigint
              where p.id=${entry.id}::uuid and p.version=${entry.version}
            `;
            const rows = await (lock ? sql`${query} for update of p for share of f` : query);
            if (rows.length !== 1) return null;
            const row = rows[0];
            const expected = Object.fromEntries(
              Object.keys(entry).map((key) => [key, row[key]]),
            ) as DevRecoveryEntry;
            return { ...row, entry: expected } as RecoverySource;
          },
          async write(entry, vector) {
            // postgres.js serializes inferred timestamptz parameters through Date.
            // Bind the original text so PostgreSQL compares all six fractional digits.
            const rows = await sql`
              update public.processes p set embedding_ft=${JSON.stringify(vector)}::extensions.vector,embedding_ft_at=clock_timestamp()
              where p.id=${entry.id}::uuid and p.version=${entry.version} and p.xmin::text=${entry.rowXmin}
                and p.state_code=100 and p.model_id is null and p.json=p.json_ordered::jsonb
                and p.embedding_ft is null and p.embedding_ft_at is not distinct from ${entry.embeddingFtAt}::text::timestamptz
                and p.modified_at=${entry.modifiedAt}::text::timestamptz and p.rule_verification is not distinct from ${entry.ruleVerification}::boolean
                and encode(sha256(convert_to(p.json_ordered::text,'UTF8')),'hex')=${entry.bodySha256}
                and encode(sha256(convert_to(p.user_id::text,'UTF8')),'hex')=${entry.ownerSha256}
                and encode(sha256(convert_to(p.extracted_md,'UTF8')),'hex')=${entry.mdSha256}
                and encode(sha256(convert_to(p.search_text::text,'UTF8')),'hex')=${entry.searchSha256}
                and encode(sha256(convert_to(api.processes_embedding_ft_input(p),'UTF8')),'hex')=${entry.inputSha256}
                and octet_length(convert_to(api.processes_embedding_ft_input(p),'UTF8'))=${entry.inputBytes}
                and not exists(select 1 from public.processes newer where newer.id=p.id and newer.state_code=100 and newer.version>p.version)
                and not exists(select 1 from private.dataset_display_settings d where d.dataset_kind='process'and d.dataset_id=p.id and d.dataset_version=p.version and d.brand='worldsteel')
              returning extensions.vector_dims(p.embedding_ft)as dimensions,
                encode(sha256(convert_to(p.embedding_ft::text,'UTF8')),'hex')as sha256,p.embedding_ft_at::text as at
            `;
            return rows.length === 1 ? (rows[0] as RecoveryWrite) : null;
          },
        };
        return await work(tx);
      })) as T;
    },
  };
}
