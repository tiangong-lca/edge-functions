import '@supabase/functions-js/edge-runtime.d.ts';
import { InvokeEndpointCommand, SageMakerRuntimeClient } from '@aws-sdk/client-sagemaker-runtime';
import {
  createDevFlowEmbeddingRecovery,
  FlowRecoveryError,
} from '../_shared/dev_flow_embedding_recovery.ts';
import { devFlowRecoveryDatabase } from '../_shared/dev_flow_embedding_recovery_db.ts';
import { DEV44_ENDPOINT } from '../_shared/dev_process_embedding_recovery.ts';
import { extractEmbeddingVector } from '../_shared/embedding_vector.ts';

const env = (name: string) => Deno.env.get(name);
let database: ReturnType<typeof devFlowRecoveryDatabase> | undefined;
export const handler = createDevFlowEmbeddingRecovery({
  env,
  database: () => (database ??= devFlowRecoveryDatabase(env)),
  async infer(input, signal) {
    const accessKeyId = env('DEV44_AWS_ACCESS_KEY_ID'),
      secretAccessKey = env('DEV44_AWS_SECRET_ACCESS_KEY');
    if (env('DEV44_SAGEMAKER_ENDPOINT_NAME') !== DEV44_ENDPOINT || !accessKeyId || !secretAccessKey)
      throw new FlowRecoveryError('MODEL_CONFIG_INVALID', 503);
    const client = new SageMakerRuntimeClient({
      region: 'us-east-1',
      endpoint: 'https://runtime.sagemaker.us-east-1.amazonaws.com',
      maxAttempts: 1,
      credentials: {
        accessKeyId,
        secretAccessKey,
        sessionToken: env('DEV44_AWS_SESSION_TOKEN') || undefined,
      },
    });
    try {
      const result = await client.send(
        new InvokeEndpointCommand({
          EndpointName: DEV44_ENDPOINT,
          ContentType: 'application/json',
          Accept: 'application/json',
          Body: JSON.stringify({ inputs: input }),
        }),
        { abortSignal: signal },
      );
      if (
        !result.Body ||
        result.Body.byteLength > 262144 ||
        (result.$metadata.httpStatusCode ?? 500) !== 200
      )
        throw new FlowRecoveryError('MODEL_OUTPUT_INVALID', 502);
      return extractEmbeddingVector(
        JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(result.Body)),
      );
    } finally {
      client.destroy();
    }
  },
});
if (import.meta.main) Deno.serve(handler);
