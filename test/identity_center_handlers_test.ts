import { assertEquals } from 'jsr:@std/assert';
import type { SupabaseClient, User } from '@supabase/supabase-js@2';

import { AuthMethod, type AuthConfig } from '../supabase/functions/_shared/auth.ts';
import type { WebhookAction } from '../supabase/functions/_shared/identity_center_core.ts';
import { createIdentityCenterWebhookHandler } from '../supabase/functions/identity_center_webhook/index.ts';
import { createIdentityLoginSyncHandler } from '../supabase/functions/identity_login_sync/index.ts';

const WEBHOOK_SECRET = 'test-identity-center-webhook-secret';
const APP_CODE = 'tiangong-lca';
const KC_CLIENT_ID = 'tiangong-lca-business-app';
const ACCESS_ROLE = 'tiangong_lca_access';
const FIXED_NOW_SECONDS = 1_760_000_000;
const TEST_USER_ID = '11111111-1111-4111-8111-111111111111';
const TEST_KC_SUB = 'kc-subject-123';

async function signWebhook(secret: string, timestamp: string, rawBody: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await globalThis.crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode(`${timestamp}.${rawBody}`),
  );
  return `sha256=${btoa(String.fromCharCode(...new Uint8Array(mac)))}`;
}

async function buildSignedWebhookRequest(options: {
  body: string;
  secret?: string;
  timestamp?: string;
  signature?: string;
  eventIdHeader?: string;
  method?: string;
}): Promise<Request> {
  const timestamp = options.timestamp ?? String(FIXED_NOW_SECONDS);
  const signature =
    options.signature ??
    (await signWebhook(options.secret ?? WEBHOOK_SECRET, timestamp, options.body));
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-webhook-timestamp': timestamp,
    'x-webhook-signature': signature,
  };
  if (options.eventIdHeader !== undefined) {
    headers['x-webhook-event-id'] = options.eventIdHeader;
  }

  return new Request('http://localhost/functions/v1/identity_center_webhook', {
    method: options.method ?? 'POST',
    headers,
    body: options.method === 'GET' ? undefined : options.body,
  });
}

type RpcCall = { fn: string; args: Record<string, unknown> };

function createWebhookSupabaseMock(
  options: {
    claimResult?: { data: boolean | null; error: { message: string } | null };
    upsertResult?: { data: { user_id?: string | null } | null; error: { message: string } | null };
    readResult?: { data: { status: string } | null; error: { message: string } | null };
    materializeRoleResult?: { data: unknown; error: { message: string } | null };
    updateUserError?: { message: string } | null;
  } = {},
) {
  const rpcCalls: RpcCall[] = [];
  const adminUpdates: Array<{ userId: string; payload: Record<string, unknown> }> = [];

  const supabase = {
    rpc(fn: string, args: Record<string, unknown>) {
      rpcCalls.push({ fn, args });
      if (fn === 'svc_identity_event_claim') {
        return Promise.resolve(options.claimResult ?? { data: true, error: null });
      }
      if (fn === 'svc_identity_event_release') {
        return Promise.resolve({ data: true, error: null });
      }
      if (fn === 'svc_identity_desired_state_upsert') {
        return Promise.resolve(options.upsertResult ?? { data: { user_id: null }, error: null });
      }
      if (fn === 'svc_identity_desired_state_read') {
        return Promise.resolve(options.readResult ?? { data: { status: 'disabled' }, error: null });
      }
      if (fn === 'svc_identity_managed_role_materialize') {
        return Promise.resolve(options.materializeRoleResult ?? { data: true, error: null });
      }
      throw new Error(`Unexpected RPC call: ${fn}`);
    },
    auth: {
      admin: {
        updateUserById(userId: string, payload: Record<string, unknown>) {
          adminUpdates.push({ userId, payload });
          return Promise.resolve({
            data: { user: { id: userId } },
            error: options.updateUserError ?? null,
          });
        },
      },
    },
  } as unknown as SupabaseClient;

  return { supabase, rpcCalls, adminUpdates };
}

