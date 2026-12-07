// Setup type definitions for built-in Supabase Runtime APIs
import '@supabase/functions-js/edge-runtime.d.ts';

// We'll make a direct Postgres connection to update the document
import postgres from 'postgres';
import { authenticateRequest, AuthMethod } from '../_shared/auth.ts';
import {
  buildEmbeddingFtContentQuery,
  parseEmbeddingFtJobs,
  type EmbeddingFtJob as Job,
  type EmbeddingFtJobError,
} from '../_shared/embedding_ft_job.ts';
import { embeddingFtPostgresOptions } from '../_shared/embedding_ft_postgres.ts';
import { createUnloadWatcher, type UnloadEventTarget } from '../_shared/embedding_queue_runtime.ts';

const EMBEDDING_API_URL = Deno.env.get('EMBEDDING_API_URL');
const EMBEDDING_API_KEY = Deno.env.get('EMBEDDING_API_KEY');
const EMBEDDING_MODEL = Deno.env.get('EMBEDDING_MODEL');

const LOCAL_ONLY_HOSTS = new Set([
  '127.0.0.1',
  'localhost',
  '::1',
  '[::1]',
  'kong',
  'host.docker.internal',
]);

type FailedJob = Job & {
  error: string;
};

type Row = {
  id: string;
  version: string;
  content: unknown;
};

const QUEUE_NAME = 'embedding_jobs';

let sqlClient: ReturnType<typeof postgres> | undefined;

function getSql() {
  if (!sqlClient) {
    sqlClient = postgres(
      // `SUPABASE_DB_URL` is a built-in environment variable
      Deno.env.get('SUPABASE_DB_URL')!,
      embeddingFtPostgresOptions(),
    );
  }
  return sqlClient;
}

function isLocalRuntimeUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl || !rawUrl.trim()) {
    return true;
  }
  try {
    const parsed = new URL(rawUrl.trim());
    const hostname = parsed.hostname.toLowerCase();
    return LOCAL_ONLY_HOSTS.has(hostname) || hostname.startsWith('supabase_db_');
  } catch {
    return false;
  }
}

export function isLocalOnlyEmbeddingRuntime(
  readEnv: (name: string) => string | undefined = (name) => Deno.env.get(name),
): { ok: true } | { ok: false; message: string } {
  if (readEnv('EMBEDDING_FT_LOCAL_ENABLED') !== 'true') {
    return {
      ok: false,
      message: 'embedding_ft_local is disabled (set EMBEDDING_FT_LOCAL_ENABLED=true locally)',
    };
  }

  for (const key of ['REMOTE_SUPABASE_URL', 'SUPABASE_URL', 'SUPABASE_DB_URL']) {
    if (!isLocalRuntimeUrl(readEnv(key))) {
      return {
        ok: false,
        message: 'embedding_ft_local is restricted to local loopback runtimes',
      };
    }
  }

  return { ok: true };
}

export type EmbeddingFtLocalHandlerOptions = {
  authenticate?: typeof authenticateRequest;
  processJob?: (job: Job) => Promise<void>;
  eventTarget?: UnloadEventTarget;
  readEnv?: (name: string) => string | undefined;
};

export function createEmbeddingFtLocalHandler(options: EmbeddingFtLocalHandlerOptions = {}) {
  const authenticate = options.authenticate ?? authenticateRequest;
  const runJob = options.processJob ?? processJob;
  const eventTarget = options.eventTarget ?? globalThis;
  const readEnv = options.readEnv ?? ((name: string) => Deno.env.get(name));

  return async (req: Request): Promise<Response> => {
    const localRuntime = isLocalOnlyEmbeddingRuntime(readEnv);
    if (!localRuntime.ok) {
      return new Response(localRuntime.message, { status: 403 });
    }

    if (req.method !== 'POST') {
      return new Response('expected POST request', { status: 405 });
    }

    if (req.headers.get('content-type') !== 'application/json') {
      return new Response('expected json body', { status: 400 });
    }

    const authResult = await authenticate(req, {
      allowedMethods: [AuthMethod.SERVICE_API_KEY],
    });

    if (!authResult.isAuthenticated) {
      return authResult.response!;
    }

    let pendingJobs: Job[];
    try {
      pendingJobs = parseEmbeddingFtJobs(await req.json());
    } catch (error) {
      const code = (error as EmbeddingFtJobError)?.code ?? 'INVALID_EMBEDDING_JOB_BATCH';
      const message = error instanceof Error ? error.message : 'invalid request body';
      return new Response(JSON.stringify({ error: message, code }), {
        headers: { 'content-type': 'application/json' },
        status: 400,
      });
    }

    // Track jobs that completed successfully
    const completedJobs: Job[] = [];

    // Track jobs that failed due to an error
    const failedJobs: FailedJob[] = [];

    let unloaded = false;

    async function processJobs() {
      while (!unloaded && pendingJobs.length > 0) {
        const currentJob = pendingJobs[0];
        try {
          await runJob(currentJob);
          if (unloaded) {
            break;
          }
          pendingJobs.shift();
          completedJobs.push(currentJob);
        } catch (error) {
          if (unloaded) {
            break;
          }
          pendingJobs.shift();
          const msg = error instanceof Error ? error.message : JSON.stringify(error);
          console.error('job failed', {
            id: currentJob.id,
            version: currentJob.version,
            jobId: currentJob.jobId,
            table: `${currentJob.schema}.${currentJob.table}`,
            contentFunction: currentJob.contentFunction,
            error: msg,
          });
          failedJobs.push({
            ...currentJob,
            error: msg,
          });
        }
      }
    }

    const unload = createUnloadWatcher(eventTarget);
    try {
      // Process jobs while listening for worker termination
      await Promise.race([processJobs(), unload.promise]);
    } catch (error) {
      unloaded = true;
      // If the worker is terminating (e.g. wall clock limit reached),
      // add pending jobs to fail list with termination reason
      failedJobs.push(
        ...pendingJobs.map((job) => ({
          ...job,
          error: error instanceof Error ? error.message : JSON.stringify(error),
        })),
      );
    } finally {
      unload.cleanup();
    }

    // Log completed and failed jobs for traceability
    console.log('finished processing jobs:', {
      completedJobs: completedJobs.length,
      failedJobs: failedJobs.length,
    });

    return new Response(
      JSON.stringify({
        completedJobs,
        failedJobs,
      }),
      {
        // 200 OK response
        status: 200,

        // Custom headers to report job status
        headers: {
          'content-type': 'application/json',
          'x-completed-jobs': completedJobs.length.toString(),
          'x-failed-jobs': failedJobs.length.toString(),
        },
      },
    );
  };
}

