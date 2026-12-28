import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import {
  handleGoogle,
  seal,
  unseal,
  hash,
  upstreamURL,
  validateDriveMutation,
} from "../../server/google-auth.js";

function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(
    readFileSync(
      new URL("../../migrations/0001_google_sessions.sql", import.meta.url),
      "utf8",
    ),
  );
  db.exec(
    readFileSync(
      new URL(
        "../../migrations/0002_google_request_limits.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  db.exec(
    readFileSync(
      new URL(
        "../../migrations/0003_google_workspace_folder.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const wrap = (sql, values = []) => ({
    bind: (...args) => wrap(sql, args),
    first: async () => db.prepare(sql).get(...values) || null,
    run: async () => ({
      meta: { changes: db.prepare(sql).run(...values).changes },
    }),
  });
  const env = {
    ENABLE_PERSISTENT_GOOGLE: "true",
    GOOGLE_AUTH_ORIGIN: "https://app.example",
    VITE_GOOGLE_CLIENT_ID: "test.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "server-secret",
    GOOGLE_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64url"),
    GOOGLE_SESSIONS: {
      prepare: wrap,
      batch: async (statements) => {
        db.exec("BEGIN");
        try {
          const results = [];
          for (const s of statements) results.push(await s.run());
          db.exec("COMMIT");
          return results;
        } catch (e) {
          db.exec("ROLLBACK");
          throw e;
        }
      },
    },
  };
  async function session({
    expiredToken = false,
    subject = "account-a",
    id = "a".repeat(43),
  } = {}) {
    const sessionHash = await hash(id);
    const credentials = await seal(
      env,
      {
        accessToken: "synthetic-access",
        refreshToken: "synthetic-refresh",
        expiresAt: Date.now() + (expiredToken ? -1000 : 3600000),
      },
      sessionHash,
    );
    db.prepare(
      "INSERT INTO streamlion_google_sessions_v1 (session_hash,google_subject,email,credentials,workbook_id,expires_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(
      sessionHash,
      subject,
      "provider@example.com",
      credentials,
      "book-a",
      Date.now() + 86400000,
    );
    return id;
  }
  function request(
    route,
    {
      method = "GET",
      cookie = "",
      origin = "https://app.example",
      account = "account-a",
      body,
    } = {},
  ) {
    return handleGoogle({
      env,
      params: { path: route.split("?")[0].split("/") },
      request: new Request("https://app.example/api/google/" + route, {
        method,
        headers: {
          Cookie: cookie ? `__Host-streamlion-session=${cookie}` : "",
          Origin: origin,
          "X-StreamLion-Account": account,
          "Content-Type": "application/json",
        },
        body,
      }),
    });
  }
  return { db, env, session, request };
}

test("a fresh browser restores the verified account workbook, persists explicit changes, and rejects revoked access", async (t) => {
  const { db, env, session, request } = fixture();
  db.exec(
    readFileSync(
      new URL("../../migrations/0027_account_workspace.sql", import.meta.url),
      "utf8",
    ),
  );
  const first = await session();
  let denied = false;
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    calls++;
    assert.match(
      String(url),
      /^https:\/\/sheets.googleapis.com\/v4\/spreadsheets\//,
    );
    return denied
      ? new Response("", { status: 403 })
      : Response.json({ spreadsheetId: "shared-book" });
  });
  assert.equal(
    (
      await request("workbook", {
        cookie: first,
        method: "POST",
        body: JSON.stringify({ bookId: "shared-book" }),
      })
    ).status,
    200,
  );
  const second = await session({ id: "b".repeat(43) });
  db.prepare(
    "UPDATE streamlion_google_sessions_v1 SET workbook_id='' WHERE session_hash=?",
  ).run(await hash(second));
  let status = await request("session", { cookie: second });
  assert.equal(status.status, 200);
  assert.equal((await status.json()).bookId, "shared-book");
  assert.match(
    status.headers.get("Set-Cookie"),
    /__Host-streamlion-workspace=/,
  );
  const other = await session({ id: "c".repeat(43), subject: "account-b" });
  db.prepare(
    "UPDATE streamlion_google_sessions_v1 SET workbook_id='' WHERE session_hash=?",
  ).run(await hash(other));
  assert.equal(
    (await (await request("session", { cookie: other })).json()).bookId,
    "",
  );
  await request("signout", { cookie: second, method: "POST" });
  assert.equal(
    (await (await request("session", { cookie: second })).json()).connected,
    false,
  );
  assert.equal(
    db
      .prepare(
        "SELECT workbook_id FROM streamlion_account_workspace_v1 WHERE google_subject=?",
      )
      .get("account-a").workbook_id,
    "shared-book",
  );
  denied = true;
  const third = await session({ id: "d".repeat(43) });
  db.prepare(
    "UPDATE streamlion_google_sessions_v1 SET workbook_id='' WHERE session_hash=?",
  ).run(await hash(third));
  const unavailable = await (
    await request("session", { cookie: third })
  ).json();
  assert.equal(unavailable.bookId, "");
  assert.equal(unavailable.workbookRecovery, "unavailable");
  assert.equal(
    (
      await request("workbook", {
        cookie: third,
        method: "POST",
        body: JSON.stringify({ bookId: "forbidden" }),
      })
    ).status,
    403,
  );
  assert.equal(
    db
      .prepare(
        "SELECT workbook_id FROM streamlion_account_workspace_v1 WHERE google_subject=?",
      )
      .get("account-a").workbook_id,
    "shared-book",
  );
  assert.equal(calls, 4);
  await request("disconnect", { cookie: first, method: "POST" });
  assert.equal(
    db
      .prepare(
        "SELECT * FROM streamlion_account_workspace_v1 WHERE google_subject=?",
      )
      .get("account-a"),
    undefined,
  );
});