Deno.test(
  'identity_center_webhook enforces POST, secret presence, HMAC signature, and ±300s timestamp window before DB access',
  async () => {
    const { supabase, rpcCalls } = createWebhookSupabaseMock();
    const validBody = JSON.stringify({
      eventId: 'evt-1',
      eventType: 'identity.user.disabled',
      eventVersion: 1,
      occurredAt: '2026-12-07T00:00:00Z',
      keycloakSub: TEST_KC_SUB,
    });

    const missingSecretHandler = createIdentityCenterWebhookHandler({
      secret: '',
      appCode: APP_CODE,
      nowSeconds: () => FIXED_NOW_SECONDS,
      supabase,
    });
    const missingSecretRes = await missingSecretHandler(
      await buildSignedWebhookRequest({ body: validBody }),
    );
    assertEquals(missingSecretRes.status, 500);
    assertEquals(rpcCalls, []);

    const handler = createIdentityCenterWebhookHandler({
      secret: WEBHOOK_SECRET,
      appCode: APP_CODE,
      nowSeconds: () => FIXED_NOW_SECONDS,
      supabase,
    });

    const getRes = await handler(await buildSignedWebhookRequest({ body: '', method: 'GET' }));
    assertEquals(getRes.status, 405);

    const badSigRes = await handler(
      await buildSignedWebhookRequest({
        body: validBody,
        signature: 'sha256=invalid-signature',
      }),
    );
    assertEquals(badSigRes.status, 401);
    assertEquals(await badSigRes.json(), { error: 'signature mismatch' });

    const invalidTsRes = await handler(
      await buildSignedWebhookRequest({
        body: validBody,
        timestamp: 'not-a-number',
      }),
    );
    assertEquals(invalidTsRes.status, 401);
    assertEquals(await invalidTsRes.json(), { error: 'invalid timestamp' });

    const expiredRes = await handler(
      await buildSignedWebhookRequest({
        body: validBody,
        timestamp: String(FIXED_NOW_SECONDS - 301),
      }),
    );
    assertEquals(expiredRes.status, 401);
    assertEquals(await expiredRes.json(), { error: 'timestamp out of window' });

    const futureRes = await handler(
      await buildSignedWebhookRequest({
        body: validBody,
        timestamp: String(FIXED_NOW_SECONDS + 301),
      }),
    );
    assertEquals(futureRes.status, 401);
    assertEquals(await futureRes.json(), { error: 'timestamp out of window' });

    // Zero DB calls occurred across all rejected requests.
    assertEquals(rpcCalls, []);

    // Exact ±300s boundary is accepted.
    const boundaryActions: WebhookAction[] = [];
    const boundaryHandler = createIdentityCenterWebhookHandler({
      secret: WEBHOOK_SECRET,
      appCode: APP_CODE,
      nowSeconds: () => FIXED_NOW_SECONDS,
      supabase,
      applyAction: (_client, action) => {
        boundaryActions.push(action);
        return Promise.resolve();
      },
    });
    const boundaryRes = await boundaryHandler(
      await buildSignedWebhookRequest({
        body: validBody,
        timestamp: String(FIXED_NOW_SECONDS - 300),
      }),
    );
    assertEquals(boundaryRes.status, 200);
    assertEquals(await boundaryRes.json(), { ok: true });
    assertEquals(boundaryActions, [
      { kind: 'set-status', keycloakSub: TEST_KC_SUB, status: 'disabled' },
    ]);
  },
);

