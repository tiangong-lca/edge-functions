import { assert, assertEquals, assertRejects, assertThrows } from 'jsr:@std/assert';
import postgres from 'postgres';
import {
  devFlowRecoveryDatabase,
  type FlowRecoveryConnector,
} from '../supabase/functions/_shared/dev_flow_embedding_recovery_db.ts';
import type {
  FlowEntry,
  FlowRecoveryEnv,
} from '../supabase/functions/_shared/dev_flow_embedding_recovery.ts';

const project = 'submidrhbtknjxfympna';
const id = '10000000-1111-4111-8111-111111111111';
const version = '01.01.001';
async function sha(s: string) {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))),
    (x) => x.toString(16).padStart(2, '0'),
  ).join('');
}
async function environment() {
  const denied = await Promise.all(
    Array.from({ length: 136 }, (_, i) => sha('excluded-fixture-' + i)),
  );
  return {
    SUPABASE_URL: 'https://' + project + '.supabase.co',
    SUPABASE_DB_URL: 'postgres://postgres@db.' + project + '.supabase.co/postgres',
    DEV_FLOW_RECOVERY_EXCLUDED_SHA256: JSON.stringify(denied),
  } as Record<string, string>;
}
Deno.test('Flow recovery DB admits only the dedicated Dev URL and bounded exclusions', async () => {
  const values = await environment();
  for (const changes of [
    { SUPABASE_URL: 'https://production.supabase.co' },
    { SUPABASE_DB_URL: 'postgres://fixture@localhost/postgres' },
    {
      SUPABASE_DB_URL: 'postgres://fixture@db.' + project + '.supabase.co/other',
    },
    {
      SUPABASE_DB_URL: 'postgres://fixture@db.' + project + '.supabase.co/postgres?host=localhost',
    },
    {
      SUPABASE_DB_URL: 'postgres://fixture@db.' + project + '.supabase.co/postgres?port=5433',
    },
    {
      SUPABASE_DB_URL:
        'postgres://fixture@db.' +
        project +
        '.supabase.co/postgres?sslmode=require&sslmode=disable',
    },
    {
      SUPABASE_DB_URL:
        'postgres://fixture@db.' + project + '.supabase.co/postgres?options=-c%20role=postgres',
    },
    ...['disable', 'allow', 'prefer', 'verify-ca'].map((mode) => ({
      SUPABASE_DB_URL:
        'postgres://postgres@db.' + project + '.supabase.co/postgres?sslmode=' + mode,
    })),
    { DEV_FLOW_RECOVERY_EXCLUDED_SHA256: '[]' },
    {
      DEV_FLOW_RECOVERY_EXCLUDED_SHA256: JSON.stringify(Array(136).fill('0'.repeat(64))),
    },
    { DEV_FLOW_RECOVERY_EXCLUDED_SHA256: ' '.repeat(16385) },
  ]) {
    const env: Record<string, string | undefined> = { ...values, ...changes };
    assertThrows(() => devFlowRecoveryDatabase((k) => env[k]));
  }
  const accepted: Record<string, string> = {
    ...values,
    SUPABASE_DB_URL:
      'postgres://fixture@db.' +
      project +
      '.supabase.co/postgres?sslmode=require&application_name=owned-recovery&connect_timeout=5&pgbouncer=true',
  };
  assertEquals(typeof devFlowRecoveryDatabase((k) => accepted[k]).transaction, 'function');
});

