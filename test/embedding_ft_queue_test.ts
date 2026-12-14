import { assertEquals, assertRejects, assertStringIncludes } from 'jsr:@std/assert';
import type postgres from 'postgres';

import type { EmbeddingFtJob } from '../supabase/functions/_shared/embedding_ft_job.ts';
import {
  deferEmbeddingFtJob,
  finishEmbeddingFtJob,
  readEmbeddingFtClaim,
} from '../supabase/functions/_shared/embedding_ft_queue.ts';

const job: EmbeddingFtJob = {
  jobId: 17,
  id: '11111111-1111-4111-8111-111111111111',
  version: '01.00.000',
  schema: 'public',
  table: 'processes',
  contentFunction: 'processes_embedding_ft_input',
  embeddingColumn: 'embedding_ft',
};
const limits = { lockTimeout: '2s', statementTimeout: '12s' };
const proposal = { content: 'synthetic Markdown', embedding: [0, 1] };

type Sql = ReturnType<typeof postgres>;
type State = { updates: number; acknowledged: boolean; deferred: number | null };
type Result = Array<Record<string, unknown>> & { count: number };
type Options = {
  targetCount?: number;
  updateCount?: number;
  updateError?: Error;
  acknowledgment?: unknown;
  acknowledgmentError?: Error;
  deferredId?: string | null;
  deferralError?: Error;
  timeoutError?: Error;
};

/** This test double publishes pending changes only after the transaction callback succeeds. */
function database(options: Options = {}) {
  const events: string[] = [];
  const queue = {
    present: true,
    claimed: true,
    leased: true,
    revision: '42',
    message: { ...job, edgeFunction: 'embedding_ft' } as Record<string, unknown>,
  };
  let state: State = { updates: 0, acknowledged: false, deferred: null };
  let transaction: State | undefined;
  function rows(values: Array<Record<string, unknown>>, count = values.length): Result {
    return Object.assign(values, { count });
  }
  function tag(inTransaction: boolean) {
    return (parts: string | TemplateStringsArray, ...values: unknown[]): unknown => {
      if (typeof parts === 'string') return { identifier: parts };
      const text = parts.join(' ? ').replace(/\s+/g, ' ').trim();
      return execute(text, values, inTransaction);
    };
  }
  async function execute(text: string, values: unknown[], inTransaction: boolean) {
    if (text.includes('set_config(')) {
      events.push('timeouts');
      assertEquals(inTransaction, true);
      assertEquals(values, [limits.lockTimeout, limits.statementTimeout]);
      if (options.timeoutError) throw options.timeoutError;
      return rows([]);
    }
    if (text.includes('from pgmq.q_embedding_jobs')) {
      const locking = text.includes('for update');
      events.push(locking ? 'lock' : 'read');
      assertEquals(inTransaction, locking);
      assertStringIncludes(text, 'xmin::text as revision');
      assertStringIncludes(text, 'msg_id =');
      assertStringIncludes(text, 'message @>');
      assertEquals(values[0], job.jobId);
      if (locking) {
        assertStringIncludes(text, 'xmin::text =');
        assertEquals(text.includes('vt >'), false);
        assertEquals(values[1], '42');
      } else {
        assertStringIncludes(text, 'read_ct > 0');
        assertStringIncludes(text, 'vt >');
      }
      const target = JSON.parse(String(values.at(-1)));
      assertEquals(target, {
        id: job.id,
        version: job.version,
        schema: job.schema,
        table: job.table,
        contentFunction: job.contentFunction,
        embeddingColumn: job.embeddingColumn,
        edgeFunction: 'embedding_ft',
      });
      const matches = Object.entries(target).every(([key, value]) => queue.message[key] === value);
      const current = locking ? queue.revision === values[1] : queue.claimed && queue.leased;
      return rows(queue.present && matches && current ? [{ revision: queue.revision }] : []);
    }
    assertEquals(inTransaction, true);
    if (!transaction) throw new Error('Missing synthetic transaction');
    if (text.includes('for no key update')) {
      events.push('target');
      assertEquals(values, [
        { identifier: 'public' },
        { identifier: job.table },
        job.id,
        job.version,
      ]);
      return rows(Array.from({ length: options.targetCount ?? 1 }, () => ({ present: true })));
    }
    if (text.startsWith('update ')) {
      events.push('write');
      assertStringIncludes(text, 'embedding_ft_at = now()');
      assertStringIncludes(text, 'encode(sha256(convert_to(');
      assertEquals(
        values.filter((value) => value === job.id || value === job.version),
        [job.id, job.version],
      );
      if (options.updateError) throw options.updateError;
      const count = options.updateCount ?? 1;
      if (count === 1) transaction.updates += 1;
      return rows([], count);
    }
    if (text.includes('pgmq.delete(')) {
      events.push('ack');
      assertEquals(values, [job.jobId]);
      if (options.acknowledgmentError) throw options.acknowledgmentError;
      const removed = Object.hasOwn(options, 'acknowledgment') ? options.acknowledgment : true;
      if (removed === true) transaction.acknowledged = true;
      return rows(removed === undefined ? [] : [{ removed }]);
    }
    if (text.includes('pgmq.set_vt(')) {
      events.push('defer');
      assertEquals(values, [job.jobId, 300]);
      if (options.deferralError) throw options.deferralError;
      const id = Object.hasOwn(options, 'deferredId') ? options.deferredId : String(job.jobId);
      transaction.deferred = 300;
      return rows(id === null ? [] : [{ deferred_id: id }]);
    }
    throw new Error('Unexpected synthetic query');
  }
  const sql = Object.assign(tag(false), {
    async begin<T>(apply: (tx: Sql) => Promise<T>): Promise<T> {
      events.push('begin');
      transaction = { ...state };
      try {
        const value = await apply(tag(true) as unknown as Sql);
        state = { ...transaction };
        events.push('commit');
        return value;
      } catch (error) {
        events.push('rollback');
        throw error;
      } finally {
        transaction = undefined;
      }
    },
  }) as unknown as Sql;
  return { sql, queue, events, state: () => ({ ...state }) };
}