Deno.test(
  'identity_center_webhook deduplicates claims via signed eventId, ignores unparseable/unrelated events, and releases claim on failure',
  async () => {
    const validBody = JSON.stringify({
      eventId: 'signed-evt-id',
      eventType: 'application.role.assigned',
      eventVersion: 1,
      occurredAt: '2026-12-07T00:00:00Z',
      applicationCode: APP_CODE,
      scopeType: 'global',
      keycloakSub: TEST_KC_SUB,
      roleCode: 'admin',
    });

    // Unparseable signed body returns 200 ignored without claiming.
    {
      const { supabase, rpcCalls } = createWebhookSupabaseMock();
      const handler = createIdentityCenterWebhookHandler({
        secret: WEBHOOK_SECRET,
        appCode: APP_CODE,
        nowSeconds: () => FIXED_NOW_SECONDS,
        supabase,
      });
      const res = await handler(await buildSignedWebhookRequest({ body: '{bad-json' }));
      assertEquals(res.status, 200);
      assertEquals(await res.json(), { ok: true, ignored: 'unparseable body' });
      assertEquals(rpcCalls, []);
    }

    // Duplicate delivery returns 200 duplicate without invoking applyAction or release.
    {
      const { supabase, rpcCalls } = createWebhookSupabaseMock({
        claimResult: { data: false, error: null },
      });
      let applied = 0;
      const handler = createIdentityCenterWebhookHandler({
        secret: WEBHOOK_SECRET,
        appCode: APP_CODE,
        nowSeconds: () => FIXED_NOW_SECONDS,
        supabase,
        applyAction: () => {
          applied += 1;
          return Promise.resolve();
        },
      });
      const res = await handler(
        await buildSignedWebhookRequest({
          body: validBody,
          eventIdHeader: 'spoofed-header-id',
        }),
      );
      assertEquals(res.status, 200);
      assertEquals(await res.json(), { ok: true, duplicate: true });
      assertEquals(applied, 0);
      // Prefers signed envelope.eventId over unsigned x-webhook-event-id header.
      assertEquals(rpcCalls, [
        {
          fn: 'svc_identity_event_claim',
          args: { p_event_id: 'signed-evt-id', p_event_type: 'application.role.assigned' },
        },
      ]);
    }

    // Unrelated applicationCode is claimed and ignored without applying or releasing.
    {
      const { supabase, rpcCalls } = createWebhookSupabaseMock();
      let applied = 0;
      const handler = createIdentityCenterWebhookHandler({
        secret: WEBHOOK_SECRET,
        appCode: APP_CODE,
        nowSeconds: () => FIXED_NOW_SECONDS,
        supabase,
        applyAction: () => {
          applied += 1;
          return Promise.resolve();
        },
      });
      const otherAppBody = JSON.stringify({
        eventId: 'evt-other-app',
        eventType: 'application.role.assigned',
        eventVersion: 1,
        occurredAt: '2026-12-07T00:00:00Z',
        applicationCode: 'other-app',
        scopeType: 'global',
        keycloakSub: TEST_KC_SUB,
        roleCode: 'admin',
      });
      const res = await handler(await buildSignedWebhookRequest({ body: otherAppBody }));
      assertEquals(res.status, 200);
      assertEquals(await res.json(), {
        ok: true,
        ignored: `applicationCode other-app != ${APP_CODE}`,
      });
      assertEquals(applied, 0);
      assertEquals(
        rpcCalls.map((call) => call.fn),
        ['svc_identity_event_claim'],
      );
    }

    // Applying desired state failure releases the idempotency claim and returns 500 for retry.
    {
      const { supabase, rpcCalls } = createWebhookSupabaseMock({
        upsertResult: { data: null, error: { message: 'db write timeout' } },
      });
      const handler = createIdentityCenterWebhookHandler({
        secret: WEBHOOK_SECRET,
        appCode: APP_CODE,
        nowSeconds: () => FIXED_NOW_SECONDS,
        supabase,
      });
      const res = await handler(await buildSignedWebhookRequest({ body: validBody }));
      assertEquals(res.status, 500);
      assertEquals(
        rpcCalls.map((call) => call.fn),
        [
          'svc_identity_event_claim',
          'svc_identity_desired_state_upsert',
          'svc_identity_event_release',
        ],
      );
      assertEquals(rpcCalls[2]?.args, { p_event_id: 'signed-evt-id' });
    }

    // End-to-end success through real applyActionToDesiredState materializes bound user ban & role.
    {
      const { supabase, rpcCalls, adminUpdates } = createWebhookSupabaseMock({
        upsertResult: { data: { user_id: TEST_USER_ID }, error: null },
        readResult: { data: { status: 'disabled' }, error: null },
      });
      const handler = createIdentityCenterWebhookHandler({
        secret: WEBHOOK_SECRET,
        appCode: APP_CODE,
        nowSeconds: () => FIXED_NOW_SECONDS,
        supabase,
      });
      const disableBody = JSON.stringify({
        eventId: 'evt-disable-1',
        eventType: 'identity.user.disabled',
        eventVersion: 1,
        occurredAt: '2026-12-07T00:00:00Z',
        keycloakSub: TEST_KC_SUB,
      });
      const res = await handler(await buildSignedWebhookRequest({ body: disableBody }));
      assertEquals(res.status, 200);
      assertEquals(await res.json(), { ok: true });
      assertEquals(
        rpcCalls.map((call) => call.fn),
        [
          'svc_identity_event_claim',
          'svc_identity_desired_state_upsert',
          'svc_identity_desired_state_read',
          'svc_identity_managed_role_materialize',
        ],
      );
      assertEquals(adminUpdates, [{ userId: TEST_USER_ID, payload: { ban_duration: '87600h' } }]);
    }
  },
);