const path = Deno.env.get('DEV_FLOW_TEST_SOCKET');
Deno.test({
  name: 'Flow recovery DB real-driver atomic claim, write, ACK and retained failure cases',
  ignore: !path,
  async fn(t) {
    if (!/^\/tmp\/devflow322-[a-z0-9_]+\/pg$/.test(path ?? ''))
      throw Error('fixture socket required');
    const port = Number(Deno.env.get('DEV_FLOW_TEST_TCP_PORT') || 0);
    const host = Deno.env.get('DEV_FLOW_TEST_TCP_HOST') || '127.0.0.1';
    const address = port ? { host, port } : { path };
    const makeDatabase = (env: FlowRecoveryEnv, connect: FlowRecoveryConnector) =>
      devFlowRecoveryDatabase(env, port ? connect : { kind: 'plaintext-unix-test', connect });
    const sql = postgres({
      ...address,
      username: 'postgres',
      database: 'postgres',
      max: 1,
      connect_timeout: 5,
      connection: {
        statement_timeout: 10000,
        transaction_timeout: 30000,
        lock_timeout: 3000,
      },
      ssl: false,
      onnotice: () => {},
    });
    const values = await environment();
    const db = makeDatabase(
      (k) => values[k],
      (socket) => {
        if (port) socket.connect(port, host);
        else socket.connect(path!);
      },
    );
    const message = {
      schema: 'public',
      table: 'flows',
      id,
      version,
      edgeFunction: 'embedding_ft',
      contentFunction: 'flows_embedding_ft_input',
      embeddingColumn: 'embedding_ft',
    };
    async function reset(messages = 1, failure = false) {
      await sql`truncate public.flows,util.embedding_job_failures,util.pending_embedding_jobs,
        util.dataset_derivative_rebuild_requests,private.dataset_display_settings`;
      await sql`select set_config('dev_flow_fixture.reject_ack','off',false)`;
      await sql`update private.dev_flow_fixture_marker set fault=null`;
      await sql`select pgmq.purge_queue('embedding_jobs')`;
      await sql`insert into public.flows(id,version,user_id,json_ordered,json,modified_at,embedding_ft_at,
        extracted_md,search_text,rule_verification,state_code) values(
        ${id}::uuid,${version},'20000000-1111-4111-8111-111111111111',
        '{"flowDataSet":{"name":"Synthetic"}}'::json,'{"flowDataSet":{"name":"Synthetic"}}'::jsonb,
        '2026-12-15 01:02:03.123456+00','2026-12-14 01:02:03.987654+00',
        'synthetic-input',array['synthetic'],true,100)`;
      for (let i = 0; i < messages; i++) {
        await sql`select pgmq.send('embedding_jobs',${JSON.stringify(message)}::text::jsonb)`;
      }
      if (failure) {
        await sql`insert into util.embedding_job_failures(queue_name,msg_id,read_count,reason,message,failed_at)
          values('embedding_jobs',999,20,'read_ct reached retry cap 20',
          ${JSON.stringify(message)}::text::jsonb,'2026-12-14 02:03:04.123456+00')`;
      }
    }
    async function entry(): Promise<FlowEntry> {
      const [f] = await sql`select id::text,trim(version::text) as version,xmin::text as "rowXmin",
        modified_at::text as "modifiedAt",embedding_ft_at::text as "embeddingFtAt",
        encode(sha256(convert_to(json_ordered::text,'UTF8')),'hex') as "bodySha256",
        encode(sha256(convert_to(user_id::text,'UTF8')),'hex') as "ownerSha256",
        encode(sha256(convert_to(api.flows_embedding_ft_input(f),'UTF8')),'hex') as "inputSha256",
        octet_length(convert_to(api.flows_embedding_ft_input(f),'UTF8')) as "inputBytes",
        encode(sha256(convert_to(search_text::text,'UTF8')),'hex') as "searchSha256",
        rule_verification as "ruleVerification" from public.flows f where id=${id}::uuid`;
      const messages = await sql`select msg_id::text as "messageId",xmin::text as "rowXmin",
        encode(sha256(convert_to(message::text,'UTF8')),'hex') as "messageSha256",
        vt::text as "visibleAt",read_ct as "readCount"
        from pgmq.q_embedding_jobs order by msg_id`;
      const failures = await sql`select id::text as "failureId",msg_id::text as "messageId",
        encode(sha256(convert_to(message::text,'UTF8')),'hex') as "messageSha256",
        failed_at::text as "failedAt",read_count as "readCount",reason from util.embedding_job_failures`;
      return {
        ...f,
        messages: [...messages],
        failure: failures[0] ?? null,
        scopeSha256: await sha('reviewed-exact-synthetic-source-closure'),
      } as FlowEntry;
    }
    async function queue() {
      return [
        ...(await sql`select msg_id::text,read_ct,vt::text,message::text,xmin::text
        from pgmq.q_embedding_jobs order by msg_id`),
      ];
    }
    const vector = Array(1024).fill(0.001);
    try {
      const [fixture] = await sql`select marker from private.dev_flow_fixture_marker`;
      assertEquals(fixture.marker, 'owned-synthetic-3156');
      await t.step('peer closing without data cannot leave an owned connection', async () => {
        const emptyPath = path + '-empty';
        const server = Deno.listen({ transport: 'unix', path: emptyPath });
        const accept = server.accept().then((conn) => conn.close());
        try {
          const empty = makeDatabase(
            (k) => values[k],
            (socket) => {
              socket.connect(emptyPath);
            },
          );
          await assertRejects(() => empty.transaction(() => Promise.resolve('unreachable')));
          await accept;
        } finally {
          server.close();
          await Deno.remove(emptyPath);
        }
      });
      await t.step('a connector that never completes is bounded and released', async () => {
        const stalled = makeDatabase(
          (k) => values[k],
          () => {},
        );
        await assertRejects(() => stalled.transaction(() => Promise.resolve('unreachable')));
      });
      await t.step('a connection completing after cancellation is still released', async () => {
        let finish: (() => void) | undefined;
        const late = new Promise<void>((resolve) => {
          finish = resolve;
        });
        const delayed = makeDatabase(
          (k) => values[k],
          (socket) => {
            setTimeout(() => {
              if (port) socket.connect(port, host);
              else socket.connect(path!);
              finish!();
            }, 5100);
          },
        );
        await assertRejects(() => delayed.transaction(() => Promise.resolve('unreachable')));
        await late;
        await new Promise((resolve) => setTimeout(resolve, 200));
      });
      if (port)
        await t.step('the Unix-only plaintext fixture cannot open a TCP session', async () => {
          let called = false;
          const invalid = devFlowRecoveryDatabase((k) => values[k], {
            kind: 'plaintext-unix-test',
            connect: (socket) => {
              socket.connect(port, host);
            },
          });
          await assertRejects(() =>
            invalid.transaction(() => {
              called = true;
              return Promise.resolve(null);
            }),
          );
          assertEquals(called, false);
        });
      await t.step('pooler marker and application identity remain usable', async () => {
        await reset(1);
        const e = await entry(),
          before = await queue();
        const supplied: Record<string, string> = {
          ...values,
          SUPABASE_DB_URL:
            values.SUPABASE_DB_URL +
            (values.SUPABASE_DB_URL.includes('?') ? '&' : '?') +
            'pgbouncer=true&application_name=dev-flow-embedding-recovery',
        };
        const pooler = makeDatabase(
          (k) => supplied[k],
          (socket) => {
            if (port) socket.connect(port, host);
            else socket.connect(path!);
          },
        );
        assertEquals((await pooler.transaction((tx) => tx.read(e, 'readback'))).vector, null);
        assertEquals(await queue(), before);
      });
      for (const [n, failed] of [
        [1, false],
        [2, false],
        [1, true],
        [2, true],
        [0, true],
      ] as const) {
        await t.step('recover exact queue=' + n + ', retained failure=' + failed, async () => {
          await reset(n, failed);
          const e = await entry();
          const beforeFailure = [
            ...(await sql`select row_to_json(f)::text from util.embedding_job_failures f`),
          ];
          const written = await db.transaction(async (tx) => {
            assertEquals((await tx.read(e, 'recover')).vector, null);
            return await tx.write(e, vector);
          });
          assertEquals(written.dimensions, 1024);
          assertEquals(await queue(), []);
          assertEquals(
            [...(await sql`select row_to_json(f)::text from util.embedding_job_failures f`)],
            beforeFailure,
          );
          const observed = await db.transaction((tx) => tx.read(e, 'readback'));
          assertEquals(observed.vector, written);
          await assertRejects(() => db.transaction((tx) => tx.write(e, vector)));
        });
      }
      await t.step(
        'locked target cannot be dispatched, changed or concurrently recovered',
        async () => {
          await reset(2);
          const e = await entry();
          const contender = postgres({
            ...address,
            username: 'postgres',
            database: 'postgres',
            max: 1,
            connect_timeout: 5,
            ssl: false,
            onnotice: () => {},
          });
          try {
            await db.transaction(async (tx) => {
              await tx.read(e, 'recover');
              assertEquals(
                [...(await contender`select * from pgmq.read('embedding_jobs',60,10)`)],
                [],
              );
              const second = makeDatabase(
                (k) => values[k],
                (socket) => {
                  if (port) socket.connect(port, host);
                  else socket.connect(path!);
                },
              );
              await assertRejects(() => second.transaction((other) => other.read(e, 'recover')));
              await contender`select set_config('lock_timeout','50ms',false)`;
              await assertRejects(() => contender`update public.flows set extracted_md='changed'`);
              await tx.write(e, vector);
            });
          } finally {
            await contender.end({ timeout: 1 });
          }
        },
      );
      await t.step('readback takes no lease and preserves exact original messages', async () => {
        await reset(2, true);
        const e = await entry(),
          before = await queue();
        assertEquals((await db.transaction((tx) => tx.read(e, 'readback'))).vector, null);
        assertEquals(await queue(), before);
      });
      const changes = [
        [
          'worldsteel brand',
          async () => {
            await sql`insert into private.dataset_display_settings
          values('flow',${id}::uuid,${version},'worldsteel')`;
          },
        ],
        [
          'escaped source identity',
          async () => {
            const denied = 'deadbeef-abcd-1234-9876-111111111111';
            const list = JSON.parse(values.DEV_FLOW_RECOVERY_EXCLUDED_SHA256);
            list[0] = await sha(denied);
            values.DEV_FLOW_RECOVERY_EXCLUDED_SHA256 = JSON.stringify(list);
            const raw = '{"source":"\\u0044EADBEEF-ABCD-1234-9876-111111111111"}';
            await sql`update public.flows set json_ordered=${raw}::text::json,json=${raw}::text::jsonb`;
          },
        ],
        [
          'overwritten escaped source identity',
          async () => {
            const raw = '{"source":"\\u0044EADBEEF-ABCD-1234-9876-111111111111","source":"safe"}';
            await sql`update public.flows set json_ordered=${raw}::text::json,json=${raw}::text::jsonb`;
          },
        ],
        [
          'pending',
          async () => {
            await sql`insert into util.pending_embedding_jobs
          values('public','flows',${id},${version},'pending')`;
          },
        ],
        [
          'rebuild',
          async () => {
            await sql`insert into util.dataset_derivative_rebuild_requests
          values('flows',${id}::uuid,${version},'queued')`;
          },
        ],
        [
          'three messages',
          async () => {
            await sql`select pgmq.send('embedding_jobs',${JSON.stringify(message)}::text::jsonb)`;
            await sql`select pgmq.send('embedding_jobs',${JSON.stringify(message)}::text::jsonb)`;
          },
        ],
        [
          'read count',
          async () => {
            await sql`update pgmq.q_embedding_jobs set read_ct=1`;
          },
        ],
        [
          'in flight',
          async () => {
            await sql`update pgmq.q_embedding_jobs set vt=clock_timestamp()+interval '1 minute'`;
          },
        ],
        [
          'rebuild route',
          async () => {
            await sql`update pgmq.q_embedding_jobs set message=jsonb_set(
          message,'{contentFunction}','"flows_derivative_rebuild_embedding_input"')`;
          },
        ],
        [
          'extra fields',
          async () => {
            await sql`update pgmq.q_embedding_jobs set message=message||'{"backfill":true}'`;
          },
        ],
      ] as const;
      for (const [name, alter] of changes) {
        await t.step('reject ' + name, async () => {
          await reset();
          await alter();
          const e = await entry(),
            before = await queue();
          // Exclusions are frozen per factory, like the actual environment.
          const restricted = makeDatabase(
            (k) => values[k],
            (socket) => {
              if (port) socket.connect(port, host);
              else socket.connect(path!);
            },
          );
          await assertRejects(() => restricted.transaction((tx) => tx.read(e, 'recover')));
          assertEquals(await queue(), before);
        });
      }
      await t.step('stale body, input, owner and microsecond timestamps reject', async () => {
        for (const query of [
          "update public.flows set extracted_md='different'",
          "update public.flows set modified_at=modified_at+interval '1 microsecond'",
          "update public.flows set user_id='30000000-1111-4111-8111-111111111111'",
          "update public.flows set json_ordered='{}'::json,json='{}'::jsonb",
        ]) {
          await reset();
          const e = await entry();
          await sql.unsafe(query);
          await assertRejects(() => db.transaction((tx) => tx.read(e, 'recover')));
        }
      });
      for (const fault of ['false ACK', 'callback exception']) {
        await t.step('atomic rollback after ' + fault, async () => {
          await reset(2, true);
          const e = await entry(),
            before = await queue();
          if (fault === 'false ACK')
            await sql`update private.dev_flow_fixture_marker set fault='reject_ack'`;
          await assertRejects(() =>
            db.transaction(async (tx) => {
              await tx.read(e, 'recover');
              await tx.write(e, vector);
              if (fault === 'callback exception') throw Error('synthetic callback failure');
            }),
          );
          assertEquals(await queue(), before);
          const [row] = await sql`select embedding_ft is null as empty from public.flows`;
          assertEquals(row.empty, true);
        });
      }
      await t.step('caller cancellation drains delayed SQL before rollback', async () => {
        await reset(2, true);
        const e = await entry(),
          before = await queue();
        await sql`update private.dev_flow_fixture_marker set fault='delay_ack'`;
        const started = performance.now();
        try {
          await assertRejects(() =>
            db.transaction(async (tx) => {
              await tx.read(e, 'recover');
              await Promise.race([
                tx.write(e, vector),
                new Promise((_, reject) =>
                  setTimeout(() => reject(Error('synthetic caller cancellation')), 25),
                ),
              ]);
            }),
          );
          assert(performance.now() - started >= 250);
          assertEquals(await queue(), before);
          await new Promise((resolve) => setTimeout(resolve, 350));
          assertEquals(await queue(), before);
          const [row] = await sql`select embedding_ft is null as empty from public.flows`;
          assertEquals(row.empty, true);
        } finally {
          await sql`update private.dev_flow_fixture_marker set fault=null`;
        }
      });
      await t.step(
        'transaction deadline includes COMMIT and rolls back vector and both acknowledgments',
        async () => {
          await reset(2, true);
          const e = await entry(),
            before = await queue();
          await sql`update private.dev_flow_fixture_marker set fault='slow_commit'`;
          await assertRejects(() =>
            db.transaction(async (tx) => {
              await tx.read(e, 'recover');
              await tx.write(e, vector);
            }),
          );
          const independent = postgres({
            ...address,
            username: 'postgres',
            database: 'postgres',
            max: 1,
            connect_timeout: 5,
            ssl: false,
            onnotice: () => {},
          });
          try {
            assertEquals(
              [
                ...(await independent`select msg_id::text,read_ct,vt::text,message::text,xmin::text
            from pgmq.q_embedding_jobs order by msg_id`),
              ],
              before,
            );
            const [row] = await independent`select embedding_ft is null as empty from public.flows`;
            assertEquals(row.empty, true);
          } finally {
            await independent.end({ timeout: 1 });
          }
        },
      );
    } finally {
      await sql.end({ timeout: 1 });
    }
  },
});

