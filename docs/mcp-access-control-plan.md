# MCP Access Control Plan

Status: **Phase 1 implemented** (`assertMcpPublicKeyAllowed` in
`web/src/pages/api/public/mcp/index.ts`). Phase 2 is a plan only. (drafted 2026-12-02)

## Problem

The Langfuse MCP endpoint (`/api/public/mcp`) authenticates **only by project API key**
(BasicAuth `pk-lf-…:sk-lf-…`). Anyone holding a project's key pair gets full MCP access
to that project. Langfuse does not know which user is calling, so UI roles
(Owner / Admin / Member / Viewer / None) are not applied.

Relevant code:

- `web/src/pages/api/public/mcp/index.ts`: authenticates via `shadowAuth(...)` and sets
  `userId: undefined // API keys don't have associated users`.
- `web/src/features/mcp/core/define-tool.ts`: every MCP tool declares an `action`
  (e.g. `prompts:read`, `prompts:CUD`) and is authorized against the caller's policies.
- `web/src/features/auth/policy/types.ts`: `Principal` already includes
  `{ kind: "user"; userId; organizations }`, but it is **not wired up**. Only
  `apiKey` and `admin` are resolved (`web/src/features/auth/policy/contextResolver.ts`).
- `packages/shared/src/features/rbac/projectAccessRights.ts`: the UI role → permission table.
- `web/src/features/rbac/constants/apiKeyAccessRights.ts`: the API key → permission table.

### Known gap (out of scope for both phases)

The same project key also works on the **REST API** (`/api/public/traces`, `/observations`, …)
and can read all project data. Langfuse has no ingest-only key type (only `SCORES_INGEST`,
which can create scores only). Both phases below protect **MCP only**. Closing the REST
read path is a separate decision.

---

## Phase 1: Allowlist of public keys for MCP (small)

Goal: only specific API keys (e.g. the one held by the Obot gateway) can use MCP.
All other keys get `403`. Tracing and the UI are unaffected.

### Changes

1. `web/src/env.mjs`: add `LANGFUSE_MCP_ALLOWED_PUBLIC_KEYS` (optional, comma-separated
   list of `pk-lf-…`), next to the existing `LANGFUSE_MCP_ALLOWED_HOSTS`.
2. `docker-compose.yml`: pass `LANGFUSE_MCP_ALLOWED_PUBLIC_KEYS: ${LANGFUSE_MCP_ALLOWED_PUBLIC_KEYS:-}`
   to `langfuse-web`.
3. `web/src/pages/api/public/mcp/index.ts`: after `shadowAuth` succeeds and the
   project-scope check passes:
   - if the env var is **unset/empty**, do nothing (current behaviour, safe default)
   - if `scope.isInAppAgentKey` is true, allow it (the in-app AI agent must keep working)
   - otherwise, if `scope.publicKey` is not in the list, throw
     `ForbiddenError("This API key is not allowed to use MCP")` → 403
4. Tests (server test next to existing MCP tests):
   - env unset → any valid key works
   - env set, listed key → works
   - env set, unlisted key → 403
   - env set, in-app agent key → works
   - whitespace / trailing commas in the env value handled

### Rollout

1. Merge and deploy the code (the env var has **no effect** until this ships).
2. Create a dedicated project API key for Obot. Store it only in Obot and Coolify secrets.
3. Set `LANGFUSE_MCP_ALLOWED_PUBLIC_KEYS=pk-lf-<obot-key>` in Coolify for Langfuse, then redeploy.
4. Verify: Obot works; any other key → 403 on `/api/public/mcp`; tracing unchanged.

### Cons / caveats

- REST API remains readable with any project key (see Known gap).
- All MCP activity appears as one key in Langfuse; per-user control and audit come from Obot.
- The allowlisted key becomes high-value. Rotate it if exposure is suspected.
- Keys are per project: list one key per project Obot needs.
- Direct users of Claude Desktop / Cursor with their own keys get 403.
- Changing the list requires a redeploy of `langfuse-web`.
- A typo in the env value locks Obot out as well.
- Custom fork code, so there may be merge work on upstream updates (small and isolated).

