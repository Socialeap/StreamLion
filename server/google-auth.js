import { ADMIN_ENTRY_PATH } from "../src/admin-entry.js";
import { observeAccount, OWNER_EMAIL } from "./admin-data.js";
import { completeAdminSignin } from "./admin-auth.js";
import { base64url as b64, base64urlBytes as unb64 } from "./base64.js";
import { FOLDER_MIME } from "../src/drive-folders.js";
import { reserveGoogleRequest, reserveSignIn } from "./google-limits.js";
import { hasCoreLicense, licenseRequired } from "./purchase-access.js";
import { pilotAccess, pilotHistory } from "./pilot-access.js";
import { ownerWorkspaceQa } from "./owner-core-qa.js";
import {
  selectedAccountWorkspaceStatement,
  restoreAccountWorkspace,
  workspacePreferencesReady,
} from "./account-workspace.js";
import { managedAppend } from "./coordination-engine.js";
import {
  CALENDAR_SCOPE,
  insertProjectCalendarEvent,
  projectCalendarEvent,
} from "./google-calendar.js";
const SESSION = "__Host-streamlion-session";
const WORKSPACE = "__Host-streamlion-workspace";
const FLOW = "__Host-streamlion-oauth";
const SCOPE = "openid email https://www.googleapis.com/auth/drive.file";
const MAX_AGE = 90 * 86400;
const hasCalendarScope = (scope) =>
  typeof scope === "string" && scope.split(/\s+/).includes(CALENDAR_SCOPE);
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const random = () => b64(crypto.getRandomValues(new Uint8Array(32)));
export async function hash(value) {
  return b64(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", encoder.encode(value)),
    ),
  );
}
function origin(env) {
  const url = new URL(env.GOOGLE_AUTH_ORIGIN || "");
  if (url.protocol !== "https:" || url.origin !== env.GOOGLE_AUTH_ORIGIN)
    throw new Error("configuration");
  return url.origin;
}
export function googleConfigurationReady(env) {
  if (!(
    env.ENABLE_PERSISTENT_GOOGLE === "true" &&
    env.GOOGLE_SESSIONS &&
    env.GOOGLE_CLIENT_SECRET &&
    env.GOOGLE_TOKEN_ENCRYPTION_KEY &&
    env.VITE_GOOGLE_CLIENT_ID &&
    env.GOOGLE_AUTH_ORIGIN
  ))
    return false;
  try {
    origin(env);
    return unb64(env.GOOGLE_TOKEN_ENCRYPTION_KEY).length === 32;
  } catch {
    return false;
  }
}
async function key(env) {
  const bytes = unb64(env.GOOGLE_TOKEN_ENCRYPTION_KEY);
  if (bytes.length !== 32) throw new Error("configuration");
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}
export async function seal(env, value, context) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(context) },
    await key(env),
    encoder.encode(JSON.stringify(value)),
  );
  return b64(iv) + "." + b64(new Uint8Array(encrypted));
}
export async function unseal(env, value, context) {
  const [iv, cipher] = value.split(".");
  return JSON.parse(
    decoder.decode(
      await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: unb64(iv),
          additionalData: encoder.encode(context),
        },
        await key(env),
        unb64(cipher),
      ),
    ),
  );
}
function cookie(request, name) {
  return (
    request.headers
      .get("Cookie")
      ?.split(";")
      .map((x) => x.trim())
      .find((x) => x.startsWith(name + "="))
      ?.slice(name.length + 1) || ""
  );
}
function setCookie(name, value, age) {
  return `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${age}`;
}
async function workspaceCookie(env, row) {
  const bookmark = await seal(
    env,
    {
      subject: row.google_subject,
      bookId: row.workbook_id || "",
      folderId: row.folder_id || "",
      expiresAt: Date.now() + MAX_AGE * 1000,
    },
    "workspace-selection",
  );
  return setCookie(WORKSPACE, bookmark, MAX_AGE);
}
const headers = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store, max-age=0",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'none'; sandbox",
  "Content-Disposition": "attachment",
};
function json(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers });
}
function redirect(url, cookies = []) {
  // Navigation responses must not inherit the API download/sandbox headers.
  const h = new Headers({
    "Cache-Control": headers["Cache-Control"],
    "Referrer-Policy": headers["Referrer-Policy"],
    "X-Content-Type-Options": headers["X-Content-Type-Options"],
    Location: url,
  });
  for (const c of cookies) h.append("Set-Cookie", c);
  return new Response(null, { status: 303, headers: h });
}
function sameOrigin(request, env) {
  return request.headers.get("Origin") === origin(env);
}
export async function getSession(request, env) {
  const id = cookie(request, SESSION);
  if (!/^[A-Za-z0-9_-]{43}$/.test(id)) return null;
  const row = await env.GOOGLE_SESSIONS.prepare(
    "SELECT * FROM streamlion_google_sessions_v1 WHERE session_hash = ?",
  )
    .bind(await hash(id))
    .first();
  if (row && row.expires_at <= Date.now()) {
    await env.GOOGLE_SESSIONS.prepare(
      "DELETE FROM streamlion_google_sessions_v1 WHERE session_hash = ? AND expires_at <= ?",
    )
      .bind(row.session_hash, Date.now())
      .run();
    return null;
  }
  return row;
}
async function ownerCalendarAvailable(env, session) {
  if (
    env.ENABLE_GOOGLE_CALENDAR !== "owner-only" ||
    session?.email !== OWNER_EMAIL ||
    !session.google_subject
  )
    return false;
  try {
    const owner = await env.GOOGLE_SESSIONS.prepare(
      "SELECT 1 AS allowed FROM streamlion_admin_owners_v1 o JOIN streamlion_admin_policy_v1 p ON p.mode=o.mode WHERE o.mode='live' AND o.google_subject=? AND o.email=? AND o.enabled=1 AND p.enabled=1",
    )
      .bind(session.google_subject, OWNER_EMAIL)
      .first();
    return owner?.allowed === 1;
  } catch {
    // Missing or unavailable enrollment must keep Calendar closed.
    return false;
  }
}