function createFakeUser(userMetadata: Record<string, unknown> = {}): User {
  return {
    id: TEST_USER_ID,
    email: 'user@example.com',
    role: 'authenticated',
    aud: 'authenticated',
    created_at: '2026-01-01T00:00:00Z',
    app_metadata: {},
    user_metadata: userMetadata,
  };
}

function createLoginSyncServiceMock(
  options: {
    identities?: Array<{ provider: string; id: string }>;
    bindError?: { message: string } | null;
    updateUserError?: { message: string } | null;
  } = {},
) {
  const rpcCalls: RpcCall[] = [];
  const adminUpdates: Array<{ userId: string; payload: Record<string, unknown> }> = [];
  const serviceClient = {
    rpc(fn: string, args: Record<string, unknown>) {
      rpcCalls.push({ fn, args });
      if (fn === 'svc_identity_login_bind') {
        return Promise.resolve({ data: true, error: options.bindError ?? null });
      }
      throw new Error(`Unexpected RPC call: ${fn}`);
    },
    auth: {
      admin: {
        getUserById(userId: string) {
          assertEquals(userId, TEST_USER_ID);
          return Promise.resolve({
            data: {
              user: {
                id: userId,
                identities: options.identities ?? [],
              },
            },
            error: null,
          });
        },
        updateUserById(userId: string, payload: Record<string, unknown>) {
          adminUpdates.push({ userId, payload });
          return Promise.resolve({
            data: { user: { id: userId } },
            error: options.updateUserError ?? null,
          });
        },
      },
    },
  } as unknown as SupabaseClient;

  return { serviceClient, rpcCalls, adminUpdates };
}