Deno.test(
  'embedding queue reads only a currently claimed message with its exact target',
  async () => {
    const db = database();
    assertEquals(await readEmbeddingFtClaim(db.sql, job), { job, revision: '42' });
    assertEquals(db.events, ['read']);
    for (const change of [
      () => {
        db.queue.present = false;
      },
      () => {
        db.queue.claimed = false;
      },
      () => {
        db.queue.leased = false;
      },
      () => {
        db.queue.message.version = '02.00.000';
      },
    ]) {
      db.queue.present = db.queue.claimed = db.queue.leased = true;
      db.queue.message.version = job.version;
      change();
      await assertRejects(() => readEmbeddingFtClaim(db.sql, job));
    }
    assertEquals(db.state(), { updates: 0, acknowledged: false, deferred: null });
  },
);

Deno.test(
  'embedding queue locks the same revision before atomically writing and acknowledging',
  async () => {
    const db = database();
    const claim = await readEmbeddingFtClaim(db.sql, job);
    assertEquals(await finishEmbeddingFtJob(db.sql, claim, limits, proposal), 1);
    assertEquals(db.events, [
      'read',
      'begin',
      'timeouts',
      'target',
      'lock',
      'write',
      'ack',
      'commit',
    ]);
    assertEquals(db.state(), { updates: 1, acknowledged: true, deferred: null });
  },
);

Deno.test(
  'a target removed during inference is acknowledged without a replacement write',
  async () => {
    const db = database({ targetCount: 0 });
    const claim = await readEmbeddingFtClaim(db.sql, job);
    assertEquals(await finishEmbeddingFtJob(db.sql, claim, limits, proposal), 0);
    assertEquals(db.events, ['read', 'begin', 'timeouts', 'target', 'lock', 'ack', 'commit']);
  },
);

Deno.test('visibility can expire during work if nobody reclaims the message', async () => {
  const db = database();
  const claim = await readEmbeddingFtClaim(db.sql, job);
  db.queue.leased = false;
  await assertRejects(() => readEmbeddingFtClaim(db.sql, job));
  assertEquals(await finishEmbeddingFtJob(db.sql, claim, limits, proposal), 1);
  assertEquals(db.state(), { updates: 1, acknowledged: true, deferred: null });
});