export async function recoverGoogleWorkspace(env, row) {
  return restoreAccountWorkspace(
    env.GOOGLE_SESSIONS,
    row,
    async (kind, id) => {
      const capacity = await reserveGoogleRequest(
        env.GOOGLE_SESSIONS,
        row.google_subject,
        "GET",
      );
      if (!capacity.allowed) throw Error("temporary");
      const check = await googleFetch(
        kind === "workbook"
          ? `https://sheets.googleapis.com/v4/spreadsheets/${id}?fields=spreadsheetId`
          : `https://www.googleapis.com/drive/v3/files/${id}?fields=id,mimeType,trashed,capabilities(canAddChildren)`,
        {
          headers: {
            Authorization: `Bearer ${await accessToken(env, row)}`,
          },
        },
      );
      if ([403, 404].includes(check.status)) return false;
      if (!check.ok) throw Error("temporary");
      const file = await check.json();
      return kind === "workbook"
        ? file.spreadsheetId === id
        : file.id === id &&
            file.mimeType === FOLDER_MIME &&
            !file.trashed &&
            !!file.capabilities?.canAddChildren;
    },
  );
}
export async function googleFetch(url, options) {
  // Workers rejects redirect: "error". Never follow a credential-bearing
  // request to another destination: inspect and reject redirects ourselves.
  const response = await fetch(url, {
    ...options,
    redirect: "manual",
    signal: AbortSignal.timeout(20000),
  });
  if (response.status >= 300 && response.status < 400)
    throw new Error("google_redirect_rejected");
  return response;
}
async function tokenExchange(env, params) {
  return googleFetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.VITE_GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      ...params,
    }),
  });
}
const refreshing = new Map();
export async function accessToken(env, row) {
  const credentials = await unseal(env, row.credentials, row.session_hash);
  if (credentials.expiresAt > Date.now() + 60000)
    return credentials.accessToken;
  if (refreshing.has(row.session_hash)) return refreshing.get(row.session_hash);
  const pending = (async () => {
    const response = await tokenExchange(env, {
      grant_type: "refresh_token",
      refresh_token: credentials.refreshToken,
    });
    const data = await response.json();
    if (!response.ok) {
      if (data.error === "invalid_grant") {
        await env.GOOGLE_SESSIONS.prepare(
          "DELETE FROM streamlion_google_sessions_v1 WHERE session_hash = ? AND credentials = ?",
        )
          .bind(row.session_hash, row.credentials)
          .run();
        throw new Error("reconnect");
      }
      throw new Error("temporary");
    }
    if (!data.access_token || !Number.isFinite(Number(data.expires_in)))
      throw new Error("temporary");
    const next = await seal(
      env,
      {
        accessToken: data.access_token,
        refreshToken: data.refresh_token || credentials.refreshToken,
        ...(credentials.calendar && { calendar: credentials.calendar }),
        expiresAt: Date.now() + Number(data.expires_in) * 1000,
      },
      row.session_hash,
    );
    const update = await env.GOOGLE_SESSIONS.prepare(
      "UPDATE streamlion_google_sessions_v1 SET credentials = ? WHERE session_hash = ? AND credentials = ? AND expires_at > ?",
    )
      .bind(next, row.session_hash, row.credentials, Date.now())
      .run();
    // A disconnect or replacement while refreshing must not resurrect a session.
    if (!update.meta.changes) {
      const latest = await env.GOOGLE_SESSIONS.prepare(
        "SELECT * FROM streamlion_google_sessions_v1 WHERE session_hash = ? AND expires_at > ?",
      )
        .bind(row.session_hash, Date.now())
        .first();
      if (!latest) throw new Error("reconnect");
      return (await unseal(env, latest.credentials, latest.session_hash))
        .accessToken;
    }
    return data.access_token;
  })();
  refreshing.set(row.session_hash, pending);
  try {
    return await pending;
  } finally {
    refreshing.delete(row.session_hash);
  }
}
async function updateSessionCredentials(env, row, credentials) {
  const encrypted = await seal(env, credentials, row.session_hash);
  const result = await env.GOOGLE_SESSIONS.prepare(
    "UPDATE streamlion_google_sessions_v1 SET credentials = ? WHERE session_hash = ? AND credentials = ? AND expires_at > ?",
  )
    .bind(encrypted, row.session_hash, row.credentials, Date.now())
    .run();
  return result.meta.changes > 0;
}