---

## Phase 2: Per-user, role-based MCP access (larger, ~1–2 weeks)

Goal: MCP enforces the **same role permissions as the UI**, per user. A project API key
alone is not enough to use MCP.

### Step 0: Identity method (decision)

| Option | Description | Effort |
|---|---|---|
| **A. Personal access tokens (recommended first)** | Each user creates their own MCP token in the Langfuse UI | Medium |
| B. OAuth 2.1 (MCP spec auth) | The MCP client opens a browser, the user logs into Langfuse | Large (later upgrade) |
| C. Trusted identity header from Obot | Obot asserts the user; Langfuse trusts it from the internal network + a shared secret | Small–medium; Obot-dependent |

The steps below assume **A**.

### Step 1: Database

Prisma model + migration `user_access_tokens`:
`id, userId, hashedToken (unique), displayToken, projectId (nullable), expiresAt (nullable),
lastUsedAt, createdAt, revokedAt`. Store hashed, show once (same pattern as API keys).

### Step 2: UI

"My MCP tokens" page in user settings: create (show once), list (masked), revoke.
Org admins can list and revoke members' tokens.

### Step 3: MCP authentication by user

In `web/src/pages/api/public/mcp/index.ts`, accept `Authorization: Bearer lf_pat_…`:

- verify the hash, not revoked, not expired; update `lastUsedAt`
- load the user and their **current** org membership/role on every request
  (a downgrade or removal takes effect immediately)
- build a `Principal { kind: "user" }` with policies from `projectAccessRights.ts`
  (extend `ContextResolver` with a user path)
- set `context.userId`

### Step 4: Project selection

Either bind the token to one project at creation (simplest), or accept an
`x-langfuse-project-id` header and verify the user is a member of that project.

### Step 5: Permission mapping

MCP tools declare public-API actions (`traces:read`, `metrics:read`, `datasets:CUD`, …).
UI roles use project scopes (`project:read`, `datasets:CUD`, …). Add an explicit mapping
for every action used by tools under `web/src/features/mcp/server/**`, and **deny by
default** for anything unmapped so future tools cannot slip through.

### Step 6: Auth mode switch

`LANGFUSE_MCP_AUTH_MODE = key | user | both` (default `key` = today's behaviour).

- `both` during migration
- `user` afterwards: project API keys get 403 on MCP
- in-app agent keys stay exempt

Phase 1's allowlist can remain as an extra restriction for `key` mode.

### Step 7: Audit

Log `userId`, token id, tool name and project for every MCP call.

### Step 8: Tests

A role matrix (Owner, Admin, Member, Viewer, None) × read/write tools. Also: revoked token,
expired token, wrong project, user removed from org, and every auth mode.

### Step 9: Rollout

Deploy with `both` → users create tokens → move Obot and other clients to tokens →
switch to `user`.

### Constraints

- **OSS roles are organization-wide.** Per-project role overrides require the Langfuse
  Enterprise license (`rbac-project-roles` in
  `web/src/features/entitlements/constants/entitlements.ts`, governed by `ee/LICENSE`).
  This plan must **not** bypass that entitlement. Use the org-level role, as the OSS UI does.
- REST read access with project keys is still out of scope.
- Fork maintenance cost against upstream Langfuse.

---

## Related operational notes (2026-12-02)

- Production disk filled up because ClickHouse internal log tables (`system.trace_log`,
  `system.text_log`, …) had no TTL (~114 GB). They were truncated manually. A permanent
  fix (disable `trace_log`/`text_log`, 7-day TTL on the other log tables via ClickHouse
  config in `docker-compose.yml`) is still pending.
- The commented-out Traefik `lf-mcp-block` router in `docker-compose.yml` (blocks public
  access to `/api/public/mcp`) is a possible extra layer once its routing issue is fixed.