test("saved workbook preferences do not bypass a required Core entitlement", async (t) => {
  const { db, env, session, request } = fixture();
  db.exec(
    readFileSync(
      new URL("../../migrations/0027_account_workspace.sql", import.meta.url),
      "utf8",
    ),
  );
  db.exec(
    "CREATE TABLE streamlion_purchases_v1(order_id TEXT,mode TEXT,google_subject TEXT,status TEXT); INSERT INTO streamlion_account_workspace_v1 VALUES('account-a','private-book','',1)",
  );
  const id = await session();
  db.prepare(
    "UPDATE streamlion_google_sessions_v1 SET workbook_id='' WHERE session_hash=?",
  ).run(await hash(id));
  env.STREAMLION_REQUIRE_LICENSE = "true";
  env.STREAMLION_PAYMENTS_MODE = "live";
  t.mock.method(globalThis, "fetch", async () => {
    throw Error("Unlicensed recovery must not read Google files");
  });
  const response = await request("session", { cookie: id });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).bookId, "");
});

test("browser sign-out removes only its session and preserves background grants and other devices", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("Sign-out must not call Google or another provider");
  });
  const { db, session, request } = fixture();
  const id = await session();
  await session({ id: "b".repeat(43) });
  await session({ id: "c".repeat(43), subject: "account-b" });
  db.exec(`
    CREATE TABLE streamlion_coordination_connections_v1 (id TEXT PRIMARY KEY, google_subject TEXT, credentials TEXT, revoked INTEGER);
    CREATE TABLE streamlion_coordination_jobs_v1 (id TEXT PRIMARY KEY, connection_id TEXT);
    CREATE TABLE streamlion_coordination_sessions_v1 (id TEXT PRIMARY KEY, job_id TEXT, revoked INTEGER);
    INSERT INTO streamlion_coordination_connections_v1 VALUES ('grant-a','account-a','encrypted-background-credentials',0);
    INSERT INTO streamlion_coordination_jobs_v1 VALUES ('job-a','grant-a');
    INSERT INTO streamlion_coordination_sessions_v1 VALUES ('client-a','job-a',0);
  `);
  const otherSessions = db
    .prepare(
      "SELECT * FROM streamlion_google_sessions_v1 WHERE session_hash != ? ORDER BY session_hash",
    )
    .all(await hash(id));
  const response = await request("signout", { method: "POST", cookie: id });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { connected: false });
  assert.match(
    response.headers.get("Set-Cookie"),
    /__Host-streamlion-session=; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=0/,
  );
  assert.equal((await request("session", { cookie: id })).status, 200);
  assert.deepEqual(await (await request("session", { cookie: id })).json(), {
    enabled: true,
    connected: false,
  });
  assert.deepEqual(
    db
      .prepare(
        "SELECT * FROM streamlion_google_sessions_v1 ORDER BY session_hash",
      )
      .all(),
    otherSessions,
  );
  assert.equal(
    db
      .prepare("SELECT credentials FROM streamlion_coordination_connections_v1")
      .get().credentials,
    "encrypted-background-credentials",
  );
  assert.equal(
    db
      .prepare("SELECT revoked FROM streamlion_coordination_connections_v1")
      .get().revoked,
    0,
  );
  assert.equal(
    db.prepare("SELECT revoked FROM streamlion_coordination_sessions_v1").get()
      .revoked,
    0,
  );
  assert.equal(
    (await request("signout", { method: "POST", cookie: id })).status,
    200,
    "Sign-out is safe to retry",
  );
});

test("browser sign-out rejects cross-origin requests and a switched account without deleting a session", async () => {
  const { db, session, request } = fixture();
  const id = await session();
  assert.equal(
    (
      await request("signout", {
        method: "POST",
        cookie: id,
        origin: "https://other.example",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await request("signout", {
        method: "POST",
        cookie: id,
        account: "account-b",
      })
    ).status,
    401,
  );
  assert.equal(
    db.prepare("SELECT count(*) AS n FROM streamlion_google_sessions_v1").get()
      .n,
    1,
  );
});

for (const [subject, corrupt, expected, dropped = false] of [
  ["account-a", false, "book-a"],
  ["account-b", false, ""],
  ["account-a", true, ""],
  ["account-a", false, "book-a", true],
])
  test(`signed-out selection restores only to the verified same account (${subject}, corrupt=${corrupt}, dropped=${dropped})`, async (t) => {
    const f = fixture();
    const id = await f.session();
    f.db.exec("UPDATE streamlion_google_sessions_v1 SET folder_id='folder-a'");
    const restored = await f.request("session", { cookie: id });
    const signedOut = await f.request("signout", {
      method: "POST",
      cookie: id,
    });
    // A lost sign-out response must recover from the bookmark already delivered
    // with the successful session check, even when the delete is retried.
    if (dropped)
      assert.equal(
        (await f.request("signout", { method: "POST", cookie: id })).status,
        200,
      );
    const bookmark = (dropped ? restored : signedOut).headers
      .getSetCookie()
      .find((value) => value.startsWith("__Host-streamlion-workspace="));
    assert(
      bookmark,
      "Remember selection separately from the deleted authorization session",
    );
    assert(!bookmark.includes("account-a") && !bookmark.includes("book-a"));
    assert.match(bookmark, /Secure; HttpOnly; SameSite=Lax/);
    const selectionCookie = corrupt
      ? "__Host-streamlion-workspace=corrupt"
      : bookmark.split(";")[0];
    const status = await handleGoogle({
      env: f.env,
      params: { path: ["session"] },
      request: new Request("https://app.example/api/google/session", {
        headers: { Cookie: selectionCookie },
      }),
    });
    assert.deepEqual(
      await status.json(),
      { enabled: true, connected: false },
      "A bookmark never authorizes access",
    );
    const start = await f.request("start");
    const flowCookie = start.headers.getSetCookie()[0].split(";")[0];
    const flow = await unseal(f.env, flowCookie.split("=")[1], "oauth-flow");
    t.mock.method(
      globalThis,
      "fetch",
      async (url) =>
        new Response(
          JSON.stringify(
            String(url).includes("/token")
              ? {
                  access_token: "synthetic-new-access",
                  refresh_token: "synthetic-new-refresh",
                  expires_in: 3600,
                  scope:
                    "openid email https://www.googleapis.com/auth/drive.file",
                }
              : {
                  sub: subject,
                  email: "synthetic@example.com",
                  email_verified: true,
                },
          ),
        ),
    );
    const callback = await handleGoogle({
      env: f.env,
      params: { path: ["callback"] },
      request: new Request(
        `https://app.example/api/google/callback?state=${flow.state}&code=synthetic`,
        { headers: { Cookie: `${flowCookie}; ${selectionCookie}` } },
      ),
    });
    assert.equal(callback.status, 303);
    const saved = f.db
      .prepare("SELECT * FROM streamlion_google_sessions_v1")
      .get();
    assert.equal(saved.google_subject, subject);
    assert.equal(saved.workbook_id, expected);
    assert.equal(saved.folder_id, expected ? "folder-a" : "");
    assert(
      callback.headers
        .getSetCookie()
        .some(
          (value) =>
            value.startsWith("__Host-streamlion-workspace=;") &&
            value.includes("Max-Age=0"),
        ),
    );
  });

test("vault encryption binds ciphertext to its session and never stores plaintext credentials", async () => {
  const { env, db, session } = fixture();
  await session();
  const row = db.prepare("SELECT * FROM streamlion_google_sessions_v1").get();
  assert.ok(!row.credentials.includes("synthetic"));
  assert.equal(
    (await unseal(env, row.credentials, row.session_hash)).refreshToken,
    "synthetic-refresh",
  );
  await assert.rejects(unseal(env, row.credentials, "different-session"));
});

test("sign-in attempts are limited across requests without storing a raw network address or issuing another authorization cookie", async (t) => {
  t.mock.method(Date, "now", () => 120000);
  const { env, db } = fixture();
  async function start() {
    return handleGoogle({
      env,
      params: { path: ["start"] },
      request: new Request("https://app.example/api/google/start", {
        headers: { "CF-Connecting-IP": "192.0.2.123" },
      }),
    });
  }
  for (let count = 0; count < 5; count++)
    assert.equal((await start()).status, 303);
  const limited = await start();
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get("Retry-After")) >= 1);
  assert.equal(limited.headers.has("Set-Cookie"), false);
  const scopes = db
    .prepare("SELECT scope FROM streamlion_google_request_limits_v1")
    .all();
  assert.equal(JSON.stringify(scopes).includes("192.0.2.123"), false);
  assert.equal(
    JSON.stringify(scopes).includes(env.GOOGLE_TOKEN_ENCRYPTION_KEY),
    false,
  );
  assert.equal(
    db
      .prepare(
        "SELECT used FROM streamlion_google_request_limits_v1 WHERE scope='project:signin:start'",
      )
      .get().used,
    5,
  );
});