Deno.test(
  'Flow recovery isolates metadata from the pinned PostgreSQL parser and ambient PG defaults',
  async () => {
    const { devFlowRecoveryConnectionOptions } =
      await import('../supabase/functions/_shared/dev_flow_embedding_recovery_db.ts');
    const values = await environment();
    const raw = 'postgresql://fixture:p%40ss%2525@db.' + project + '.supabase.co:6543/postgres';
    const hints =
      '?sslmode=require&sslrootcert=system&application_name=untrusted-label' +
      '&connect_timeout=99&pgbouncer=true&future_metadata=opaque&max=999&prepare=true';
    const supplied = { ...values, SUPABASE_DB_URL: raw + hints };
    const selected = devFlowRecoveryConnectionOptions(
      (key) => supplied[key as keyof typeof supplied],
    );
    assertEquals(selected.hostname, 'db.' + project + '.supabase.co');
    assertEquals(selected.port, 6543);
    assertEquals(selected.database, 'postgres');
    assertEquals(selected.username, 'fixture');
    assertEquals(selected.password(), 'p@ss%25');
    assertEquals(selected.ssl, 'verify-full');
    assertEquals(selected.prepare, false);
    assertEquals(selected.max, 1);
    assertEquals(selected.connect_timeout, 5);
    assertEquals(selected.connection, {
      application_name: 'dev-flow-embedding-recovery',
      statement_timeout: 10000,
      transaction_timeout: 30000,
      lock_timeout: 3000,
    });
    const keys = [
      'PGHOST',
      'PGPORT',
      'PGUSER',
      'PGUSERNAME',
      'PGPASSWORD',
      'PGDATABASE',
      'PGSSL',
      'PGAPPNAME',
      'PGTARGETSESSIONATTRS',
    ];
    const prior = new Map(keys.map((key) => [key, Deno.env.get(key)]));
    try {
      for (const key of keys) Deno.env.set(key, 'untrusted');
      Deno.env.set('PGSSL', 'disable');
      const { pooled: _pooled, ...options } = selected;
      const driver = postgres(options);
      try {
        assertEquals(driver.options.host, ['db.' + project + '.supabase.co']);
        assertEquals(driver.options.port, [6543]);
        assertEquals(driver.options.database, 'postgres');
        assertEquals(driver.options.user, 'fixture');
        assertEquals(driver.options.ssl, 'verify-full');
        assertEquals(driver.options.prepare, false);
        assertEquals(driver.options.max, 1);
        assertEquals(driver.options.connect_timeout, 5);
        assertEquals(driver.options.target_session_attrs, 'read-write');
        assertEquals(driver.options.connection, selected.connection);
        assertEquals(typeof driver.options.pass, 'function');
        assertEquals((driver.options.pass as unknown as () => string)(), 'p@ss%25');
        assertEquals(
          Object.keys(driver.options.connection).sort(),
          ['application_name', 'statement_timeout', 'transaction_timeout', 'lock_timeout'].sort(),
        );
      } finally {
        await driver.end();
      }
      const noPassword = devFlowRecoveryConnectionOptions(
        (key) =>
          ({
            ...values,
            SUPABASE_DB_URL: 'postgres://fixture@db.' + project + '.supabase.co/postgres',
          })[key],
      );
      const { pooled: _empty, ...emptyOptions } = noPassword;
      const emptyDriver = postgres(emptyOptions);
      try {
        assertEquals((emptyDriver.options.pass as unknown as () => string)(), '');
      } finally {
        await emptyDriver.end();
      }
    } finally {
      for (const [key, value] of prior) {
        if (value === undefined) Deno.env.delete(key);
        else Deno.env.set(key, value);
      }
    }
  },
);

