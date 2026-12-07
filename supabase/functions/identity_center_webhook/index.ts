import '@supabase/functions-js/edge-runtime.d.ts';

import type { SupabaseClient } from '@supabase/supabase-js@2';
import { APP_CODE, applyActionToDesiredState } from '../_shared/identity_center.ts';
import {
  decideWebhookAction,
  verifyWebhookSignature,
  type WebhookAction,
  type WebhookEnvelope,
} from '../_shared/identity_center_core.ts';
import { supabaseServiceClient } from '../_shared/supabase_client.ts';

const SECRET = Deno.env.get('IDENTITY_CENTER_WEBHOOK_SECRET') ?? '';

function json(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export type IdentityCenterWebhookHandlerOptions = {
  secret?: string;
  appCode?: string;
  nowSeconds?: () => number;
  supabase?: SupabaseClient;
  applyAction?: (client: SupabaseClient, action: WebhookAction) => Promise<void>;
};

export function createIdentityCenterWebhookHandler(
  options: IdentityCenterWebhookHandlerOptions = {},
) {
  const secret = options.secret ?? SECRET;
  const appCode = options.appCode ?? APP_CODE;
  const supabase = options.supabase ?? supabaseServiceClient;
  const applyAction = options.applyAction ?? applyActionToDesiredState;
  const getNowSeconds = options.nowSeconds;

  return async (req: Request): Promise<Response> => {
    if (req.method !== 'POST') return json(405, { error: 'method not allowed' });

    const rawBody = await req.text();
    const signature = req.headers.get('x-webhook-signature') ?? '';
    const timestamp = req.headers.get('x-webhook-timestamp') ?? '';
    const eventId = req.headers.get('x-webhook-event-id') ?? '';

    // 验签必须先于任何副作用(含库写入)——密钥缺失时不可静默放行,直接失败关闭。
    if (!secret) return json(500, { error: 'IDENTITY_CENTER_WEBHOOK_SECRET 未配置' });
    const verdict = await verifyWebhookSignature({
      secret,
      timestamp,
      rawBody,
      signature,
      nowSeconds: getNowSeconds?.(),
    });
    if (!verdict.valid) return json(401, { error: verdict.reason });

    let envelope: WebhookEnvelope;
    try {
      envelope = JSON.parse(rawBody) as WebhookEnvelope;
    } catch {
      return json(200, { ok: true, ignored: 'unparseable body' }); // 验签已过:畸形体不重试
    }
    // 优先取已签名的 body 字段:eventId header 未被签名覆盖(仅 timestamp+rawBody 参与签名),
    // 而 envelope.eventId 是被签名保护的 rawBody 的一部分,伪造/篡改风险更低。
    const dedupeKey = envelope.eventId || eventId;
    if (!dedupeKey) return json(200, { ok: true, ignored: 'no event id' });

    // 幂等:event_id 主键,冲突即重复投递
    const { data: claimed, error: claimError } = await supabase.rpc('svc_identity_event_claim', {
      p_event_id: dedupeKey,
      p_event_type: envelope.eventType ?? 'unknown',
    });
    if (claimError) return json(500, { error: claimError.message });
    if (!claimed) return json(200, { ok: true, duplicate: true });

    try {
      const action = decideWebhookAction(envelope, appCode);
      if (action.kind === 'ignore') {
        console.log(`[identity_center_webhook] ignore ${envelope.eventType}: ${action.reason}`);
        return json(200, { ok: true, ignored: action.reason });
      }
      await applyAction(supabase, action);
      return json(200, { ok: true });
    } catch (e) {
      // 处理失败:删除幂等记录以允许平台重试
      await supabase.rpc('svc_identity_event_release', { p_event_id: dedupeKey });
      return json(500, { error: e instanceof Error ? e.message : String(e) });
    }
  };
}

if (import.meta.main) {
  Deno.serve(createIdentityCenterWebhookHandler());
}
