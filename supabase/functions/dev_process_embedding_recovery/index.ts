import '@supabase/functions-js/edge-runtime.d.ts';
import { InvokeEndpointCommand, SageMakerRuntimeClient } from '@aws-sdk/client-sagemaker-runtime';
import {
  createDevProcessEmbeddingRecovery,
  DEV44_ENDPOINT,
  DevRecoveryError,
} from '../_shared/dev_process_embedding_recovery.ts';
import { devRecoveryDatabase } from '../_shared/dev_process_embedding_recovery_db.ts';
import { extractEmbeddingVector } from '../_shared/embedding_vector.ts';

const env = (key: string) => Deno.env.get(key);
let database: ReturnType<typeof devRecoveryDatabase> | undefined;

export const handler = createDevProcessEmbeddingRecovery({
  env,
  database: () => (database ??= devRecoveryDatabase(env)),
  async infer(input, signal) {
    if (env('DEV44_SAGEMAKER_ENDPOINT_NAME') !== DEV44_ENDPOINT)
      throw new DevRecoveryError('MODEL_CONFIG_INVALID', 503);
    const accessKeyId = env('DEV44_AWS_ACCESS_KEY_ID');
    const secretAccessKey = env('DEV44_AWS_SECRET_ACCESS_KEY');
    if (!accessKeyId || !secretAccessKey) throw new DevRecoveryError('MODEL_CONFIG_INVALID', 503);
    const client = new SageMakerRuntimeClient({
      region: 'us-east-1',
      maxAttempts: 1,
      credentials: {
        accessKeyId,
        secretAccessKey,
        sessionToken: env('DEV44_AWS_SESSION_TOKEN') || undefined,
      },
    });
    try {
      const output = await client.send(
        new InvokeEndpointCommand({
          EndpointName: DEV44_ENDPOINT,
          ContentType: 'application/json',
          Accept: 'application/json',
          Body: JSON.stringify({ inputs: input }),
        }),
        { abortSignal: signal },
      );
      if (!output.Body || output.Body.byteLength > 262144)
        throw new DevRecoveryError('MODEL_OUTPUT_INVALID', 502);
      return extractEmbeddingVector(
        JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(output.Body)),
      );
    } finally {
      client.destroy();
    }
  },
});
if (import.meta.main) Deno.serve(handler);