Deno.test(
  'Flow recovery database query refusals expose bounded categories without input values',
  async () => {
    const values = await environment();
    const base = 'postgres://fixture@db.' + project + '.supabase.co/postgres?';
    const cases: Array<[string, string]> = [
      ['host=localhost', 'ROUTE'],
      ['Host=localhost', 'ROUTE'],
      ['%68ost=localhost', 'ROUTE'],
      ['port=5433', 'ROUTE'],
      ['dbname=other', 'ROUTE'],
      ['user=other', 'ROUTE'],
      ['password=private-probe', 'ROUTE'],
      ['socket=%2Ftmp%2Fprivate-probe', 'ROUTE'],
      ['options=-c%20role%3Dprivate-probe', 'STARTUP'],
      ['role=private-probe', 'STARTUP'],
      ['statement_timeout=0', 'STARTUP'],
      ['search_path=public', 'STARTUP'],
      ['sslmode=disable', 'TLS'],
      ['sslmode=allow', 'TLS'],
      ['sslmode=prefer', 'TLS'],
      ['sslmode=verify-ca', 'TLS'],
      ['ssl=false', 'TLS'],
      ['sslrootcert=%2Ftmp%2Fprivate-probe', 'TLS'],
      ['sslkey=%2Ftmp%2Fprivate-probe', 'TLS'],
      ['sslnegotiation=direct', 'TLS'],
      ['sslmode=require&SSLMODE=disable', 'DUPLICATE'],
      ['future_metadata=one&future_metadata=two', 'DUPLICATE'],
      ['pgbouncer=private-probe', 'METADATA'],
      ['application_name=', 'METADATA'],
      ['future_metadata=%00', 'METADATA'],
      ['future_metadata=' + 'x'.repeat(1025), 'METADATA'],
      [Array.from({ length: 33 }, (_, i) => 'metadata' + i + '=x').join('&'), 'METADATA'],
    ];
    for (const [query, category] of cases) {
      const error = assertThrows(() =>
        devFlowRecoveryDatabase(
          (key) =>
            ({
              ...values,
              SUPABASE_DB_URL: base + query,
            })[key],
        ),
      );
      assert(error instanceof Error);
      assertEquals(error.message, 'DEV_DATABASE_PARAMETER_' + category);
      assert(!error.message.includes('private-probe'));
      assert(!error.message.includes('postgres://'));
    }
  },
);