test("OAuth start uses PKCE, offline access, fixed callback and secure short-lived flow cookie", async () => {
  const { request } = fixture();
  const response = await request("start");
  assert.equal(response.status, 303);
  const target = new URL(response.headers.get("Location"));
  assert.equal(target.searchParams.get("access_type"), "offline");
  assert.equal(target.searchParams.get("code_challenge_method"), "S256");
  assert.equal(
    target.searchParams.get("redirect_uri"),
    "https://app.example/api/google/callback",
  );
  assert.match(
    response.headers.get("Set-Cookie"),
    /Secure; HttpOnly; SameSite=Lax; Max-Age=600/,
  );
  assert.equal(response.headers.has("Content-Disposition"), false);
  assert.equal(response.headers.has("Content-Security-Policy"), false);
  const missingFlow = await request("callback");
  assert.equal(missingFlow.status, 303);
  assert.equal(
    missingFlow.headers.get("Location"),
    "https://app.example/?google=expired",
  );
});

test("callback rejects mismatched state without calling Google", async () => {
  const { env, request } = fixture();
  const start = await request("start");
  const flow = start.headers.get("Set-Cookie").split(";")[0];
  const response = await handleGoogle({
    env,
    params: { path: ["callback"] },
    request: new Request(
      "https://app.example/api/google/callback?state=attacker&code=bad",
      { headers: { Cookie: flow } },
    ),
  });
  assert.equal(response.status, 303);
  assert.equal(
    response.headers.get("Location"),
    "https://app.example/?google=failed&reason=state_mismatch",
  );
  assert.equal(response.headers.has("Content-Disposition"), false);
  assert.equal(response.headers.has("Content-Security-Policy"), false);
  assert.equal(response.headers.has("Set-Cookie"), false);
});

test("expired OAuth flows return to the app without exchanging a code", async () => {
  const { env } = fixture();
  const flow = await seal(
    env,
    { expiresAt: Date.now() - 1000, state: "expired" },
    "oauth-flow",
  );
  const response = await handleGoogle({
    env,
    params: { path: ["callback"] },
    request: new Request(
      "https://app.example/api/google/callback?state=expired&code=synthetic",
      {
        headers: { Cookie: `__Host-streamlion-oauth=${flow}` },
      },
    ),
  });
  assert.equal(response.status, 303);
  assert.equal(
    response.headers.get("Location"),
    "https://app.example/?google=expired",
  );
  assert.match(response.headers.get("Set-Cookie"), /Max-Age=0/);
});

test("Google exchange failures return to Connections rather than an API download", async () => {
  const { env, request } = fixture();
  const start = await request("start");
  const flowCookie = start.headers.get("Set-Cookie").split(";")[0];
  const flow = await unseal(env, flowCookie.split("=")[1], "oauth-flow");
  const original = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error("temporary upstream failure");
  };
  try {
    const response = await handleGoogle({
      env,
      params: { path: ["callback"] },
      request: new Request(
        `https://app.example/api/google/callback?state=${flow.state}&code=synthetic`,
        {
          headers: { Cookie: flowCookie },
        },
      ),
    });
    assert.equal(response.status, 303);
    assert.equal(
      response.headers.get("Location"),
      "https://app.example/?google=failed&reason=token_exchange",
    );
    assert.equal(response.headers.has("Content-Disposition"), false);
  } finally {
    globalThis.fetch = original;
  }
});

