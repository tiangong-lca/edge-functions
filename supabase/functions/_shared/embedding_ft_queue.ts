import type postgres from 'postgres';
import {
  assertAllowedEmbeddingFtJob,
  type EmbeddingFtJob,
  writeEmbeddingFt,
} from './embedding_ft_job.ts';

type Sql = ReturnType<typeof postgres>;
type Timeouts = { lockTimeout: string; statementTimeout: string };
type Claim = { job: EmbeddingFtJob; revision: string };

function target(job: EmbeddingFtJob) {
  const { id, version, schema, table, contentFunction, embeddingColumn } =
    assertAllowedEmbeddingFtJob(job);
  return JSON.stringify({
    id,
    version,
    schema,
    table,
    contentFunction,
    embeddingColumn,
    edgeFunction: 'embedding_ft',
  });
}

// The scheduler adds jobId to the dispatched message. Other producer metadata
// (including rebuild and backfill fields) remains in the queue.
export async function readEmbeddingFtClaim(sql: Sql, job: EmbeddingFtJob): Promise<Claim> {
  const [row] = await sql`
    select xmin::text as revision from pgmq.q_embedding_jobs
    where msg_id = ${job.jobId}::bigint and read_ct > 0 and vt > statement_timestamp()
      and message @> ${target(job)}::text::jsonb
  `;
  if (!row?.revision) throw new Error('Missing or mismatched embedding queue claim');
  return { job, revision: row.revision };
}

async function withTimeouts<T>(sql: Sql, limits: Timeouts, apply: (tx: Sql) => Promise<T>) {
  return await sql.begin(async (transaction) => {
    // TransactionSql omits the callable template tag from its TypeScript type.
    const tx = transaction as unknown as Sql;
    await tx`select set_config('lock_timeout', ${limits.lockTimeout}, true),
                   set_config('statement_timeout', ${limits.statementTimeout}, true)`;
    return await apply(tx);
  });
}

// A new claim, a visibility change or a payload replacement changes xmin.
// Acquire the lock only for the terminal operation, never during inference.
async function lockClaim(tx: Sql, { job, revision }: Claim) {
  const [locked] = await tx`
    select xmin::text as revision from pgmq.q_embedding_jobs
    where msg_id = ${job.jobId}::bigint and xmin::text = ${revision}
      and message @> ${target(job)}::text::jsonb
    for update
  `;
  if (locked?.revision !== revision) throw new Error('Embedding queue claim changed');
}

export async function finishEmbeddingFtJob(
  sql: Sql,
  claim: Claim,
  limits: Timeouts,
  proposal?: { content: string; embedding: number[] },
) {
  const rowsAffected = await withTimeouts(sql, limits, async (tx) => {
    const job = assertAllowedEmbeddingFtJob(claim.job);
    // Rebuild admission locks the source before quarantining queue messages.
    // Keep that order and avoid updating a new row if the original disappeared.
    let present = false;
    if (proposal) {
      const rows = await tx`
        select 1 from ${tx(job.schema)}.${tx(job.table)}
        where id = ${job.id} and version = ${job.version}
        for no key update
      `;
      if (rows.length > 1) throw new Error('Ambiguous embedding target');
      present = rows.length === 1;
    }
    await lockClaim(tx, claim);
    const count =
      proposal && present
        ? (await writeEmbeddingFt(tx, job, proposal.content, proposal.embedding)).count
        : 0;
    if (count !== 0 && count !== 1) throw new Error('Unexpected embedding update count');
    const [ack] = await tx`
      select pgmq.delete('embedding_jobs', ${job.jobId}::bigint) as removed
    `;
    if (ack?.removed !== true) throw new Error('Embedding queue acknowledgment failed');
    return count;
  });
  console.log('embedding job ACKed', { table: claim.job.table, rowsAffected });
  return rowsAffected;
}

export function deferEmbeddingFtJob(sql: Sql, claim: Claim, limits: Timeouts, seconds: number) {
  return withTimeouts(sql, limits, async (tx) => {
    await lockClaim(tx, claim);
    const [row] = await tx`
      select msg_id::text as deferred_id
      from pgmq.set_vt('embedding_jobs', ${claim.job.jobId}::bigint, ${seconds}::integer)
    `;
    if (row?.deferred_id !== String(claim.job.jobId)) {
      throw new Error('Embedding queue deferral failed');
    }
  });
}