Deno.test(
  'a current exact Dev binding only isolates recognized libpq modes while forcing verified TLS',
  async () => {
    const { devFlowRecoveryConnectionOptions } =
      await import('../supabase/functions/_shared/dev_flow_embedding_recovery_db.ts');
    const values = await environment();
    for (const mode of ['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full']) {
      const url = values.SUPABASE_DB_URL + '?sslmode=' + mode;
      const bound = {
        schema: 'dev-flow-verified-tls.v1',
        projectRef: project,
        managedUrlSha256: await sha(url),
        expiresAt: new Date(Date.now() + 300000).toISOString(),
        verifiedOnly: true,
      };
      const selected = devFlowRecoveryConnectionOptions(
        (key) =>
          ({
            ...values,
            SUPABASE_DB_URL: url,
            DEV_FLOW_RECOVERY_DATABASE_TLS_BINDING: JSON.stringify(bound),
          })[key],
      );
      await selected.verifyManagedUrl!();
      assertEquals(selected.ssl, 'verify-full');
      assertEquals(selected.connection.application_name, 'dev-flow-embedding-recovery');
      assertEquals(selected.hostname, 'db.' + project + '.supabase.co');
      assertEquals(selected.database, 'postgres');
      const { pooled: _pooled, verifyManagedUrl: _binding, ...options } = selected;
      const driver = postgres(options);
      try {
        assertEquals(driver.options.ssl, 'verify-full');
        assertEquals(Object.keys(driver.options.connection).sort(), [
          'application_name',
          'lock_timeout',
          'statement_timeout',
          'transaction_timeout',
        ]);
      } finally {
        await driver.end();
      }
    }
  },
);