async function calendarAccessToken(env, row) {
  const credentials = await unseal(env, row.credentials, row.session_hash);
  const calendar = credentials.calendar;
  if (!calendar) return null;
  if (calendar.expiresAt > Date.now() + 60000) return calendar.accessToken;
  const response = await tokenExchange(env, {
    grant_type: "refresh_token",
    refresh_token: calendar.refreshToken,
  });
  const tokens = await response.json();
  if (
    tokens.error === "invalid_grant" ||
    (response.ok && tokens.scope != null && !hasCalendarScope(tokens.scope))
  ) {
    delete credentials.calendar;
    await updateSessionCredentials(env, row, credentials);
    return null;
  }
  if (
    !response.ok ||
    !tokens.access_token ||
    !Number.isFinite(Number(tokens.expires_in)) ||
    Number(tokens.expires_in) <= 0
  )
    throw new Error("temporary");
  const updated = await updateSessionCredentials(env, row, {
    ...credentials,
    calendar: {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token || calendar.refreshToken,
      expiresAt: Date.now() + Number(tokens.expires_in) * 1000,
    },
  });
  if (!updated) throw new Error("temporary");
  return tokens.access_token;
}

export function upstreamURL(service, path, method) {
  // Fixed Google hosts, narrow operations, no caller-controlled URL/redirect.
  if (typeof path !== "string" || path.length > 12000 || /[\\#\r\n]/.test(path))
    throw new Error("bad_request");
  const root =
    service === "sheets"
      ? "https://sheets.googleapis.com/v4/spreadsheets"
      : service === "drive"
        ? "https://www.googleapis.com/"
        : "";
  if (!root) throw new Error("bad_request");
  const clean = path.split("?")[0];
  const sheets =
    (method === "GET" && /^\/[\w-]+(?:\/values:batchGet)?$/.test(clean)) ||
    (method === "POST" &&
      (clean === "" ||
        /^\/[\w-]+\/values\/[A-Za-z0-9!%:_-]+:append$/.test(clean)));
  const drive =
    (method === "GET" &&
      /^drive\/v3\/files\/(?:generateIds|[\w-]+)$/.test(clean)) ||
    (method === "GET" && clean === "drive/v3/files") ||
    (method === "POST" &&
      ["upload/drive/v3/files", "drive/v3/files"].includes(clean)) ||
    (method === "PATCH" && /^drive\/v3\/files\/[\w-]+$/.test(clean));
  if (!(service === "sheets" ? sheets : drive)) throw new Error("bad_request");
  const url = new URL(root + path);
  if (url.origin !== new URL(root).origin) throw new Error("bad_request");
  return url;
}
export function validateDriveMutation(url, method, body) {
  if (method === "GET" || url.pathname === "/upload/drive/v3/files") return;
  let data;
  try {
    data = JSON.parse(decoder.decode(body));
  } catch {
    throw new Error("bad_request");
  }
  const validId = (value) =>
    typeof value === "string" && /^[\w-]{1,100}$/.test(value);
  if (method === "PATCH") {
    const allowed = ["addParents", "removeParents", "fields"];
    if (
      !data ||
      typeof data !== "object" ||
      Array.isArray(data) ||
      Object.keys(data).length ||
      [...url.searchParams.keys()].some((key) => !allowed.includes(key)) ||
      !validId(url.searchParams.get("addParents")) ||
      (url.searchParams.has("removeParents") &&
        !url.searchParams.get("removeParents").split(",").every(validId))
    )
      throw new Error("bad_request");
    return;
  }
  if (
    method !== "POST" ||
    url.pathname !== "/drive/v3/files" ||
    !data ||
    typeof data !== "object" ||
    Array.isArray(data) ||
    Object.keys(data).some(
      (key) =>
        !["id", "name", "mimeType", "parents", "appProperties"].includes(key),
    ) ||
    !validId(data.id) ||
    typeof data.name !== "string" ||
    !data.name ||
    data.name.length > 180 ||
    data.mimeType !== FOLDER_MIME ||
    (data.parents != null &&
      (!Array.isArray(data.parents) ||
        data.parents.length !== 1 ||
        !validId(data.parents[0]))) ||
    !["workspace", "project-files", "project"].includes(
      data.appProperties?.streamlionRole,
    ) ||
    Object.keys(data.appProperties).some(
      (key) =>
        !["streamlionRole", "streamlionBook", "streamlionProject"].includes(
          key,
        ),
    ) ||
    Object.values(data.appProperties).some(
      (value) => typeof value !== "string" || !/^[\w-]{1,100}$/.test(value),
    )
  )
    throw new Error("bad_request");
}
async function limitedBody(request, limit = 6 * 1024 * 1024) {
  const reader = request.body?.getReader();
  if (!reader) return undefined;
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new Error("too_large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}
export async function handleGoogle({ request, env, params }) {
  const route = (params.path || []).join("/");
  const url = new URL(request.url);
  if (env.ENABLE_PERSISTENT_GOOGLE !== "true")
    return route === "session"
      ? json({ enabled: false, connected: false })
      : json({ error: "Persistent connection is not enabled." }, 503);
  if (!googleConfigurationReady(env))
    return json({ error: "Google connection setup is incomplete." }, 503);
  let callbackStage = "token_exchange";
  let calendarFlow = false;
  const calendarReturn = (result, cookies = []) =>
    redirect(origin(env) + "/?page=Connections&calendar=" + result, cookies);
  const failed = (reason, cookies = []) =>
    calendarFlow
      ? calendarReturn("failed", cookies)
      : redirect(origin(env) + "/?google=failed&reason=" + reason, cookies);
  try {
    if (url.origin !== origin(env))
      return json(
        { error: "Use the StreamLion production address to connect Google." },
        403,
      );
    if (request.method !== "GET" && !sameOrigin(request, env))
      return json({ error: "Request origin rejected." }, 403);
    if (
      (route === "start" || route === "callback") &&
      request.method === "GET"
    ) {
      // Cloudflare supplies this header. Keep only a keyed hash, never raw IPs.
      const identity = await hash(
        `signin:${env.GOOGLE_TOKEN_ENCRYPTION_KEY}:${request.headers.get("CF-Connecting-IP") || "unknown"}`,
      );
      const capacity = await reserveSignIn(
        env.GOOGLE_SESSIONS,
        identity,
        route,
      );
      if (!capacity.allowed) {
        const limited = json(
          {
            error: "Too many sign-in attempts. Wait a minute, then try again.",
          },
          429,
        );
        limited.headers.set("Retry-After", String(capacity.retryAfter));
        return limited;
      }
    }
    if (route === "start" && request.method === "GET") {
      const stamp = await env.GOOGLE_SESSIONS.prepare(
        "SELECT version FROM streamlion_auth_schema_v1 WHERE version = 1",
      ).first();
      if (!stamp) throw new Error("configuration");
      if (request.headers.get("Sec-Fetch-Site") === "cross-site")
        return json({ error: "Open StreamLion to connect." }, 403);
      const calendar = url.searchParams.get("feature") === "calendar";
      const current =
        calendar && env.ENABLE_GOOGLE_CALENDAR === "owner-only"
          ? await getSession(request, env)
          : null;
      if (calendar && !(await ownerCalendarAvailable(env, current))) return calendarReturn("failed");
      const verifier = random(),
        state = random();
      const adminNonce =
        googleReturnPath(url.searchParams.get("returnTo"), env) ===
        ADMIN_ENTRY_PATH
          ? random()
          : null;
      const flow = await seal(
        env,
        {
          verifier,
          state,
          adminNonce: calendar ? null : adminNonce,
          ...(calendar && { calendarSession: current.session_hash }),
          expiresAt: Date.now() + 600000,
          returnTo: googleReturnPath(url.searchParams.get("returnTo"), env),
        },
        "oauth-flow",
      );
      const target = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      target.search = new URLSearchParams({
        client_id: env.VITE_GOOGLE_CLIENT_ID,
        redirect_uri: origin(env) + "/api/google/callback",
        response_type: "code",
        scope: calendar ? "openid email " + CALENDAR_SCOPE : SCOPE,
        ...(calendar && { login_hint: current.google_subject }),
        access_type: "offline",
        prompt: "consent select_account",
        state,
        code_challenge: await hash(verifier),
        code_challenge_method: "S256",
        ...(adminNonce && !calendar
          ? {
              nonce: adminNonce,
              claims: JSON.stringify({
                id_token: {
                  auth_time: { essential: true },
                  amr: { essential: true },
                },
              }),
            }
          : {}),
      }).toString();
      return redirect(target.toString(), [setCookie(FLOW, flow, 600)]);
    }
    if (route === "callback" && request.method === "GET") {
      const clearFlow = setCookie(FLOW, "", 0);
      let flow;
      try {
        flow = await unseal(env, cookie(request, FLOW), "oauth-flow");
      } catch {
        return redirect(origin(env) + "/?google=expired", [clearFlow]);
      }
      calendarFlow = !!flow.calendarSession;
      if (flow.expiresAt < Date.now())
        return calendarFlow
          ? calendarReturn("failed", [clearFlow])
          : redirect(origin(env) + "/?google=expired", [clearFlow]);
      if (flow.state !== url.searchParams.get("state"))
        // Another tab may own the current flow; reject without clearing it.
        return failed("state_mismatch");
      if (url.searchParams.has("error"))
        return calendarFlow
          ? calendarReturn("cancelled", [clearFlow])
          : redirect(origin(env) + "/?google=cancelled", [clearFlow]);
      if (calendarFlow) {
        const current = await getSession(request, env);
        if (
          current?.session_hash !== flow.calendarSession ||
          !(await ownerCalendarAvailable(env, current))
        )
          return failed("account_check", [clearFlow]);
      }
      const response = await tokenExchange(env, {
        grant_type: "authorization_code",
        code: url.searchParams.get("code") || "",
        code_verifier: flow.verifier,
        redirect_uri: origin(env) + "/api/google/callback",
      });
      const tokens = await response.json();
      if (!response.ok)
        return failed(
          tokens.error === "invalid_client"
            ? "client_rejected"
            : tokens.error === "invalid_grant"
              ? "grant_rejected"
              : "token_exchange",
          [clearFlow],
        );
      if (calendarFlow && !hasCalendarScope(tokens.scope))
        return calendarReturn("cancelled", [clearFlow]);
      if (!tokens.refresh_token) return failed("offline_access", [clearFlow]);
      if (
        !tokens.access_token ||
        !Number.isFinite(Number(tokens.expires_in)) ||
        Number(tokens.expires_in) <= 0 ||
        (!calendarFlow &&
          !tokens.scope
            ?.split(" ")
            .includes("https://www.googleapis.com/auth/drive.file"))
      )
        return failed("token_response", [clearFlow]);
      callbackStage = "account_check";
      const identityResponse = await googleFetch(
        "https://openidconnect.googleapis.com/v1/userinfo",
        {
          headers: { Authorization: `Bearer ${tokens.access_token}` },
        },
      );
      const identity = await identityResponse.json();
      if (
        !identityResponse.ok ||
        !identity.sub ||
        !identity.email ||
        identity.email_verified !== true
      )
        return failed("account_check", [clearFlow]);
      callbackStage = "session_save";
      const previous = await getSession(request, env);
      if (calendarFlow) {
        if (
          previous?.session_hash !== flow.calendarSession ||
          previous.google_subject !== identity.sub ||
          identity.email !== OWNER_EMAIL ||
          !(await ownerCalendarAvailable(env, previous))
        )
          return failed("account_check", [clearFlow]);
        const credentials = await unseal(
          env,
          previous.credentials,
          previous.session_hash,
        );
        const updated = await updateSessionCredentials(env, previous, {
          ...credentials,
          calendar: {
            accessToken: tokens.access_token,
            refreshToken: tokens.refresh_token,
            expiresAt: Date.now() + Number(tokens.expires_in) * 1000,
          },
        });
        return calendarReturn(updated ? "connected" : "failed", [clearFlow]);
      }
      const id = random(),
        sessionHash = await hash(id);
      const encrypted = await seal(
        env,
        {
          accessToken: tokens.access_token,
          refreshToken: tokens.refresh_token,
          expiresAt: Date.now() + Number(tokens.expires_in) * 1000,
        },
        sessionHash,
      );
      // A signed-out bookmark has no authorization power. Use it only after
      // Google has independently verified the exact same account identity.
      let bookmark = null;
      try {
        const saved = await unseal(
          env,
          cookie(request, WORKSPACE),
          "workspace-selection",
        );
        if (
          saved.subject === identity.sub &&
          saved.expiresAt > Date.now() &&
          typeof saved.bookId === "string" &&
          /^[\w-]{0,100}$/.test(saved.bookId) &&
          typeof saved.folderId === "string" &&
          /^[\w-]{0,100}$/.test(saved.folderId)
        )
          bookmark = saved;
      } catch {
        /* absent, expired or tampered bookmarks cannot select a workspace */
      }
      const folder =
        previous?.google_subject === identity.sub
          ? previous.folder_id
          : bookmark?.folderId || "";
      const workbook =
        previous?.google_subject === identity.sub
          ? previous.workbook_id
          : bookmark?.bookId || "";
      const statements = [
        env.GOOGLE_SESSIONS.prepare(
          "INSERT INTO streamlion_google_sessions_v1 (session_hash, google_subject, email, credentials, workbook_id, expires_at, folder_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
        ).bind(
          sessionHash,
          identity.sub,
          identity.email,
          encrypted,
          workbook,
          Date.now() + MAX_AGE * 1000,
          folder || "",
        ),
        env.GOOGLE_SESSIONS.prepare(
          "DELETE FROM streamlion_google_sessions_v1 WHERE expires_at <= ?",
        ).bind(Date.now()),
      ];
      if (previous)
        statements.push(
          env.GOOGLE_SESSIONS.prepare(
            "DELETE FROM streamlion_google_sessions_v1 WHERE session_hash = ?",
          ).bind(previous.session_hash),
        );
      await env.GOOGLE_SESSIONS.batch(statements);
      // Operational metadata never breaks ordinary sign-in; absent migration is a no-op.
      try {
        await observeAccount(
          env.GOOGLE_SESSIONS,
          identity,
          env.STREAMLION_PAYMENTS_MODE,
          Date.now(),
        );
      } catch {
        /* report coverage remains qualified */
      }
      if (flow.adminNonce) {
        try {
          await completeAdminSignin(
            env,
            sessionHash,
            identity,
            tokens.id_token,
            flow.adminNonce,
          );
        } catch {
          /* admin requests fail closed without a window */
        }
      }
      const returnPath = googleReturnPath(flow.returnTo, env);
      return redirect(
        origin(env) +
          returnPath +
          (returnPath.includes("?") ? "&" : "?") +
          "google=connected",
        [
          clearFlow,
          setCookie(SESSION, id, MAX_AGE),
          setCookie(WORKSPACE, "", 0),
        ],
      );
    }
    let row = await getSession(request, env);
    if (route === "session" && request.method === "GET") {
      if (!row) return json({ enabled: true, connected: false });
      await accessToken(env, row);
      if (env.ENABLE_GOOGLE_CALENDAR === "owner-only" && row.email === OWNER_EMAIL) {
        row = await getSession(request, env);
        if (!row) return json({ enabled: true, connected: false });
      }
      let recovery;
      if (
        (!row.workbook_id || !row.folder_id) &&
        (await workspacePreferencesReady(env.GOOGLE_SESSIONS)) &&
        (!licenseRequired(env) ||
          (await hasCoreLicense(env, row.google_subject)) ||
          (await ownerWorkspaceQa(env, row)) ||
          (await pilotAccess(env, row.google_subject)))
      ) {
        const restored = await recoverGoogleWorkspace(env, row);
        if (restored?.unavailable) recovery = "unavailable";
        else if (restored) row = restored;
        // A concurrent sign-out cannot acquire a new session or selection cookie.
        else if (!(await getSession(request, env)))
          return json({ enabled: true, connected: false });
      }
      const response = json({
        enabled: true,
        connected: true,
        account: row.email,
        subject: row.google_subject,
        bookId: row.workbook_id,
        folderId: row.folder_id,
        ...((await ownerCalendarAvailable(env, row)) && {
          calendarAvailable: true,
          calendarConnected: !!(
            await unseal(env, row.credentials, row.session_hash)
          ).calendar,
        }),
        ...(recovery ? { workbookRecovery: recovery } : {}),
      });
      // Deliver recovery metadata before sign-out is offered, so a lost
      // sign-out acknowledgment cannot strand the workbook-scoped drafts.
      response.headers.append("Set-Cookie", await workspaceCookie(env, row));
      return response;
    }
    if (route === "signout" && request.method === "POST") {
      // Browser sign-out is deliberately separate from provider disconnect:
      // revoke only this cookie's session, never background grants or other devices.
      if (
        row &&
        request.headers.get("X-StreamLion-Account") !== row.google_subject
      )
        return json(
          {
            error:
              "Google account changed. Reopen StreamLion before signing out.",
          },
          401,
        );
      // Encrypt before deleting: a failure keeps the existing session usable.
      const bookmark = row ? await workspaceCookie(env, row) : null;
      if (row)
        await env.GOOGLE_SESSIONS.prepare(
          "DELETE FROM streamlion_google_sessions_v1 WHERE session_hash = ?",
        )
          .bind(row.session_hash)
          .run();
      const response = json({ connected: false });
      response.headers.set("Set-Cookie", setCookie(SESSION, "", 0));
      if (bookmark) response.headers.append("Set-Cookie", bookmark);
      return response;
    }
    if (!row) return json({ error: "Reconnect Google to continue." }, 401);
    if (request.headers.get("X-StreamLion-Account") !== row.google_subject)
      return json(
        {
          error: "Google account changed. Reopen StreamLion before continuing.",
        },
        401,
      );
    if (route === "disconnect" && request.method === "POST") {
      if (await workspacePreferencesReady(env.GOOGLE_SESSIONS))
        await env.GOOGLE_SESSIONS.prepare(
          "DELETE FROM streamlion_account_workspace_v1 WHERE google_subject=?",
        )
          .bind(row.google_subject)
          .run();
      const coordination = await env.GOOGLE_SESSIONS.prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='streamlion_coordination_connections_v1'",
      ).first();
      if (coordination) {
        await env.GOOGLE_SESSIONS.prepare(
          "UPDATE streamlion_coordination_sessions_v1 SET revoked=1 WHERE job_id IN (SELECT j.id FROM streamlion_coordination_jobs_v1 j JOIN streamlion_coordination_connections_v1 c ON c.id=j.connection_id WHERE c.google_subject=?)",
        )
          .bind(row.google_subject)
          .run();
        const connections = await env.GOOGLE_SESSIONS.prepare(
          "SELECT id FROM streamlion_coordination_connections_v1 WHERE google_subject=?",
        )
          .bind(row.google_subject)
          .all();
        for (const connection of connections.results)
          await env.GOOGLE_SESSIONS.prepare(
            "UPDATE streamlion_coordination_connections_v1 SET revoked=1,credentials=? WHERE id=?",
          )
            .bind(await seal(env, {}, connection.id), connection.id)
            .run();
      }
      await env.GOOGLE_SESSIONS.prepare(
        "DELETE FROM streamlion_google_sessions_v1 WHERE session_hash = ?",
      )
        .bind(row.session_hash)
        .run();
      const response = json({ connected: false });
      response.headers.set("Set-Cookie", setCookie(SESSION, "", 0));
      response.headers.append("Set-Cookie", setCookie(WORKSPACE, "", 0));
      return response;
    }
    if (route === "calendar/disable" && request.method === "POST") {
      if (!(await ownerCalendarAvailable(env, row)))
        return json({ error: "Google Calendar is unavailable." }, 403);
      const credentials = await unseal(env, row.credentials, row.session_hash);
      delete credentials.calendar;
      return (await updateSessionCredentials(env, row, credentials))
        ? json({ calendarConnected: false })
        : json(
            {
              error: "Google connection changed. Refresh before trying again.",
            },
            409,
          );
    }
    // Sign-in/status/disconnect stay accessible so unpaid buyers can authenticate
    // and restore a purchase. Every server-backed workspace operation is gated.
    if (
      licenseRequired(env) &&
      !(await hasCoreLicense(env, row.google_subject)) &&
      !(await ownerWorkspaceQa(env, row)) &&
      !(await pilotAccess(env, row.google_subject)) &&
      !(
        request.method === "GET" &&
        ["sheets", "drive"].includes(route) &&
        (await pilotHistory(env, row.google_subject))
      )
    )
      return json(
        { error: "Purchase StreamLion or restore your purchase to continue." },
        402,
      );
    if (route === "calendar/event" && request.method === "POST") {
      if (!(await ownerCalendarAvailable(env, row)))
        return json({ error: "Google Calendar is unavailable." }, 403);
      const body = await limitedBody(request, 4096);
      let event;
      try {
        event = await projectCalendarEvent(JSON.parse(decoder.decode(body)));
      } catch (e) {
        return json(
          {
            error:
              e instanceof SyntaxError
                ? "Invalid calendar request."
                : e.message,
          },
          400,
        );
      }
      const token = await calendarAccessToken(env, row);
      if (!token)
        return json(
          {
            error: "Connect Google Calendar in StreamLion first.",
            calendarConnected: false,
          },
          403,
        );
      const result = await insertProjectCalendarEvent(
        event,
        async (url, options) => {
          const latest = await getSession(request, env);
          if (
            !latest ||
            !(await ownerCalendarAvailable(env, latest)) ||
            (await unseal(env, latest.credentials, latest.session_hash))
              .calendar?.accessToken !== token
          )
            throw Object.assign(
              new Error(
                "Google Calendar connection changed. Refresh before retrying.",
              ),
              { status: 409 },
            );
          const capacity = await reserveGoogleRequest(
            env.GOOGLE_SESSIONS,
            row.google_subject,
            options.method,
          );
          if (!capacity.allowed)
            throw Object.assign(
              new Error("Google Calendar is busy. Wait a moment, then retry."),
              { status: 429 },
            );
          return googleFetch(url, {
            ...options,
            headers: { ...options.headers, Authorization: "Bearer " + token },
          });
        },
      );
      return json(result.value, result.status);
    }
    if (["workbook", "folder"].includes(route) && request.method === "POST") {
      const isFolder = route === "folder";
      const body = await limitedBody(request, 4096);
      let bookId;
      try {
        const selection = JSON.parse(decoder.decode(body));
        bookId = isFolder ? selection.folderId : selection.bookId;
      } catch {
        throw new Error("bad_request");
      }
      if (!/^[\w-]{1,100}$/.test(bookId || ""))
        return json({ error: "Invalid workbook." }, 400);
      const capacity = await reserveGoogleRequest(
        env.GOOGLE_SESSIONS,
        row.google_subject,
        "GET",
      );
      if (!capacity.allowed) {
        const limited = json(
          {
            error:
              "Google is busy. Wait a moment, then retry choosing your workbook.",
          },
          429,
        );
        limited.headers.set("Retry-After", String(capacity.retryAfter));
        return limited;
      }
      const check = await googleFetch(
        isFolder
          ? `https://www.googleapis.com/drive/v3/files/${bookId}?fields=id,mimeType,trashed,capabilities(canAddChildren)`
          : `https://sheets.googleapis.com/v4/spreadsheets/${bookId}?fields=spreadsheetId`,
        {
          headers: { Authorization: `Bearer ${await accessToken(env, row)}` },
        },
      );
      if (!check.ok)
        return json(
          { error: "Workbook access could not be verified." },
          check.status === 403 || check.status === 404 ? 403 : 503,
        );
      if (isFolder) {
        const file = await check.json();
        if (
          file.mimeType !== FOLDER_MIME ||
          file.trashed ||
          !file.capabilities?.canAddChildren
        )
          return json({ error: "Choose a writable Drive folder." }, 403);
      }
      const selection = env.GOOGLE_SESSIONS.prepare(
        isFolder
          ? "UPDATE streamlion_google_sessions_v1 SET folder_id = ? WHERE session_hash = ? AND expires_at > ?"
          : "UPDATE streamlion_google_sessions_v1 SET workbook_id = ? WHERE session_hash = ? AND expires_at > ?",
      ).bind(bookId, row.session_hash, Date.now());
      const saved = (await workspacePreferencesReady(env.GOOGLE_SESSIONS))
        ? (
            await env.GOOGLE_SESSIONS.batch([
              selection,
              selectedAccountWorkspaceStatement(
                env.GOOGLE_SESSIONS,
                row,
                isFolder ? "folder_id" : "workbook_id",
                Date.now(),
              ),
            ])
          )[0]
        : await selection.run();
      if (!saved.meta.changes) return json({ error: "Reconnect Google." }, 401);
      const response = json(isFolder ? { folderId: bookId } : { bookId });
      response.headers.append(
        "Set-Cookie",
        await workspaceCookie(env, {
          ...row,
          [isFolder ? "folder_id" : "workbook_id"]: bookId,
        }),
      );
      return response;
    }
    if (route === "picker-token" && request.method === "POST")
      return json({ accessToken: await accessToken(env, row) });
    if (
      (route === "sheets" || route === "drive") &&
      ["GET", "POST", "PATCH"].includes(request.method)
    ) {
      const target = upstreamURL(
        route,
        url.searchParams.get("path"),
        request.method,
      );
      if (Number(request.headers.get("Content-Length")) > 6 * 1024 * 1024)
        return json({ error: "File too large." }, 413);
      const body =
        request.method !== "GET" ? await limitedBody(request) : undefined;
      if (route === "drive")
        validateDriveMutation(target, request.method, body);
      if (body?.byteLength > 6 * 1024 * 1024)
        return json({ error: "File too large." }, 413);
      if (route === "sheets" && request.method === "POST") {
        const managed = await managedAppend(env, row, target, body);
        if (managed) return json(managed);
      }
      const capacity = await reserveGoogleRequest(
        env.GOOGLE_SESSIONS,
        row.google_subject,
        request.method,
      );
      if (!capacity.allowed) {
        const limited = json(
          {
            error:
              "Google is busy. Your draft is kept. Wait a moment, then retry.",
          },
          429,
        );
        limited.headers.set("Retry-After", String(capacity.retryAfter));
        return limited;
      }
      const response = await googleFetch(target, {
        method: request.method,
        headers: {
          Authorization: `Bearer ${await accessToken(env, row)}`,
          "Content-Type":
            request.headers.get("Content-Type") || "application/json",
        },
        body,
      });
      // Never replay a mutation automatically after an uncertain upstream outcome.
      return new Response(response.body, {
        status: response.status,
        headers: {
          ...headers,
          "Content-Type":
            response.headers.get("Content-Type") || "application/octet-stream",
          ...(response.headers.has("Retry-After")
            ? { "Retry-After": response.headers.get("Retry-After") }
            : {}),
        },
      });
    }
    return json({ error: "Unknown Google operation." }, 404);
  } catch (e) {
    if (
      route === "callback" &&
      request.method === "GET" &&
      url.origin === origin(env)
    )
      return failed(callbackStage, [setCookie(FLOW, "", 0)]);
    if (
      Number.isInteger(e.status) &&
      [400, 402, 403, 409, 429].includes(e.status)
    )
      return json({ error: e.message }, e.status);
    const status =
      e.message === "reconnect"
        ? 401
        : e.message === "bad_request"
          ? 400
          : e.message === "too_large"
            ? 413
            : 503;
    return json(
      {
        error:
          status === 401
            ? "Reconnect Google to continue."
            : status === 400
              ? "Invalid Google request."
              : status === 413
                ? "This request is too large. Keep the original file and use a smaller attachment."
                : "Google is temporarily unavailable. Your connection and drafts are preserved. Retry shortly.",
      },
      status,
    );
  }
}

// A narrowly allowed continuation for the optional extension pilot. All other
// destinations retain the existing PWA/purchase behavior; no open redirects.
export function googleReturnPath(value, env) {
  if (value === "purchase" || value === "/api/purchase") return "/api/purchase";
  if (value === "/admin/" || value === ADMIN_ENTRY_PATH)
    return ADMIN_ENTRY_PATH;
  if (value === "/pilot/") return "/pilot/";
  if (value === "credits" || value === "/api/credits") return "/api/credits";
  if (value === "/api/client-requests") return "/api/client-requests";
  if (
    env.ENABLE_CHATGPT_EXTENSION === "true" &&
    typeof value === "string" &&
    value.length <= 6000 &&
    value.startsWith("/api/extension/authorize?") &&
    !value.includes("\\")
  ) {
    try {
      const parsed = new URL(value, origin(env));
      if (
        parsed.origin === origin(env) &&
        parsed.pathname === "/api/extension/authorize" &&
        !parsed.hash
      )
        return parsed.pathname + parsed.search;
    } catch {
      /* fall back to the workspace */
    }
  }
  return "/";
}