for (const subject of ["account-a", "account-b"])
  test(`callback ${subject === "account-a" ? "preserves" : "isolates"} workbook and folder selection and replaces the old session`, async () => {
    const f = fixture();
    const id = await f.session();
    f.db.exec(
      "UPDATE streamlion_google_sessions_v1 SET folder_id = 'folder-a'",
    );
    const oldStart = await f.request("start");
    const oldCookie = oldStart.headers.get("Set-Cookie").split(";")[0];
    const oldFlow = await unseal(f.env, oldCookie.split("=")[1], "oauth-flow");
    const start = await handleGoogle({
      env: f.env,
      params: { path: ["start"] },
      request: new Request(
        "https://app.example/api/google/start?returnTo=" +
          (subject === "account-a" ? "purchase" : "https://evil.example"),
      ),
    });
    const flowCookie = start.headers.get("Set-Cookie").split(";")[0];
    const flow = await unseal(f.env, flowCookie.split("=")[1], "oauth-flow");
    const original = globalThis.fetch;
    const stale = await handleGoogle({
      env: f.env,
      params: { path: ["callback"] },
      request: new Request(
        `https://app.example/api/google/callback?state=${oldFlow.state}&code=stale-code`,
        { headers: { Cookie: flowCookie } },
      ),
    });
    assert.equal(stale.status, 303);
    assert.equal(stale.headers.has("Set-Cookie"), false);
    // The browser retains flowCookie, so the newer tab can still complete below.
    globalThis.fetch = async (url) =>
      new Response(
        JSON.stringify(
          String(url).includes("/token")
            ? {
                access_token: "new-token",
                refresh_token: "new-refresh",
                expires_in: 3600,
                scope:
                  "openid email https://www.googleapis.com/auth/drive.file",
              }
            : {
                sub: subject,
                email: "second@example.com",
                email_verified: true,
              },
        ),
      );
    try {
      const response = await handleGoogle({
        env: f.env,
        params: { path: ["callback"] },
        request: new Request(
          `https://app.example/api/google/callback?state=${flow.state}&code=synthetic-code`,
          {
            headers: {
              Cookie: flowCookie + `; __Host-streamlion-session=${id}`,
            },
          },
        ),
      });
      assert.equal(response.status, 303);
      assert.equal(
        response.headers.get("Location"),
        `https://app.example${subject === "account-a" ? "/api/purchase" : "/"}?google=connected`,
      );
      const rows = f.db
        .prepare("SELECT * FROM streamlion_google_sessions_v1")
        .all();
      assert.equal(rows.length, 1);
      assert.equal(rows[0].google_subject, subject);
      assert.equal(
        rows[0].workbook_id,
        subject === "account-a" ? "book-a" : "",
      );
      assert.equal(
        rows[0].folder_id,
        subject === "account-a" ? "folder-a" : "",
      );
      assert.equal((await f.request("session", { cookie: id })).status, 200);
      assert.equal(
        (await (await f.request("session", { cookie: id })).json()).connected,
        false,
      );
      assert.match(
        response.headers.get("Set-Cookie"),
        /__Host-streamlion-session=/,
      );
    } finally {
      globalThis.fetch = original;
    }
  });

test("session restores metadata, never exposes tokens, and rejects cross-origin/account mutations", async () => {
  const { request, session } = fixture();
  const id = await session();
  const response = await request("session", { cookie: id });
  assert.deepEqual(await response.json(), {
    enabled: true,
    connected: true,
    account: "provider@example.com",
    subject: "account-a",
    bookId: "book-a",
    folderId: "",
  });
  assert.equal(response.headers.get("Cache-Control"), "no-store, max-age=0");
  assert.equal(
    (
      await request("disconnect", {
        method: "POST",
        cookie: id,
        origin: "https://attacker.example",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await request("disconnect", {
        method: "POST",
        cookie: id,
        account: "account-b",
      })
    ).status,
    401,
  );
  assert.equal(
    (await request("disconnect", { method: "POST", cookie: id })).status,
    200,
  );
  assert.equal(
    (await (await request("session", { cookie: id })).json()).connected,
    false,
  );
});

test("transient refresh failures preserve the vault; revocation removes the session", async () => {
  const { request, session, db } = fixture();
  const id = await session({ expiredToken: true });
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ error: "temporarily_unavailable" }), {
        status: 503,
      });
    assert.equal((await request("session", { cookie: id })).status, 503);
    assert.equal(
      db
        .prepare("SELECT count(*) AS n FROM streamlion_google_sessions_v1")
        .get().n,
      1,
    );
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
    assert.equal((await request("session", { cookie: id })).status, 401);
    assert.equal(
      db
        .prepare("SELECT count(*) AS n FROM streamlion_google_sessions_v1")
        .get().n,
      0,
    );
  } finally {
    globalThis.fetch = original;
  }
});

test("concurrent expired-session reads share renewal and disconnect cannot resurrect the token", async () => {
  const { request, session, db } = fixture();
  const id = await session({ expiredToken: true });
  let complete,
    calls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = () => {
    calls++;
    return new Promise((resolve) => {
      complete = () =>
        resolve(
          new Response(
            JSON.stringify({ access_token: "renewed", expires_in: 3600 }),
          ),
        );
    });
  };
  try {
    const a = request("session", { cookie: id }),
      b = request("session", { cookie: id });
    while (!complete) await new Promise((resolve) => setTimeout(resolve, 0));
    await request("disconnect", { method: "POST", cookie: id });
    complete();
    assert.equal((await a).status, 401);
    assert.equal((await b).status, 401);
    assert.equal(calls, 1);
    assert.equal(
      db
        .prepare("SELECT count(*) AS n FROM streamlion_google_sessions_v1")
        .get().n,
      0,
    );
  } finally {
    globalThis.fetch = original;
  }
});