Deno.test(
  'embedding queue refuses removed, replaced or rewritten claims before a write',
  async () => {
    for (const change of ['removed', 'revision', 'target']) {
      const db = database();
      const claim = await readEmbeddingFtClaim(db.sql, job);
      if (change === 'removed') db.queue.present = false;
      if (change === 'revision') db.queue.revision = '43';
      if (change === 'target') db.queue.message.id = '22222222-2222-4222-8222-222222222222';
      await assertRejects(() => finishEmbeddingFtJob(db.sql, claim, limits, proposal));
      assertEquals(db.events, ['read', 'begin', 'timeouts', 'target', 'lock', 'rollback']);
      assertEquals(db.state(), { updates: 0, acknowledged: false, deferred: null });
    }
  },
);

Deno.test(
  'embedding queue acknowledges a guarded zero-row result and explicit no-write completion',
  async () => {
    for (const candidate of [proposal, undefined]) {
      const db = database({ updateCount: 0 });
      const claim = await readEmbeddingFtClaim(db.sql, job);
      assertEquals(await finishEmbeddingFtJob(db.sql, claim, limits, candidate), 0);
      assertEquals(db.events.includes('write'), candidate !== undefined);
      assertEquals(db.state(), { updates: 0, acknowledged: true, deferred: null });
      assertEquals(db.events.at(-1), 'commit');
    }
  },
);

Deno.test(
  'embedding queue requires true acknowledgment and rolls back its preceding write on refusal',
  async () => {
    for (const acknowledgment of [false, undefined, null, 'true']) {
      const db = database({ acknowledgment });
      const claim = await readEmbeddingFtClaim(db.sql, job);
      await assertRejects(() => finishEmbeddingFtJob(db.sql, claim, limits, proposal));
      assertEquals(db.events.slice(-3), ['write', 'ack', 'rollback']);
      assertEquals(db.state(), { updates: 0, acknowledged: false, deferred: null });
    }
  },
);

Deno.test(
  'embedding queue rolls back update, acknowledgment and timeout errors without publishing changes',
  async () => {
    for (const options of [
      { updateError: new Error('synthetic update refusal') },
      { acknowledgmentError: new Error('synthetic acknowledgment refusal') },
      { timeoutError: new Error('synthetic timeout setup refusal') },
      { updateCount: 2 },
      { targetCount: 2 },
    ]) {
      const db = database(options);
      const claim = await readEmbeddingFtClaim(db.sql, job);
      await assertRejects(() => finishEmbeddingFtJob(db.sql, claim, limits, proposal));
      assertEquals(db.events.at(-1), 'rollback');
      assertEquals(db.state(), { updates: 0, acknowledged: false, deferred: null });
      if (!('acknowledgmentError' in options)) assertEquals(db.events.includes('ack'), false);
    }
  },
);

Deno.test(
  'embedding queue defers only the same locked claim and verifies the returned message',
  async () => {
    const db = database();
    const claim = await readEmbeddingFtClaim(db.sql, job);
    await deferEmbeddingFtJob(db.sql, claim, limits, 300);
    assertEquals(db.events, ['read', 'begin', 'timeouts', 'lock', 'defer', 'commit']);
    assertEquals(db.state(), { updates: 0, acknowledged: false, deferred: 300 });
    for (const options of [
      { deferredId: null },
      { deferredId: '18' },
      { deferralError: new Error('synthetic defer refusal') },
    ]) {
      const failed = database(options);
      const selected = await readEmbeddingFtClaim(failed.sql, job);
      await assertRejects(() => deferEmbeddingFtJob(failed.sql, selected, limits, 300));
      assertEquals(failed.events.at(-1), 'rollback');
      assertEquals(failed.state(), { updates: 0, acknowledged: false, deferred: null });
    }
    db.queue.present = false;
    await assertRejects(() => deferEmbeddingFtJob(db.sql, claim, limits, 300));
    assertEquals(db.events.slice(-3), ['timeouts', 'lock', 'rollback']);
  },
);