if (import.meta.main) {
  Deno.serve(createEmbeddingFtLocalHandler());
}

/**
 * Generates an embedding for the given text.
 */
async function generateEmbedding(text: string) {
  if (!EMBEDDING_API_URL) {
    throw new Error('missing EMBEDDING_API_URL environment variable');
  }

  if (!EMBEDDING_API_KEY) {
    throw new Error('missing EMBEDDING_API_KEY environment variable');
  }

  if (!EMBEDDING_MODEL) {
    throw new Error('missing EMBEDDING_MODEL environment variable');
  }

  const response = await fetch(EMBEDDING_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${EMBEDDING_API_KEY}`,
    },
    body: JSON.stringify({
      model: EMBEDDING_MODEL,
      input: text,
    }),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(
      `embedding API request failed: ${response.status} ${response.statusText} - ${errorBody}`,
    );
  }

  const result = await response.json();
  const embedding =
    Array.isArray(result?.data) && result.data.length > 0 ? result.data[0]?.embedding : undefined;

  if (!embedding) {
    throw new Error('failed to generate embedding from response');
  }

  return embedding;
}

/**
 * Processes an embedding job.
 */
async function processJob(job: Job) {
  const { jobId, id, version, schema, table, contentFunction, embeddingColumn } = job;
  const sql = getSql();

  // Log the id & version for traceability of each job
  console.log('processing embedding job', {
    id,
    version,
    jobId,
    table: `${schema}.${table}`,
    contentFunction,
  });

  // Fetch content for the reviewed allowlisted schema/table/function target
  const contentQuery = buildEmbeddingFtContentQuery(sql, job) as unknown as Promise<[Row]>;
  const [row]: [Row] = await contentQuery;

  if (!row) {
    console.log('row not found or version changed, ACKing job', {
      id,
      version,
      jobId,
      table: `${schema}.${table}`,
    });

    await sql`
      select pgmq.delete(${QUEUE_NAME}, ${jobId}::bigint)
    `;

    return;
  }

  if (typeof row.content !== 'string') {
    console.error('invalid content - expected string, ACKing job', {
      id,
      version,
      jobId,
      table: `${schema}.${table}`,
      contentType: typeof row.content,
    });

    await sql`
      select pgmq.delete(${QUEUE_NAME}, ${jobId}::bigint)
    `;

    return;
  }

  const embedding = await generateEmbedding(row.content);

  const result = await sql`
    update
      ${sql(schema)}.${sql(table)}
    set
      ${sql(embeddingColumn)} = ${JSON.stringify(embedding)},
      embedding_ft_at = now()
    where
      id = ${id} and version = ${version}
  `;

  if (result.count === 0) {
    console.log('no rows affected - record not found or version changed, ACKing job', {
      id,
      version,
      jobId,
      table: `${schema}.${table}`,
    });
  } else {
    console.log('embedding updated successfully', {
      id,
      version,
      jobId,
      table: `${schema}.${table}`,
      rowsAffected: result.count,
    });
  }

  await sql`
    select pgmq.delete(${QUEUE_NAME}, ${jobId}::bigint)
  `;

  // Confirm completion for this id/version
  console.log('finished embedding job', { id, version, jobId });
}