test("proxy allows only required fixed-host operations", () => {
  assert.equal(
    upstreamURL(
      "sheets",
      "/book/values/Projects!A%3AB:append?valueInputOption=RAW",
      "POST",
    ).hostname,
    "sheets.googleapis.com",
  );
  assert.equal(
    upstreamURL("drive", "upload/drive/v3/files?uploadType=multipart", "POST")
      .hostname,
    "www.googleapis.com",
  );
  for (const [service, path, method] of [
    ["sheets", "//attacker.example", "GET"],
    ["drive", "https://attacker.example", "GET"],
    ["drive", "drive/v3/files/book", "DELETE"],
    ["drive", "drive/v3/files/../other", "GET"],
    ["sheets", "/book:batchUpdate", "POST"],
  ])
    assert.throws(() => upstreamURL(service, path, method));
});

test("successful renewal is encrypted and reused without another Google refresh", async () => {
  const { request, session, db } = fixture();
  const id = await session({ expiredToken: true });
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(
      JSON.stringify({ access_token: "renewed-access", expires_in: 3600 }),
    );
  };
  try {
    assert.equal((await request("session", { cookie: id })).status, 200);
    assert.equal((await request("session", { cookie: id })).status, 200);
    assert.equal(calls, 1);
    assert.ok(
      !db
        .prepare("SELECT credentials FROM streamlion_google_sessions_v1")
        .get()
        .credentials.includes("renewed-access"),
    );
  } finally {
    globalThis.fetch = original;
  }
});

test("workbook selection is remembered only after Google verifies access", async () => {
  const { request, session, db } = fixture();
  const id = await session();
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response("denied", { status: 403 });
    assert.equal(
      (
        await request("workbook", {
          cookie: id,
          method: "POST",
          body: JSON.stringify({ bookId: "new-book" }),
        })
      ).status,
      403,
    );
    assert.equal(
      db.prepare("SELECT workbook_id FROM streamlion_google_sessions_v1").get()
        .workbook_id,
      "book-a",
    );
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ spreadsheetId: "new-book" }));
    assert.equal(
      (
        await request("workbook", {
          cookie: id,
          method: "POST",
          body: JSON.stringify({ bookId: "new-book" }),
        })
      ).status,
      200,
    );
    assert.equal(
      db.prepare("SELECT workbook_id FROM streamlion_google_sessions_v1").get()
        .workbook_id,
      "new-book",
    );
  } finally {
    globalThis.fetch = original;
  }
});

test("proxy carries RAW writes once and prevents Drive content from executing on the app origin", async () => {
  const f = fixture();
  const id = await f.session();
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (url, options) => {
    calls++;
    assert.equal(new URL(url).searchParams.get("valueInputOption"), "RAW");
    assert.equal(options.headers.Authorization, "Bearer synthetic-access");
    assert.equal(
      new TextDecoder().decode(options.body),
      '{"values":[["=source text"]]}',
    );
    return new Response('{"ok":true}');
  };
  try {
    const response = await handleGoogle({
      env: f.env,
      params: { path: ["sheets"] },
      request: new Request(
        "https://app.example/api/google/sheets?path=" +
          encodeURIComponent(
            "/book-a/values/Projects!A%3AB:append?valueInputOption=RAW",
          ),
        {
          method: "POST",
          headers: {
            Cookie: `__Host-streamlion-session=${id}`,
            Origin: "https://app.example",
            "X-StreamLion-Account": "account-a",
          },
          body: '{"values":[["=source text"]]}',
        },
      ),
    });
    assert.equal(response.status, 200);
    assert.equal(calls, 1);
    assert.match(response.headers.get("Content-Security-Policy"), /sandbox/);
    assert.equal(response.headers.get("Content-Disposition"), "attachment");
  } finally {
    globalThis.fetch = original;
  }
});

test("persistent mode fails closed when configuration is missing", async () => {
  const { env, request } = fixture();
  env.GOOGLE_CLIENT_SECRET = "";
  assert.equal((await request("session")).status, 503);
  env.ENABLE_PERSISTENT_GOOGLE = "false";
  assert.deepEqual(await (await request("session")).json(), {
    enabled: false,
    connected: false,
  });
});
test("expired sessions are removed on lookup and malformed or oversized selections never call Google", async () => {
  const f = fixture();
  const id = await f.session();
  const original = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error("Google must not be called");
  };
  try {
    assert.equal(
      (await f.request("workbook", { cookie: id, method: "POST", body: "{" }))
        .status,
      400,
    );
    assert.equal(
      (
        await f.request("workbook", {
          cookie: id,
          method: "POST",
          body: "x".repeat(4097),
        })
      ).status,
      413,
    );
    f.db
      .prepare("UPDATE streamlion_google_sessions_v1 SET expires_at = 0")
      .run();
    assert.equal(
      (await (await f.request("session", { cookie: id })).json()).connected,
      false,
    );
    assert.equal(
      f.db
        .prepare("SELECT COUNT(*) AS count FROM streamlion_google_sessions_v1")
        .get().count,
      0,
    );
  } finally {
    globalThis.fetch = original;
  }
});
test("workbook selection shares the project quota and preserves the previous destination on rejection", async () => {
  const f = fixture();
  const id = await f.session();
  const window = Math.floor(Date.now() / 60000) * 60000;
  f.db
    .prepare("INSERT INTO streamlion_google_request_limits_v1 VALUES (?,?,?)")
    .run("project:read", window, 200);
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response("{}");
  };
  try {
    const response = await f.request("workbook", {
      cookie: id,
      method: "POST",
      body: JSON.stringify({ bookId: "another-book" }),
    });
    assert.equal(response.status, 429);
    assert.ok(Number(response.headers.get("Retry-After")) > 0);
    assert.equal(calls, 0);
    assert.equal(
      f.db
        .prepare("SELECT workbook_id FROM streamlion_google_sessions_v1")
        .get().workbook_id,
      "book-a",
    );
  } finally {
    globalThis.fetch = original;
  }
});