Deno.test(
  'a changed managed URL or an expired binding cannot create any socket or transaction',
  async () => {
    const values = await environment();
    const exact = values.SUPABASE_DB_URL + '?sslmode=disable';
    const base = {
      schema: 'dev-flow-verified-tls.v1',
      projectRef: project,
      managedUrlSha256: await sha(exact),
      expiresAt: new Date(Date.now() + 300000).toISOString(),
      verifiedOnly: true,
    };
    let connected = false,
      callback = false;
    const mismatched = devFlowRecoveryDatabase(
      (key) =>
        ({
          ...values,
          SUPABASE_DB_URL: exact + '&future_metadata=changed',
          DEV_FLOW_RECOVERY_DATABASE_TLS_BINDING: JSON.stringify(base),
        })[key],
      () => {
        connected = true;
      },
    );
    const failure = await assertRejects(() =>
      mismatched.transaction(() => {
        callback = true;
        return Promise.resolve(null);
      }),
    );
    assert(failure instanceof Error);
    assertEquals(failure.message, 'DEV_DATABASE_TLS_BINDING_MISMATCH');
    assertEquals(connected, false);
    assertEquals(callback, false);
    for (const changes of [
      { projectRef: 'another-project' },
      { verifiedOnly: false },
      { managedUrlSha256: 'bad' },
      { expiresAt: new Date(Date.now() - 1000).toISOString() },
      { expiresAt: new Date(Date.now() + 86401000).toISOString() },
      { extra: 'unsupported' },
      { expiresAt: 'tomorrow' },
    ]) {
      const error = assertThrows(() =>
        devFlowRecoveryDatabase(
          (key) =>
            ({
              ...values,
              SUPABASE_DB_URL: exact,
              DEV_FLOW_RECOVERY_DATABASE_TLS_BINDING: JSON.stringify({ ...base, ...changes }),
            })[key],
        ),
      );
      assert(error instanceof Error);
      assertEquals(error.message, 'DEV_DATABASE_TLS_BINDING');
    }
  },
);