Deno.test(
  'identity_login_sync enforces fresh_user auth, identity ownership match, and Keycloak access role admission',
  async () => {
    const authClient = { name: 'auth-client' } as unknown as SupabaseClient;
    const seenAuthConfigs: AuthConfig[] = [];

    // OPTIONS preflight bypasses auth.
    {
      const { serviceClient } = createLoginSyncServiceMock();
      const handler = createIdentityLoginSyncHandler({
        authClient,
        serviceClient,
        authenticate: () => {
          throw new Error('OPTIONS must not invoke authenticate');
        },
      });
      const res = await handler(
        new Request('http://localhost/functions/v1/identity_login_sync', { method: 'OPTIONS' }),
      );
      assertEquals(res.status, 200);
      assertEquals(await res.text(), 'ok');
    }

    // Unauthenticated request returns 401 and explicitly requests fresh_user JWT assurance.
    {
      const { serviceClient, rpcCalls } = createLoginSyncServiceMock();
      const handler = createIdentityLoginSyncHandler({
        authClient,
        serviceClient,
        authenticate: (_req, config) => {
          seenAuthConfigs.push(config ?? {});
          return Promise.resolve({
            isAuthenticated: false,
            response: new Response('Unauthorized', { status: 401 }),
          });
        },
      });
      const res = await handler(
        new Request('http://localhost/functions/v1/identity_login_sync', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ providerToken: 'kc-token' }),
        }),
      );
      assertEquals(res.status, 401);
      assertEquals(seenAuthConfigs, [
        {
          authClient,
          allowedMethods: [AuthMethod.JWT],
          jwtAssurance: 'fresh_user',
        },
      ]);
      assertEquals(rpcCalls, []);
    }

    // Missing or invalid providerToken fails with 401 before identity lookup.
    {
      const { serviceClient, rpcCalls } = createLoginSyncServiceMock({
        identities: [{ provider: 'keycloak', id: TEST_KC_SUB }],
      });
      const handler = createIdentityLoginSyncHandler({
        authClient,
        serviceClient,
        authenticate: () => Promise.resolve({ isAuthenticated: true, user: createFakeUser() }),
        verifyProviderToken: () => Promise.resolve(null),
      });

      const missingRes = await handler(
        new Request('http://localhost/functions/v1/identity_login_sync', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({}),
        }),
      );
      assertEquals(missingRes.status, 401);
      assertEquals(await missingRes.json(), {
        code: 'UNAUTHENTICATED',
        reason: 'missing providerToken',
      });

      const invalidRes = await handler(
        new Request('http://localhost/functions/v1/identity_login_sync', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ providerToken: 'bad-token' }),
        }),
      );
      assertEquals(invalidRes.status, 401);
      assertEquals(await invalidRes.json(), {
        code: 'UNAUTHENTICATED',
        reason: 'invalid provider token',
      });
      assertEquals(rpcCalls, []);
    }

    // Identity ownership mismatch (missing keycloak identity OR foreign keycloak sub) returns 401 with zero mutations.
    for (const identities of [
      [{ provider: 'email', id: TEST_KC_SUB }],
      [{ provider: 'keycloak', id: 'different-kc-sub' }],
    ]) {
      const { serviceClient, rpcCalls, adminUpdates } = createLoginSyncServiceMock({ identities });
      let materialized = 0;
      const handler = createIdentityLoginSyncHandler({
        authClient,
        serviceClient,
        kcClientId: KC_CLIENT_ID,
        accessRole: ACCESS_ROLE,
        authenticate: () => Promise.resolve({ isAuthenticated: true, user: createFakeUser() }),
        verifyProviderToken: () =>
          Promise.resolve({
            sub: TEST_KC_SUB,
            resource_access: { [KC_CLIENT_ID]: { roles: [ACCESS_ROLE] } },
          }),
        materialize: () => {
          materialized += 1;
          return Promise.resolve();
        },
      });
      const res = await handler(
        new Request('http://localhost/functions/v1/identity_login_sync', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ providerToken: 'stolen-kc-token' }),
        }),
      );
      assertEquals(res.status, 401);
      assertEquals(await res.json(), { code: 'UNAUTHENTICATED', reason: 'identity mismatch' });
      assertEquals(rpcCalls, []);
      assertEquals(adminUpdates, []);
      assertEquals(materialized, 0);
    }

    // Role admission rejection (missing role or role only on another client) returns 403 APP_ACCESS_DENIED with zero mutations.
    for (const resourceAccess of [
      {},
      { [KC_CLIENT_ID]: { roles: ['other_role'] } },
      { 'other-client': { roles: [ACCESS_ROLE] } },
    ]) {
      const { serviceClient, rpcCalls, adminUpdates } = createLoginSyncServiceMock({
        identities: [{ provider: 'keycloak', id: TEST_KC_SUB }],
      });
      let materialized = 0;
      const handler = createIdentityLoginSyncHandler({
        authClient,
        serviceClient,
        kcClientId: KC_CLIENT_ID,
        accessRole: ACCESS_ROLE,
        authenticate: () => Promise.resolve({ isAuthenticated: true, user: createFakeUser() }),
        verifyProviderToken: () =>
          Promise.resolve({
            sub: TEST_KC_SUB,
            resource_access: resourceAccess,
          }),
        materialize: () => {
          materialized += 1;
          return Promise.resolve();
        },
      });
      const res = await handler(
        new Request('http://localhost/functions/v1/identity_login_sync', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ providerToken: 'valid-no-role-token' }),
        }),
      );
      assertEquals(res.status, 403);
      assertEquals(await res.json(), {
        code: 'APP_ACCESS_DENIED',
        reason: `缺少准入角色 ${ACCESS_ROLE}`,
      });
      assertEquals(rpcCalls, []);
      assertEquals(adminUpdates, []);
      assertEquals(materialized, 0);
    }
  },
);