test("folder destination is verified before persistence and restores with the same session", async () => {
  const f = fixture();
  const id = await f.session();
  const original = globalThis.fetch;
  let writable = false;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        id: "folder-a",
        mimeType: "application/vnd.google-apps.folder",
        capabilities: { canAddChildren: writable },
      }),
    );
  try {
    const select = () =>
      f.request("folder", {
        method: "POST",
        cookie: id,
        body: JSON.stringify({ folderId: "folder-a" }),
      });
    assert.equal((await select()).status, 403);
    assert.equal(
      f.db.prepare("SELECT folder_id FROM streamlion_google_sessions_v1").get()
        .folder_id,
      "",
    );
    writable = true;
    assert.equal((await select()).status, 200);
    assert.equal(
      (await (await f.request("session", { cookie: id })).json()).folderId,
      "folder-a",
    );
    assert.equal(
      (
        await f.request("folder", {
          method: "POST",
          cookie: id,
          account: "account-b",
          body: JSON.stringify({ folderId: "folder-b" }),
        })
      ).status,
      401,
    );
    assert.equal(
      f.db.prepare("SELECT folder_id FROM streamlion_google_sessions_v1").get()
        .folder_id,
      "folder-a",
    );
  } finally {
    globalThis.fetch = original;
  }
});
test("folder proxy accepts only folder creation and parent-only moves, never sharing, trashing or replacing file content", () => {
  const body = (data) => new TextEncoder().encode(JSON.stringify(data));
  const folder = {
    id: "new-folder",
    name: "StreamLion",
    mimeType: "application/vnd.google-apps.folder",
    appProperties: { streamlionRole: "workspace" },
  };
  const create = upstreamURL("drive", "drive/v3/files?fields=id", "POST");
  validateDriveMutation(create, "POST", body(folder));
  for (const data of [
    { ...folder, mimeType: "text/plain" },
    { ...folder, permissions: [{}] },
    { ...folder, parents: ["a", "b"] },
    { ...folder, id: "../x" },
    { ...folder, trashed: true },
  ])
    assert.throws(
      () => validateDriveMutation(create, "POST", body(data)),
      /bad_request/,
    );
  const move = upstreamURL(
    "drive",
    "drive/v3/files/book?addParents=folder&removeParents=previous&fields=id,parents",
    "PATCH",
  );
  validateDriveMutation(move, "PATCH", body({}));
  assert.throws(
    () => validateDriveMutation(move, "PATCH", body({ trashed: true })),
    /bad_request/,
  );
  assert.throws(
    () =>
      validateDriveMutation(
        upstreamURL("drive", "drive/v3/files/book?fields=id", "PATCH"),
        "PATCH",
        body({}),
      ),
    /bad_request/,
  );
});

for (const scenario of [
  {
    reason: "client_rejected",
    status: 401,
    token: { error: "invalid_client", error_description: "private-secret" },
  },
  { reason: "grant_rejected", status: 400, token: { error: "invalid_grant" } },
  {
    reason: "token_exchange",
    status: 503,
    token: { error: "private-upstream" },
  },
  { reason: "offline_access", token: { access_token: "private-token" } },
  {
    reason: "token_response",
    token: {
      access_token: "private-token",
      refresh_token: "private-refresh",
      expires_in: 3600,
      scope: "email",
    },
  },
  { reason: "account_check", identity: { email: "private@example.com" } },
  ...[false, undefined, "true", 1].map((email_verified) => ({
    reason: "account_check",
    identity: {
      sub: "private-subject",
      email: "private@example.com",
      email_verified,
    },
  })),
  { reason: "session_save", databaseFailure: true },
]) {
  test(`callback safely identifies ${scenario.reason} without exposing provider data`, async () => {
    const { env, request } = fixture();
    const start = await request("start");
    const flowCookie = start.headers.get("Set-Cookie").split(";")[0];
    const flow = await unseal(env, flowCookie.split("=")[1], "oauth-flow");
    const original = globalThis.fetch;
    const validToken = {
      access_token: "private-token",
      refresh_token: "private-refresh",
      expires_in: 3600,
      scope: "openid email https://www.googleapis.com/auth/drive.file",
    };
    globalThis.fetch = async (url) =>
      new Response(
        JSON.stringify(
          String(url).includes("/token")
            ? scenario.token || validToken
            : scenario.identity || {
                sub: "private-subject",
                email: "private@example.com",
                email_verified: true,
              },
        ),
        {
          status: String(url).includes("/token") ? scenario.status || 200 : 200,
        },
      );
    if (scenario.databaseFailure)
      env.GOOGLE_SESSIONS.batch = async () => {
        throw new Error("private-database-details");
      };
    try {
      const response = await handleGoogle({
        env,
        params: { path: ["callback"] },
        request: new Request(
          `https://app.example/api/google/callback?state=${flow.state}&code=private-code`,
          { headers: { Cookie: flowCookie } },
        ),
      });
      assert.equal(response.status, 303);
      assert.equal(
        response.headers.get("Location"),
        `https://app.example/?google=failed&reason=${scenario.reason}`,
      );
      assert.doesNotMatch(response.headers.get("Location"), /private-/);
      assert.match(response.headers.get("Set-Cookie"), /Max-Age=0/);
    } finally {
      globalThis.fetch = original;
    }
  });
}