Deno.test(
  'an exact managed digest never allows certificate paths, roles or endpoint overrides',
  async () => {
    const values = await environment();
    for (const [query, category] of [
      ['sslmode=invalid', 'TLS'],
      ['sslrootcert=%2Ftmp%2Fsynthetic', 'TLS'],
      ['sslcert=%2Ftmp%2Fsynthetic', 'TLS'],
      ['sslkey=%2Ftmp%2Fsynthetic', 'TLS'],
      ['channel_binding=require', 'TLS'],
      ['sslnegotiation=direct', 'TLS'],
      ['host=localhost', 'ROUTE'],
      ['password=synthetic', 'ROUTE'],
      ['options=-c%20role%3Dsynthetic', 'STARTUP'],
      ['role=synthetic', 'STARTUP'],
      ['sslmode=disable&sslmode=require', 'DUPLICATE'],
    ]) {
      const url = values.SUPABASE_DB_URL + '?' + query;
      const binding = {
        schema: 'dev-flow-verified-tls.v1',
        projectRef: project,
        managedUrlSha256: await sha(url),
        expiresAt: new Date(Date.now() + 300000).toISOString(),
        verifiedOnly: true,
      };
      const error = assertThrows(() =>
        devFlowRecoveryDatabase(
          (key) =>
            ({
              ...values,
              SUPABASE_DB_URL: url,
              DEV_FLOW_RECOVERY_DATABASE_TLS_BINDING: JSON.stringify(binding),
            })[key],
        ),
      );
      assert(error instanceof Error);
      assertEquals(error.message, 'DEV_DATABASE_PARAMETER_' + category);
    }
  },
);