Deno.test(
  'identity_login_sync binds identity, materializes state, syncs missing display_name, and returns 503 on post-admission errors',
  async () => {
    const authClient = { name: 'auth-client' } as unknown as SupabaseClient;

    // Happy path with missing display_name syncs profile and returns 200.
    {
      const { serviceClient, rpcCalls, adminUpdates } = createLoginSyncServiceMock({
        identities: [{ provider: 'keycloak', id: TEST_KC_SUB }],
      });
      const materializeCalls: Array<{ keycloakSub: string; userId: string }> = [];
      const handler = createIdentityLoginSyncHandler({
        authClient,
        serviceClient,
        kcClientId: KC_CLIENT_ID,
        accessRole: ACCESS_ROLE,
        authenticate: () =>
          Promise.resolve({
            isAuthenticated: true,
            user: createFakeUser({ existing: 'keep' }),
          }),
        verifyProviderToken: () =>
          Promise.resolve({
            sub: TEST_KC_SUB,
            name: 'Alice LCA',
            resource_access: { [KC_CLIENT_ID]: { roles: [ACCESS_ROLE] } },
          }),
        materialize: (_client, keycloakSub, userId) => {
          materializeCalls.push({ keycloakSub, userId });
          return Promise.resolve();
        },
      });

      const res = await handler(
        new Request('http://localhost/functions/v1/identity_login_sync', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ providerToken: 'valid-kc-token' }),
        }),
      );
      assertEquals(res.status, 200);
      assertEquals(await res.json(), { ok: true });
      assertEquals(rpcCalls, [
        {
          fn: 'svc_identity_login_bind',
          args: { p_keycloak_sub: TEST_KC_SUB, p_user_id: TEST_USER_ID },
        },
      ]);
      assertEquals(materializeCalls, [{ keycloakSub: TEST_KC_SUB, userId: TEST_USER_ID }]);
      assertEquals(adminUpdates, [
        {
          userId: TEST_USER_ID,
          payload: { user_metadata: { existing: 'keep', display_name: 'Alice LCA' } },
        },
      ]);
    }

    // Existing display_name is preserved (no redundant updateUserById call).
    {
      const { serviceClient, adminUpdates } = createLoginSyncServiceMock({
        identities: [{ provider: 'keycloak', id: TEST_KC_SUB }],
      });
      const handler = createIdentityLoginSyncHandler({
        authClient,
        serviceClient,
        kcClientId: KC_CLIENT_ID,
        accessRole: ACCESS_ROLE,
        authenticate: () =>
          Promise.resolve({
            isAuthenticated: true,
            user: createFakeUser({ display_name: 'Custom Name' }),
          }),
        verifyProviderToken: () =>
          Promise.resolve({
            sub: TEST_KC_SUB,
            name: 'Keycloak Name',
            resource_access: { [KC_CLIENT_ID]: { roles: [ACCESS_ROLE] } },
          }),
        materialize: () => Promise.resolve(),
      });
      const res = await handler(
        new Request('http://localhost/functions/v1/identity_login_sync', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ providerToken: 'valid-kc-token' }),
        }),
      );
      assertEquals(res.status, 200);
      assertEquals(adminUpdates, []);
    }

    // Post-admission bind failure returns retryable 503 SYNC_PENDING.
    {
      const { serviceClient } = createLoginSyncServiceMock({
        identities: [{ provider: 'keycloak', id: TEST_KC_SUB }],
        bindError: { message: 'transient db error' },
      });
      const handler = createIdentityLoginSyncHandler({
        authClient,
        serviceClient,
        kcClientId: KC_CLIENT_ID,
        accessRole: ACCESS_ROLE,
        authenticate: () => Promise.resolve({ isAuthenticated: true, user: createFakeUser() }),
        verifyProviderToken: () =>
          Promise.resolve({
            sub: TEST_KC_SUB,
            resource_access: { [KC_CLIENT_ID]: { roles: [ACCESS_ROLE] } },
          }),
        materialize: () => Promise.resolve(),
      });
      const res = await handler(
        new Request('http://localhost/functions/v1/identity_login_sync', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ providerToken: 'valid-kc-token' }),
        }),
      );
      assertEquals(res.status, 503);
      assertEquals(await res.json(), { code: 'SYNC_PENDING' });
    }
  },
);