for (const entry of ["/admin/", "/api/admin-portal"]) {
  test(`admin OAuth from ${entry} keeps nonce assurance and returns outside the old PWA fallback`, async (t) => {
    const f = fixture();
    t.after(() => f.db.close());
    const start = await handleGoogle({
      env: f.env,
      params: { path: ["start"] },
      request: new Request(
        "https://app.example/api/google/start?returnTo=" +
          encodeURIComponent(entry),
        { headers: { Origin: "https://app.example" } },
      ),
    });
    assert.equal(start.status, 303);
    const location = new URL(start.headers.get("Location"));
    const cookie = start.headers.getSetCookie()[0].split(";")[0];
    const flow = await unseal(
      f.env,
      cookie.slice(cookie.indexOf("=") + 1),
      "oauth-flow",
    );
    assert.ok(
      flow.adminNonce,
      "admin continuation must request nonce-bound assurance",
    );
    assert.equal(location.searchParams.get("nonce"), flow.adminNonce);
    assert.deepEqual(JSON.parse(location.searchParams.get("claims")), {
      id_token: { auth_time: { essential: true }, amr: { essential: true } },
    });
    assert.equal(flow.returnTo, "/api/admin-portal");
    t.mock.method(globalThis, "fetch", async (url) => {
      assert.ok(
        String(url).startsWith("https://oauth2.googleapis.com/token") ||
          String(url).startsWith(
            "https://openidconnect.googleapis.com/v1/userinfo",
          ),
      );
      return new Response(
        JSON.stringify(
          String(url).includes("/token")
            ? {
                access_token: "synthetic-access",
                refresh_token: "synthetic-refresh",
                expires_in: 3600,
                scope:
                  "openid email https://www.googleapis.com/auth/drive.file",
              }
            : {
                sub: "owner",
                email: "shakoure@transcendencemedia.com",
                email_verified: true,
              },
        ),
      );
    });
    const result = await handleGoogle({
      env: f.env,
      params: { path: ["callback"] },
      request: new Request(
        "https://app.example/api/google/callback?state=" +
          flow.state +
          "&code=synthetic",
        { headers: { Cookie: cookie } },
      ),
    });
    assert.equal(result.status, 303);
    assert.equal(
      new URL(result.headers.get("Location")).pathname,
      "/api/admin-portal",
    );
  });
}

test("temporary owner workspace QA allows Picker access only while its server grant and owner role remain valid", async (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  t.mock.method(globalThis, "fetch", async () => {
    throw Error("No external call allowed");
  });
  const cookie = await f.session(),
    now = Date.now(),
    origin = "https://streamlion.transcendencemedia.com";
  f.db.exec(
    "CREATE TABLE streamlion_purchases_v1(order_id TEXT,mode TEXT,google_subject TEXT,status TEXT); CREATE TABLE streamlion_admin_policy_v1(mode TEXT,enabled INTEGER); CREATE TABLE streamlion_admin_owners_v1(mode TEXT,google_subject TEXT,email TEXT,enabled INTEGER); INSERT INTO streamlion_admin_policy_v1 VALUES('live',1); INSERT INTO streamlion_admin_owners_v1 VALUES('live','account-a','shakoure@transcendencemedia.com',1); UPDATE streamlion_google_sessions_v1 SET email='shakoure@transcendencemedia.com'",
  );
  Object.assign(f.env, {
    GOOGLE_AUTH_ORIGIN: origin,
    STREAMLION_REQUIRE_LICENSE: "true",
    STREAMLION_PAYMENTS_MODE: "live",
    STREAMLION_CHECKOUT_MODE: "paused",
  });
  const grant = {
    version: 1,
    scope: "google-workspace",
    mode: "live",
    origin,
    subject: "account-a",
    issuedAt: now,
    expiresAt: now + 3600000,
    reason: "Owner workbook QA",
  };
  const read = () =>
    handleGoogle({
      env: f.env,
      params: { path: ["picker-token"] },
      request: new Request(origin + "/api/google/picker-token", {
        method: "POST",
        headers: {
          Cookie: "__Host-streamlion-session=" + cookie,
          Origin: origin,
          "Content-Type": "application/json",
          "X-StreamLion-Account": "account-a",
        },
        body: "{}",
      }),
    });
  assert.equal((await read()).status, 402);
  f.env.STREAMLION_OWNER_CORE_QA_LICENSE = JSON.stringify(grant);
  const allowed = await read();
  assert.equal(allowed.status, 200);
  assert.deepEqual(await allowed.json(), { accessToken: "synthetic-access" });
  f.env.STREAMLION_OWNER_CORE_QA_LICENSE = JSON.stringify({
    ...grant,
    issuedAt: now - 2000,
    expiresAt: now - 1,
  });
  assert.equal((await read()).status, 402);
  f.env.STREAMLION_OWNER_CORE_QA_LICENSE = JSON.stringify(grant);
  f.db.exec("UPDATE streamlion_admin_owners_v1 SET enabled=0");
  assert.equal((await read()).status, 402);
  assert.equal(
    f.db.prepare("SELECT COUNT(*) n FROM streamlion_purchases_v1").get().n,
    0,
  );
});

function enableOwnerCalendar(f) {
  f.db.exec(`
    CREATE TABLE streamlion_admin_policy_v1(mode TEXT,enabled INTEGER);
    CREATE TABLE streamlion_admin_owners_v1(mode TEXT,google_subject TEXT,email TEXT,enabled INTEGER);
    INSERT INTO streamlion_admin_policy_v1 VALUES('live',1);
    INSERT INTO streamlion_admin_owners_v1
      VALUES('live','account-a','shakoure@transcendencemedia.com',1);
    UPDATE streamlion_google_sessions_v1 SET email='shakoure@transcendencemedia.com';
  `);
  f.env.ENABLE_GOOGLE_CALENDAR = "owner-only";
}

test("Calendar consent is optional and pinned to the signed-in session and exact Google account", async (t) => {
  const f = fixture();
  const id = await f.session();
  const other = await f.session({ id: "b".repeat(43), subject: "account-b" });
  enableOwnerCalendar(f);
  const scope = "https://www.googleapis.com/auth/calendar.events.owned";
  const unrelated = { cookie: other, account: "account-b" };
  assert.equal((await (await f.request("session", unrelated)).json()).calendarAvailable, undefined);
  assert.match((await f.request("start?feature=calendar", unrelated)).headers.get("Location"), /calendar=failed/);
  assert.equal((await f.request("calendar/event", { ...unrelated, method: "POST" })).status, 403);
  assert.equal((await f.request("calendar/disable", { ...unrelated, method: "POST" })).status, 403);
  f.env.ENABLE_GOOGLE_CALENDAR = "true";
  assert.match((await f.request("start?feature=calendar", { cookie: id })).headers.get("Location"), /calendar=failed/);
  f.env.ENABLE_GOOGLE_CALENDAR = "owner-only";
  const start = await f.request("start?feature=calendar", { cookie: id });
  const oauth = new URL(start.headers.get("Location"));
  assert.equal(oauth.searchParams.get("scope"), "openid email " + scope);
  assert.equal(oauth.searchParams.get("login_hint"), "account-a");
  const flow = start.headers.getSetCookie()[0].split(";")[0];
  const callback = (session = id) =>
    handleGoogle({
      env: f.env,
      params: { path: ["callback"] },
      request: new Request(
        "https://app.example/api/google/callback?code=fixture&state=" +
          oauth.searchParams.get("state"),
        {
          headers: { Cookie: flow + "; __Host-streamlion-session=" + session },
        },
      ),
    });
  let subject = "wrong-account";
  let consent = "openid email";
  const fetchMock = t.mock.method(globalThis, "fetch", async (url) =>
    Response.json(
      String(url).includes("/token")
        ? {
            access_token: "calendar-token",
            refresh_token: "calendar-refresh",
            expires_in: 3600,
            scope: consent,
          }
        : { sub: subject, email: "shakoure@transcendencemedia.com", email_verified: true },
    ),
  );
  assert.match(
    (await callback(other)).headers.get("Location"),
    /calendar=failed/,
  );
  assert.equal(fetchMock.mock.callCount(), 0);
  f.db.exec("UPDATE streamlion_admin_owners_v1 SET enabled=0");
  assert.match((await callback()).headers.get("Location"), /calendar=failed/);
  assert.equal(fetchMock.mock.callCount(), 0);
  f.db.exec("UPDATE streamlion_admin_owners_v1 SET enabled=1");
  assert.match(
    (await callback()).headers.get("Location"),
    /calendar=cancelled/,
  );
  consent += " " + scope;
  assert.match((await callback()).headers.get("Location"), /calendar=failed/);
  assert.equal(
    (await (await f.request("session", { cookie: id })).json())
      .calendarConnected,
    false,
  );
  subject = "account-a";
  assert.match(
    (await callback()).headers.get("Location"),
    /calendar=connected/,
  );
  const row = f.db
    .prepare(
      "SELECT * FROM streamlion_google_sessions_v1 WHERE session_hash = ?",
    )
    .get(await hash(id));
  const credentials = await unseal(f.env, row.credentials, row.session_hash);
  assert.equal(credentials.accessToken, "synthetic-access");
  assert.equal(credentials.calendar.accessToken, "calendar-token");
  const info = await (await f.request("session", { cookie: id })).json();
  assert.equal(info.calendarConnected, true);
  assert.equal(info.bookId, "book-a");
  assert(!JSON.stringify(info).includes("calendar-token"));
});

test("Calendar creates one private event, verifies duplicate retries and stops after opt-out", async (t) => {
  const f = fixture();
  const id = await f.session();
  enableOwnerCalendar(f);
  const row = f.db.prepare("SELECT * FROM streamlion_google_sessions_v1").get();
  const credentials = await unseal(f.env, row.credentials, row.session_hash);
  credentials.calendar = {
    accessToken: "calendar-token",
    refreshToken: "calendar-refresh",
    expiresAt: Date.now() - 1000,
  };
  f.db
    .prepare("UPDATE streamlion_google_sessions_v1 SET credentials = ?")
    .run(await seal(f.env, credentials, row.session_hash));
  let saved;
  const fetchMock = t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === "https://oauth2.googleapis.com/token") {
      assert.equal(options.body.get("refresh_token"), "calendar-refresh");
      return Response.json({
        access_token: "renewed-calendar-token",
        expires_in: 3600,
      });
    }
    assert.equal(
      options.headers.Authorization,
      "Bearer renewed-calendar-token",
    );
    const path =
      "https://www.googleapis.com/calendar/v3/calendars/primary/events";
    if (options.method === "GET") {
      if (!saved) return new Response(null, { status: 404 });
      assert.equal(url, path + "/" + saved.id);
      return Response.json(saved);
    }
    assert.equal(url, (saved ? path + "/" + saved.id : path) + "?sendUpdates=none");
    if (saved) assert.equal(options.headers["If-Match"], saved.etag);
    const event = JSON.parse(options.body);
    assert.equal(event.start.dateTime, saved
      ? "2026-07-17T16:15:00.000Z"
      : "2026-07-17T13:15:00.000Z");
    assert.equal(event.start.timeZone, "America/New_York");
    assert.equal(event.visibility, "private");
    assert.equal(event.attendees, undefined);
    saved = {
      ...saved,
      ...event,
      etag: "fixture-etag",
      htmlLink: "https://www.google.com/calendar/event?eid=fixture",
    };
    return Response.json(saved);
  });
  const visit = {
    projectId: "fixture-project",
    title: "Fixture",
    timeZone: "America/New_York",
    startLocal: "2026-07-17T09:15",
    appointmentStatus: "confirmed",
    address: "42 Main Street",
    city: "Fixtureville",
    region: "NY",
    postal: "10001",
  };
  const send = (fields = {}) =>
    f.request("calendar/event", {
      method: "POST",
      cookie: id,
      body: JSON.stringify({ ...visit, ...fields }),
    });
  assert.equal((await send({ appointmentStatus: "proposed" })).status, 400);
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.equal((await (await send()).json()).result, "review");
  const check = { street: "42 Main Street", postal: "10001" };
  assert.equal((await send({ check: { ...check, street: "420 Main Street" } })).status, 400);
  assert.equal((await (await send({ check })).json()).result, "synced");
  assert.equal((await (await send({ action: "inspect" })).json()).result, "synced");
  assert.equal(
    (await (await send({ startLocal: "2026-07-17T12:15" })).json()).result,
    "synced",
  );
  assert.equal(
    (
      await f.request("calendar/disable", {
        method: "POST",
        cookie: id,
        account: "wrong",
      })
    ).status,
    401,
  );
  assert.equal(
    (await f.request("calendar/disable", { method: "POST", cookie: id }))
      .status,
    200,
  );
  const countAfterDisable = fetchMock.mock.callCount();
  assert.equal((await send()).status, 403);
  assert.equal(fetchMock.mock.callCount(), countAfterDisable);
  assert.equal(
    (await (await f.request("session", { cookie: id })).json())
      .calendarConnected,
    false,
  );
});
