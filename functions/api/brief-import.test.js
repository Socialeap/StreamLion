import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { hash, seal } from "../../server/google-auth.js";
import { handleBriefImport, extractBrief } from "../../server/brief-import.js";
import { filterBrief } from "../../src/brief-privacy.js";
import { intakeFor } from "../../src/project-schema.js";
import { BRIEF_LIMITS, BRIEF_MODEL } from "../../src/brief-import-contract.js";
import { purgeBriefState } from "../../ops/session-cleanup.js";
import {
  briefGoodwillPreflight,
  projectBeforeBriefGoodwill,
} from "../../scripts/preflight-brief-goodwill.mjs";

const id = "11111111-1111-4111-8111-111111111111";
const otherId = "22222222-2222-4222-8222-222222222222";
const project = intakeFor({
  title: "Mock capture",
  address: "10 Example Street",
  scope: "Lobby and stairs",
  sourceNotes: "brief.pdf, page 1: Capture lobby and stairs",
  unresolved: "Visit date not provided",
});
const output = (value = project, overrides = {}) =>
  new Response(
    JSON.stringify({
      status: "completed",
      output: [
        {
          type: "message",
          content: [{ type: "output_text", text: JSON.stringify(value) }],
        },
      ],
      ...overrides,
    }),
  );
async function fixture(
  t,
  {
    migration = true,
    receipts = migration,
    origin = "https://app.example",
  } = {},
) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  for (const name of readdirSync(new URL("../../migrations/", import.meta.url))
    .filter(
      (name) =>
        name.endsWith(".sql") &&
        (migration || !/^(0016|0031)_/.test(name)) &&
        (receipts || !/^0032_/.test(name)),
    )
    .sort())
    sql.exec(
      readFileSync(
        new URL("../../migrations/" + name, import.meta.url),
        "utf8",
      ),
    );
  const wrap = (query, args = []) => ({
    bind: (...next) => wrap(query, next),
    first: async () => sql.prepare(query).get(...args) || null,
    all: async () => ({ results: sql.prepare(query).all(...args) }),
    run: async () => {
      // Match D1: trigger updates count as changes, unlike SQLite changes().
      const before = sql.prepare("SELECT total_changes() AS n").get().n;
      sql.prepare(query).run(...args);
      return {
        meta: {
          changes: sql.prepare("SELECT total_changes() AS n").get().n - before,
        },
      };
    },
  });
  const db = {
    prepare: wrap,
    batch: async (statements) => {
      sql.exec("BEGIN");
      try {
        const results = [];
        for (const s of statements) results.push(await s.run());
        sql.exec("COMMIT");
        return results;
      } catch (error) {
        sql.exec("ROLLBACK");
        throw error;
      }
    },
  };
  let clock = Date.now(),
    calls = 0;
  const env = {
    GOOGLE_SESSIONS: db,
    GOOGLE_AUTH_ORIGIN: origin,
    GOOGLE_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 4).toString("base64url"),
    OPENAI_API_KEY: "mock-only",
    ENABLE_BRIEF_IMPORT: "true",
    STREAMLION_BRIEF_IMPORT_COST_APPROVED: "true",
    STREAMLION_PAYMENTS_MODE: "live",
    STREAMLION_LIVE_PAYMENTS_APPROVED: "true",
    STREAMLION_AI_CREDITS_MODE: "test",
    ENABLE_AI_PILOT: "true",
  };
  for (const subject of ["a", "b"]) {
    sql
      .prepare(
        "INSERT INTO streamlion_google_sessions_v1(session_hash,google_subject,email,credentials,expires_at,workbook_id) VALUES(?,?,?,?,?,?)",
      )
      .run(
        await hash(subject.repeat(43)),
        subject,
        subject + "@example.test",
        "encrypted",
        clock + 7 * 86400000,
        "book-" + subject,
      );
    sql
      .prepare(
        "INSERT INTO streamlion_purchases_v1(order_id,mode,google_subject,checkout_email,price_id,product_id,amount,currency,status,created_at,expires_at,updated_at) VALUES(?,'live',?,?,'price','product',3995,'usd','paid',?,?,?)",
      )
      .run(
        subject,
        subject,
        subject + "@example.test",
        clock,
        clock + 1000,
        clock,
      );
    sql
      .prepare(
        "INSERT INTO streamlion_credit_wallets_v1 VALUES('live',?,1000000)",
      )
      .run(subject);
    sql
      .prepare(
        "INSERT INTO streamlion_promotional_wallets_v1 VALUES('live',?,50000)",
      )
      .run(subject);
  }
  const provider = async (url, options) => {
    calls++;
    assert.equal(url, "https://api.openai.com/v1/responses");
    const data = JSON.parse(options.body);
    assert.equal(data.model, BRIEF_MODEL);
    assert.equal(data.store, false);
    assert.equal(data.service_tier, "default");
    assert.equal(data.text.format.strict, true);
    assert([BRIEF_LIMITS.outputTokens, 1200].includes(data.max_output_tokens));
    assert.equal(data.tools, undefined);
    assert(options.signal instanceof AbortSignal);
    return data.text.format.name === "streamlion_brief_review"
      ? output({ issues: [] })
      : output();
  };
  const call = (route = "config", body, options = {}) =>
    handleBriefImport(
      {
        env,
        request: new Request(origin + "/api/brief-import/" + route, {
          method: body ? "POST" : "GET",
          headers: {
            Origin: env.GOOGLE_AUTH_ORIGIN,
            Cookie: `__Host-streamlion-session=${(options.subject || "a").repeat(43)}`,
            "Content-Type": "application/json",
            ...options.headers,
          },
          ...(body
            ? { body: typeof body === "string" ? body : JSON.stringify(body) }
            : {}),
        }),
      },
      { fetcher: options.fetcher || provider, now: () => clock },
    );
  const activate = () =>
    sql.exec(
      "UPDATE streamlion_brief_policy_v1 SET active=1,price_micros=150000,reserve_micros=100000,daily_budget_micros=1000000,total_budget_micros=2000000,daily_requests=10 WHERE mode='live'",
    );
  const input = async (requestId = id) => {
    const quote = await (await call()).json();
    return {
      requestId,
      scope: quote.scope,
      quoteKey: quote.quoteKey,
      priceMicros: quote.priceMicros,
      ...filterBrief("Capture the lobby and stairs."),
    };
  };
  const balance = () =>
    sql
      .prepare(
        "SELECT balance_micros FROM streamlion_credit_wallets_v1 WHERE mode='live' AND google_subject='a'",
      )
      .get().balance_micros +
    sql
      .prepare(
        "SELECT balance_micros FROM streamlion_promotional_wallets_v1 WHERE mode='live' AND google_subject='a'",
      )
      .get().balance_micros;
  return {
    sql,
    db,
    env,
    call,
    activate,
    input,
    balance,
    calls: () => calls,
    advance: (ms) => (clock += ms),
    now: () => clock,
  };
}

test("the live owner can prepare a brief with goodwill and a failed job returns it once", async (t) => {
  const f = await fixture(t, {
    origin: "https://streamlion.transcendencemedia.com",
  });
  const email = "shakoure@transcendencemedia.com";
  f.activate();
  f.sql.exec(`
    UPDATE streamlion_purchases_v1 SET status='refunded' WHERE google_subject='a';
    UPDATE streamlion_credit_wallets_v1 SET balance_micros=0 WHERE google_subject='a';
    UPDATE streamlion_promotional_wallets_v1 SET balance_micros=0 WHERE google_subject='a';
    UPDATE streamlion_admin_policy_v1 SET enabled=1,grants_enabled=1 WHERE mode='live';
  `);
  f.sql
    .prepare("INSERT INTO streamlion_admin_owners_v1 VALUES('live','a',?,1)")
    .run(email);
  f.sql
    .prepare(
      "INSERT INTO streamlion_accounts_v1(google_subject,email,first_known_at,first_known_source) VALUES('a',?,1,'fixture')",
    )
    .run(email);
  f.sql.exec(
    "INSERT INTO streamlion_owner_licenses_v1 VALUES('live','a',1,1,10000000)",
  );
  const now = f.now();
  f.sql
    .prepare(
      "INSERT INTO streamlion_admin_windows_v1 VALUES('window','a','live',?,?,?)",
    )
    .run(now, now, now);
  f.sql
    .prepare(
      "INSERT INTO streamlion_admin_authorizations_v1 VALUES('grant','live','a','window','hash',?,0,'grant')",
    )
    .run(now + 60000);
  f.sql
    .prepare(
      "INSERT INTO streamlion_admin_grants_v1 VALUES('grant','live','a','a',10000000,?,?,'Owner allowance','grant','hash',1)",
    )
    .run(new Date(now).toISOString().slice(0, 7), now);
  f.sql.exec(
    "UPDATE streamlion_admin_policy_v1 SET grants_enabled=0 WHERE mode='live'",
  );
  const goodwill = () =>
    f.sql
      .prepare(
        "SELECT balance_micros FROM streamlion_goodwill_available_v1 WHERE mode='live' AND google_subject='a'",
      )
      .get().balance_micros;
  const quote = await (await f.call()).json();
  assert.equal(quote.canPrepare, true);
  assert.equal(quote.balanceMicros, 10000000);
  const input = await f.input();
  const prepared = await f.call("prepare", input);
  assert.equal(prepared.status, 200);
  assert.equal((await prepared.json()).state, "complete");
  assert.equal(
    (await (await f.call("prepare", input)).json()).state,
    "complete",
  );
  assert.equal(f.calls(), 2);
  assert.equal(goodwill(), 9850000);
  const failed = await f.input(otherId);
  const fetcher = async () => {
    assert.equal(goodwill(), 9700000);
    return new Response(null, { status: 500 });
  };
  assert.equal(
    (await (await f.call("prepare", failed, { fetcher })).json()).state,
    "failed",
  );
  assert.equal(
    (await (await f.call("prepare", failed)).json()).state,
    "failed",
  );
  assert.equal(goodwill(), 9850000);
  assert.equal(f.balance(), 0);
  assert.deepEqual(
    f.sql
      .prepare(
        "SELECT state, amount_micros FROM streamlion_goodwill_allocations_v1 WHERE kind='brief' ORDER BY request_id",
      )
      .all()
      .map((row) => [row.state, row.amount_micros]),
    [
      ["complete", 150000],
      ["failed", 150000],
    ],
  );
});

test("brief goodwill preflight distinguishes legacy, installed, and partial trigger sets", async (t) => {
  const f = await fixture(t);
  const schema = () => ({
    schema: f.sql
      .prepare("SELECT name,type,sql FROM sqlite_master WHERE sql IS NOT NULL")
      .all(),
  });
  assert.equal(briefGoodwillPreflight(schema()).migration, "already_applied");
  f.sql.exec("DROP TRIGGER streamlion_brief_finish_v2");
  assert.throws(() => briefGoodwillPreflight(schema()), /Partial or altered/);

  const legacy = await fixture(t, { migration: false });
  legacy.sql.exec(
    readFileSync(
      new URL("../../migrations/0016_brief_import.sql", import.meta.url),
      "utf8",
    ),
  );
  assert.equal(
    briefGoodwillPreflight({
      schema: legacy.sql
        .prepare(
          "SELECT name,type,sql FROM sqlite_master WHERE sql IS NOT NULL",
        )
        .all(),
    }).migration,
    "pending",
  );
});

test("migration is additive and inactive; missing migration or any disabled approval makes no provider call", async (t) => {
  const f = await fixture(t, { migration: false });
  const prior = f.sql
    .prepare("SELECT * FROM streamlion_credit_wallets_v1")
    .all();
  assert.equal((await (await f.call()).json()).enabled, false);
  f.sql.exec(
    readFileSync(
      new URL("../../migrations/0016_brief_import.sql", import.meta.url),
      "utf8",
    ),
  );
  assert.deepEqual(
    f.sql.prepare("SELECT * FROM streamlion_credit_wallets_v1").all(),
    prior,
  );
  assert(
    f.sql
      .prepare("SELECT * FROM streamlion_brief_policy_v1")
      .all()
      .every(
        (p) => p.active === 0 && p.price_micros === 0 && p.reserve_micros === 0,
      ),
  );
  f.activate();
  for (const [key, value] of [
    ["ENABLE_BRIEF_IMPORT", undefined],
    ["STREAMLION_BRIEF_IMPORT_COST_APPROVED", "false"],
    ["STREAMLION_PAYMENTS_MODE", "test"],
    ["STREAMLION_LIVE_PAYMENTS_APPROVED", "false"],
    ["OPENAI_API_KEY", ""],
    ["GOOGLE_TOKEN_ENCRYPTION_KEY", "not-a-valid-32-byte-key"],
  ]) {
    const previous = f.env[key];
    f.env[key] = value;
    assert.equal((await (await f.call()).json()).enabled, false);
    assert.equal((await f.call("prepare", { requestId: id })).status, 503);
    f.env[key] = previous;
  }
  assert.equal(f.calls(), 0);
  assert.equal(f.balance(), 1050000);
});

function ownerQA(f) {
  Object.assign(f.env, {
    ENABLE_BRIEF_IMPORT: "false",
    STREAMLION_BRIEF_IMPORT_COST_APPROVED: "false",
    STREAMLION_PAYMENTS_MODE: "test",
    STREAMLION_LIVE_PAYMENTS_APPROVED: "false",
    STREAMLION_CHECKOUT_MODE: "owner_qa",
    STREAMLION_BRIEF_IMPORT_QA_ENABLED: "true",
    STREAMLION_BRIEF_IMPORT_QA_COST_APPROVED: "true",
    STREAMLION_BRIEF_IMPORT_QA_SUBJECT: "a",
    STREAMLION_BRIEF_IMPORT_QA_START: new Date(f.now()).toISOString(),
    STREAMLION_BRIEF_IMPORT_QA_UNTIL: new Date(
      f.now() + 86400000,
    ).toISOString(),
  });
  f.sql
    .exec(`INSERT INTO streamlion_credit_wallets_v1 VALUES('test','a',19000000);
    INSERT INTO streamlion_promotional_wallets_v1 VALUES('test','a',0);
    UPDATE streamlion_purchases_v1 SET mode='test' WHERE google_subject='a';
    UPDATE streamlion_brief_policy_v1 SET active=1,price_micros=100000,reserve_micros=100000,
      daily_budget_micros=300000,total_budget_micros=300000,daily_requests=3 WHERE mode='test'`);
}
const qaId = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

test("stale clients and malformed privacy envelopes are rejected before reserving credits", async (t) => {
  const f = await fixture(t);
  f.activate();
  const input = await f.input();
  for (const privacy of [
    undefined,
    {
      version: 1,
      entries: [{ token: "SLP_1_", value: "jane@example.test", kind: "email" }],
    },
  ]) {
    assert.equal((await f.call("prepare", { ...input, privacy })).status, 400);
  }
  assert.equal(f.balance(), 1050000);
  assert.equal(f.calls(), 0);
  assert.equal(
    f.sql.prepare("SELECT COUNT(*) n FROM streamlion_brief_jobs_v1").get().n,
    0,
  );
});

test("owner QA expiry between generation and review prevents further provider calls and refunds once", async (t) => {
  const f = await fixture(t);
  ownerQA(f);
  const input = await f.input();
  let calls = 0;
  const result = await (
    await f.call("prepare", input, {
      fetcher: async () => {
        calls++;
        f.advance(86400001);
        return output();
      },
    })
  ).json();
  assert.equal(calls, 1);
  assert.equal(result.state, "failed");
  assert.equal(result.errorCode, "qa_permission_changed");
  assert.equal(
    f.sql
      .prepare(
        "SELECT balance_micros n FROM streamlion_credit_wallets_v1 WHERE mode='test' AND google_subject='a'",
      )
      .get().n,
    19000000,
  );
});

test("four-pass correction charges one job and restores encrypted results for a separate session", async (t) => {
  const f = await fixture(t);
  f.activate();
  const input = {
    ...(await f.input()),
    ...filterBrief(
      "Client: Jane Smith\nEmail jane@example.test\nPhotos of stage\nMeasure entrance width.\nDoor code: 9842",
    ),
  };
  const name = input.privacy.entries.find(
    (e) => e.value === "Jane Smith",
  ).token;
  const email = input.privacy.entries.find(
    (e) => e.value === "jane@example.test",
  ).token;
  let calls = 0;
  const fetcher = async (url, init) => {
    assert.doesNotMatch(init.body, /Jane Smith|jane@example|9842/);
    const n = ++calls;
    if (n === 2)
      return output({
        issues: [
          {
            kind: "brief_error",
            field: "deliverables",
            message: "Entrance measurement omitted",
            evidencePassage: 1,
          },
        ],
      });
    if (n === 4) return output({ issues: [] });
    return output({
      ...intakeFor({
        title: "Stage",
        requesterName: name,
        deliverables:
          n === 3
            ? "Photos of stage; measure entrance width"
            : "Photos of stage",
      }),
      fields: {
        ...intakeFor({
          title: "Stage",
          requesterName: name,
          deliverables:
            n === 3
              ? "Photos of stage; measure entrance width"
              : "Photos of stage",
        }).fields,
        requesterEmail: email,
      },
    });
  };
  const first = await (await f.call("prepare", input, { fetcher })).json();
  assert.equal(first.state, "complete");
  assert.equal(first.workflowVersion, 2);
  assert.equal(calls, 4);
  assert.equal(f.balance(), 900000);
  assert.equal(
    (await (await f.call("prepare", input, { fetcher })).json()).state,
    "complete",
  );
  assert.equal(calls, 4);
  const newCookie = "c".repeat(43);
  f.sql
    .prepare(
      "INSERT INTO streamlion_google_sessions_v1(session_hash,google_subject,email,credentials,expires_at,workbook_id) VALUES(?,'a','a@example.test','encrypted',?,'book-a')",
    )
    .run(await hash(newCookie), f.now() + 86400000);
  const recovered = await (
    await f.call("result?id=" + id, null, {
      headers: { Cookie: `__Host-streamlion-session=${newCookie}` },
    })
  ).json();
  assert.equal(recovered.project.fields.requesterName, "Jane Smith");
  assert.equal(recovered.project.fields.requesterEmail, "jane@example.test");
  assert.match(recovered.project.fields.deliverables, /entrance width/);
  assert.doesNotMatch(JSON.stringify(recovered.project), /9842|SLP_/);
  const jobs = f.sql.prepare("SELECT * FROM streamlion_brief_jobs_v1").all();
  assert.equal(jobs.length, 1);
  const { result, scope, input_hash, quote_key, ...metadata } = jobs[0];
  assert.match(result, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  // Encoded ciphertext and opaque identifiers may contain the dummy code by chance.
  const plaintext = Object.values(metadata).filter(
    (value) => typeof value === "string",
  );
  assert.doesNotMatch(
    plaintext.join("\n"),
    /Jane Smith|jane@example|9842|SLP_/,
  );
  assert.equal(f.balance(), 900000);
});

test("failures in review, correction and recheck refund once and never replay paid work", async (t) => {
  for (const failureAt of [2, 3, 4])
    await t.test(`pass ${failureAt}`, async (t) => {
      const f = await fixture(t);
      f.activate();
      const input = await f.input();
      let calls = 0;
      const fetcher = async () => {
        const n = ++calls;
        if (n === failureAt)
          return new Response("private upstream detail", { status: 503 });
        return n % 2
          ? output()
          : output({
              issues: [
                {
                  kind: "brief_error",
                  field: "scope",
                  message: "Missing stairs",
                  evidencePassage: 1,
                },
              ],
            });
      };
      assert.equal(
        (await (await f.call("prepare", input, { fetcher })).json()).state,
        "failed",
      );
      assert.equal(f.balance(), 1050000);
      await f.call("prepare", input, { fetcher });
      await f.call("result?id=" + id);
      assert.equal(calls, failureAt);
      assert.equal(f.balance(), 1050000);
      assert.equal(
        f.sql
          .prepare("SELECT SUM(reserve_micros) n FROM streamlion_brief_jobs_v1")
          .get().n,
        100000,
      );
    });
});

test("historical unwrapped encrypted results remain recoverable after the workflow changes", async (t) => {
  const f = await fixture(t);
  f.activate();
  const input = await f.input();
  f.sql
    .prepare(
      "INSERT INTO streamlion_brief_jobs_v1(mode,google_subject,request_id,scope,input_hash,quote_key,price_micros,reserve_micros,promotional,purchased,created_at,expires_at) VALUES('live','a',?,?,?,'legacy-quote',150000,100000,50000,100000,?,?)",
    )
    .run(id, input.scope, "legacy-hash", f.now(), f.now() + 86400000);
  const legacy = await seal(
    f.env,
    project,
    JSON.stringify(["brief-result-v1", "live", "a", id]),
  );
  f.sql
    .prepare(
      "UPDATE streamlion_brief_jobs_v1 SET state='complete',result=? WHERE state='pending'",
    )
    .run(legacy);
  f.env.ENABLE_BRIEF_IMPORT = "false";
  const recovered = await (await f.call("result?id=" + id)).json();
  assert.deepEqual(recovered.project, project);
  assert.equal(recovered.workflowVersion, 1);
});

async function replacementFixture(t) {
  const f = await fixture(t);
  ownerQA(f);
  const start = "2026-10-17T00:46:02.266Z";
  f.env.STREAMLION_BRIEF_IMPORT_QA_START = start;
  f.env.STREAMLION_BRIEF_IMPORT_QA_UNTIL = "2026-10-18T00:46:02.266Z";
  f.advance(Date.parse(start) + 60000 - f.now());
  for (let n = 1; n <= 3; n++) {
    const input = await f.input(qaId(n));
    assert.equal(
      (
        await (
          await f.call("prepare", input, {
            fetcher: async () => new Response("", { status: 503 }),
          })
        ).json()
      ).state,
      "failed",
    );
    f.advance(1);
  }
  const history = f.sql
    .prepare("SELECT * FROM streamlion_brief_jobs_v1 ORDER BY request_id")
    .all();
  const activateReplacement = () => {
    f.env.STREAMLION_BRIEF_IMPORT_QA_REPLACEMENT_APPROVED = "true";
    assert.equal(
      f.sql
        .prepare(
          readFileSync(
            new URL(
              "../../ops/approve-brief-qa-replacement.sql",
              import.meta.url,
            ),
            "utf8",
          ),
        )
        .run("a", f.now()).changes,
      1,
    );
  };
  return { ...f, history, activateReplacement };
}

test("replacement QA is disabled by default and grants exactly one attempt in the original window", async (t) => {
  const f = await replacementFixture(t);
  assert.equal((await (await f.call()).json()).reason, "qa_exhausted");
  f.activateReplacement();
  f.env.STREAMLION_BRIEF_IMPORT_QA_REPLACEMENT_APPROVED = "false";
  assert.equal((await (await f.call()).json()).enabled, false);
  f.env.STREAMLION_BRIEF_IMPORT_QA_REPLACEMENT_APPROVED = "true";
  const quote = await (await f.call()).json();
  assert.equal(quote.enabled, true);
  assert.equal(quote.priceMicros, 100000);
  assert.deepEqual(quote.ownerQA, {
    attemptsRemaining: 1,
    attemptLimit: 1,
    replacement: true,
    expiresAt: "2026-10-18T00:46:02.266Z",
  });
  const input = await f.input(qaId(4));
  assert.equal(
    (await (await f.call("prepare", input)).json()).state,
    "complete",
  );
  assert.equal(f.calls(), 2);
  assert.equal(
    (await (await f.call()).json()).reason,
    "qa_replacement_exhausted",
  );
  assert.equal(
    (await f.call("prepare", { ...input, requestId: qaId(5) })).status,
    429,
  );
  assert.equal(
    (await (await f.call("prepare", input)).json()).state,
    "complete",
  );
  assert.equal(
    (await (await f.call("result?id=" + qaId(4))).json()).state,
    "complete",
  );
  assert.equal(f.calls(), 2);
  assert.deepEqual(
    f.sql
      .prepare(
        "SELECT * FROM streamlion_brief_jobs_v1 WHERE request_id!=? ORDER BY request_id",
      )
      .all(qaId(4)),
    f.history,
  );
  assert.equal(
    f.sql
      .prepare(
        "SELECT balance_micros b FROM streamlion_credit_wallets_v1 WHERE mode='test' AND google_subject='a'",
      )
      .get().b,
    18900000,
  );
});

test("replacement failure refunds once but never rearms its single attempt", async (t) => {
  const f = await replacementFixture(t);
  f.activateReplacement();
  const input = await f.input(qaId(4));
  const failed = await f.call("prepare", input, {
    fetcher: async () => new Response("", { status: 503 }),
  });
  assert.equal((await failed.json()).state, "failed");
  assert.equal((await (await f.call("prepare", input)).json()).state, "failed");
  assert.equal(
    (await f.call("prepare", { ...input, requestId: qaId(5) })).status,
    429,
  );
  assert.equal(f.calls(), 0);
  assert.equal(
    f.sql.prepare("SELECT COUNT(*) n FROM streamlion_brief_jobs_v1").get().n,
    4,
  );
  assert.equal(
    f.sql
      .prepare("SELECT SUM(reserve_micros) n FROM streamlion_brief_jobs_v1")
      .get().n,
    400000,
  );
  assert.equal(
    f.sql
      .prepare(
        "SELECT balance_micros b FROM streamlion_credit_wallets_v1 WHERE mode='test' AND google_subject='a'",
      )
      .get().b,
    19000000,
  );
  f.env.STREAMLION_BRIEF_IMPORT_QA_REPLACEMENT_APPROVED = "false";
  assert.equal(
    (await (await f.call("result?id=" + qaId(4))).json()).state,
    "failed",
  );
});

test("replacement policy approval is owner-bound, expires and cannot be reapplied", async (t) => {
  const f = await replacementFixture(t);
  const approval = f.sql.prepare(
    readFileSync(
      new URL("../../ops/approve-brief-qa-replacement.sql", import.meta.url),
      "utf8",
    ),
  );
  for (const subject of [null, "", "b"])
    assert.equal(approval.run(subject, f.now()).changes, 0);
  for (const now of [
    1792197962265,
    1792284362266,
    "1792200000000",
    f.now() + 0.5,
  ])
    assert.equal(approval.run("a", now).changes, 0);
  assert.equal(approval.run("a", f.now()).changes, 1);
  assert.equal(approval.run("a", f.now()).changes, 0);
  assert.deepEqual(
    f.sql
      .prepare("SELECT * FROM streamlion_brief_jobs_v1 ORDER BY request_id")
      .all(),
    f.history,
  );
  assert.equal((await (await f.call()).json()).enabled, false);
  assert.equal(f.calls(), 0);
});

test("replacement rejects a different window, oversized policy, missing history and non-owner", async (t) => {
  for (const change of ["window", "approval", "policy", "history", "owner"])
    await t.test(change, async (t) => {
      const f = await replacementFixture(t);
      f.activateReplacement();
      if (change === "window") {
        f.env.STREAMLION_BRIEF_IMPORT_QA_START = new Date(
          Date.parse(f.env.STREAMLION_BRIEF_IMPORT_QA_START) + 1,
        ).toISOString();
        f.env.STREAMLION_BRIEF_IMPORT_QA_UNTIL = new Date(
          Date.parse(f.env.STREAMLION_BRIEF_IMPORT_QA_UNTIL) + 1,
        ).toISOString();
      }
      if (change === "approval")
        f.env.STREAMLION_BRIEF_IMPORT_QA_REPLACEMENT_APPROVED = "TRUE";
      if (change === "policy")
        f.sql.exec(
          "UPDATE streamlion_brief_policy_v1 SET total_budget_micros=500000 WHERE mode='test'",
        );
      if (change === "history")
        f.sql.exec(
          "DELETE FROM streamlion_brief_jobs_v1 WHERE request_id='" +
            qaId(3) +
            "'",
        );
      const response = await f.call(
        "config",
        undefined,
        change === "owner" ? { subject: "b" } : {},
      );
      assert.equal((await response.json()).enabled, false, change);
      assert.equal(f.calls(), 0);
    });
});

test("replacement reservation atomically rejects a changed baseline and concurrent fifth job", async (t) => {
  await t.test("baseline changes before INSERT", async (t) => {
    const f = await replacementFixture(t);
    f.activateReplacement();
    const input = await f.input(qaId(4));
    const prepare = f.db.prepare;
    f.db.prepare = (query) => {
      if (query.startsWith("INSERT INTO streamlion_brief_jobs"))
        f.sql.exec(
          "DELETE FROM streamlion_brief_jobs_v1 WHERE request_id='" +
            qaId(3) +
            "'",
        );
      return prepare(query);
    };
    assert.equal((await f.call("prepare", input)).status, 429);
    assert.equal(f.calls(), 0);
  });
  await t.test("two new request IDs compete for one slot", async (t) => {
    const f = await replacementFixture(t);
    f.activateReplacement();
    const input = await f.input(qaId(4));
    const responses = await Promise.all([
      f.call("prepare", input),
      f.call("prepare", { ...input, requestId: qaId(5) }),
    ]);
    assert.deepEqual(responses.map((r) => r.status).sort(), [200, 429]);
    assert.equal(f.calls(), 2);
    assert.equal(
      f.sql.prepare("SELECT COUNT(*) n FROM streamlion_brief_jobs_v1").get().n,
      4,
    );
  });
});

test("replacement revocation after reservation refunds without inference and original expiry stays final", async (t) => {
  const f = await replacementFixture(t);
  f.activateReplacement();
  const input = await f.input(qaId(4));
  const prepare = f.db.prepare;
  f.db.prepare = (query) => {
    if (query.startsWith("INSERT INTO streamlion_brief_jobs"))
      f.env.STREAMLION_BRIEF_IMPORT_QA_REPLACEMENT_APPROVED = "false";
    return prepare(query);
  };
  assert.equal((await (await f.call("prepare", input)).json()).state, "failed");
  assert.equal(f.calls(), 0);
  assert.equal(
    f.sql
      .prepare(
        "SELECT balance_micros b FROM streamlion_credit_wallets_v1 WHERE mode='test' AND google_subject='a'",
      )
      .get().b,
    19000000,
  );
  f.env.STREAMLION_BRIEF_IMPORT_QA_REPLACEMENT_APPROVED = "true";
  f.advance(Date.parse(f.env.STREAMLION_BRIEF_IMPORT_QA_UNTIL) - f.now());
  assert.equal((await (await f.call()).json()).reason, "qa_expired");
  assert.equal(
    (await (await f.call("result?id=" + qaId(4))).json()).state,
    "failed",
  );
});

test("owner QA uses only existing test credits and preserves live wallets and pilot settings", async (t) => {
  const f = await fixture(t);
  ownerQA(f);
  const modes = { ...f.env };
  const liveBalance = f.balance();
  const quote = await (await f.call()).json();
  assert.equal(quote.enabled, true);
  assert.equal(quote.priceMicros, 100000);
  assert.equal(quote.ownerQA.attemptsRemaining, 3);
  assert.equal(quote.ownerQA.expiresAt, f.env.STREAMLION_BRIEF_IMPORT_QA_UNTIL);
  const input = await f.input();
  assert.equal(
    (await (await f.call("prepare", input)).json()).state,
    "complete",
  );
  const row = f.sql.prepare("SELECT * FROM streamlion_brief_jobs_v1").get();
  assert.equal(row.mode, "test");
  assert.equal(row.promotional, 0);
  assert.equal(row.purchased, 100000);
  assert.equal(
    f.sql
      .prepare(
        "SELECT balance_micros b FROM streamlion_credit_wallets_v1 WHERE mode='test'",
      )
      .get().b,
    18900000,
  );
  assert.equal(f.balance(), liveBalance);
  assert.deepEqual(f.env, modes);
  assert.equal(
    (await (await f.call("prepare", input)).json()).state,
    "complete",
  );
  assert.equal(f.calls(), 2);
});

test("owner QA rejects anonymous, other subjects and spoofed owner identity without reservations", async (t) => {
  const f = await fixture(t);
  ownerQA(f);
  const input = await f.input();
  for (const options of [
    { subject: "b" },
    { headers: { Cookie: "" } },
    {
      subject: "b",
      headers: { "X-StreamLion-Account": "a", "X-Google-Subject": "a" },
    },
  ]) {
    assert.equal(
      (await (await f.call("config", null, options)).json()).enabled,
      false,
    );
    assert(
      [401, 403].includes(
        (
          await f.call(
            "prepare",
            { ...input, google_subject: "a", owner_qa: true },
            options,
          )
        ).status,
      ),
    );
  }
  assert.equal(f.calls(), 0);
  assert.equal(
    f.sql.prepare("SELECT COUNT(*) n FROM streamlion_brief_jobs_v1").get().n,
    0,
  );
});

test("missing or malformed owner QA configuration and mismatched test policy fail closed", async (t) => {
  const f = await fixture(t);
  ownerQA(f);
  const input = await f.input();
  for (const [key, value] of [
    ["STREAMLION_BRIEF_IMPORT_QA_ENABLED", "false"],
    ["STREAMLION_BRIEF_IMPORT_QA_COST_APPROVED", undefined],
    ["STREAMLION_BRIEF_IMPORT_QA_SUBJECT", "*"],
    ["STREAMLION_BRIEF_IMPORT_QA_SUBJECT", "a@example.test"],
    ["STREAMLION_BRIEF_IMPORT_QA_SUBJECT", '["a","b"]'],
    ["STREAMLION_BRIEF_IMPORT_QA_START", "invalid"],
    [
      "STREAMLION_BRIEF_IMPORT_QA_UNTIL",
      new Date(f.now() + 86400001).toISOString(),
    ],
    ["STREAMLION_PAYMENTS_MODE", "live"],
    ["OPENAI_API_KEY", ""],
  ]) {
    const old = f.env[key];
    f.env[key] = value;
    assert.equal((await (await f.call()).json()).enabled, false, key);
    assert.equal((await f.call("prepare", input)).status, 503, key);
    f.env[key] = old;
  }
  for (const field of [
    "price_micros",
    "reserve_micros",
    "daily_budget_micros",
    "total_budget_micros",
    "daily_requests",
  ]) {
    const old = f.sql
      .prepare(
        `SELECT ${field} v FROM streamlion_brief_policy_v1 WHERE mode='test'`,
      )
      .get().v;
    f.sql.exec(
      `UPDATE streamlion_brief_policy_v1 SET ${field}=${old * 2} WHERE mode='test'`,
    );
    assert.equal((await (await f.call()).json()).enabled, false, field);
    assert.equal((await f.call("prepare", input)).status, 503, field);
    f.sql.exec(
      `UPDATE streamlion_brief_policy_v1 SET ${field}=${old} WHERE mode='test'`,
    );
  }
  assert.equal(f.calls(), 0);
});

test("owner QA expiry blocks new work but retains authenticated recovery", async (t) => {
  const f = await fixture(t);
  ownerQA(f);
  const input = await f.input();
  f.advance(3600000);
  await f.call("prepare", input);
  f.advance(23 * 3600000);
  assert.equal((await (await f.call()).json()).reason, "qa_expired");
  assert.equal(
    (await f.call("prepare", { ...input, requestId: otherId })).status,
    403,
  );
  assert.equal(
    (await (await f.call("result?id=" + id)).json()).state,
    "complete",
  );
  assert.equal(f.calls(), 2);
});

test("three attempts including failures exhaust lifetime QA budget across midnight and expiry changes", async (t) => {
  const f = await fixture(t);
  f.advance(86400000 - (f.now() % 86400000) - 60000);
  ownerQA(f);
  const originalQuote = await f.input();
  let calls = 0;
  const fetcher = async () => {
    calls++;
    throw new DOMException("Timeout", "TimeoutError");
  };
  for (let n = 1; n <= 3; n++) {
    const input = await f.input(qaId(n));
    assert.equal(
      (await (await f.call("prepare", input, { fetcher })).json()).state,
      "failed",
    );
    f.advance(3600000);
  }
  assert.equal((await (await f.call()).json()).reason, "qa_exhausted");
  assert.equal(
    (await f.call("prepare", { ...originalQuote, requestId: otherId })).status,
    429,
  );
  f.env.STREAMLION_BRIEF_IMPORT_QA_START = new Date(f.now()).toISOString();
  f.env.STREAMLION_BRIEF_IMPORT_QA_UNTIL = new Date(
    f.now() + 86400000,
  ).toISOString();
  assert.equal((await (await f.call()).json()).reason, "qa_exhausted");
  assert.equal(calls, 3);
  assert.equal(
    f.sql
      .prepare(
        "SELECT balance_micros b FROM streamlion_credit_wallets_v1 WHERE mode='test'",
      )
      .get().b,
    19000000,
  );
  assert.equal(
    f.sql
      .prepare("SELECT SUM(reserve_micros) n FROM streamlion_brief_jobs_v1")
      .get().n,
    300000,
  );
});

test("owner QA cannot consume unexpected promotional funds or bypass a revoked test license", async (t) => {
  const f = await fixture(t);
  ownerQA(f);
  const input = await f.input();
  f.sql.exec(
    "UPDATE streamlion_promotional_wallets_v1 SET balance_micros=100000 WHERE mode='test'",
  );
  assert.equal((await (await f.call()).json()).canPrepare, false);
  assert.equal((await f.call("prepare", input)).status, 429);
  f.sql.exec(
    "UPDATE streamlion_promotional_wallets_v1 SET balance_micros=0 WHERE mode='test'; UPDATE streamlion_purchases_v1 SET status='refunded' WHERE mode='test'",
  );
  assert.equal((await f.call("prepare", input)).status, 402);
  assert.equal(f.calls(), 0);
});

test("brief failure reports a safe cause and reference without exposing upstream or project data", async (t) => {
  const f = await fixture(t);
  f.activate();
  const input = await f.input();
  const logs = [];
  t.mock.method(console, "warn", (line) => logs.push(JSON.parse(line)));
  let calls = 0;
  const response = await f.call("prepare", input, {
    fetcher: async () => {
      calls++;
      return output({
        ...project,
        fields: { ...project.fields, offeredFee: "$1,500", currency: "USD" },
      });
    },
  });
  const result = await response.json();
  assert.equal(result.state, "failed");
  assert.equal(result.errorCode, "invalid_project");
  assert.match(result.reference, /^[0-9a-f-]{36}$/);
  assert.match(result.error, /credits were returned/);
  assert.doesNotMatch(result.error, /recover/i);
  assert.deepEqual(logs, [
    {
      service: "streamlion",
      event: "brief_failure",
      code: "invalid_project",
      reference: result.reference,
    },
  ]);
  assert(!JSON.stringify(result).includes("$1,500"));
  assert(!JSON.stringify(logs).includes("Mock capture"));
  assert.equal(f.balance(), 1050000);
  assert.equal((await (await f.call("prepare", input)).json()).state, "failed");
  assert.equal(calls, 1);
  assert.equal(logs.length, 1);
});

test("provider failure categories expose no raw errors and never retry or refund twice", async (t) => {
  const privateText =
    "private source text sk-test-DO-NOT-LOG account@example.test";
  const cases = [
    [() => new Response(privateText, { status: 401 }), "provider_auth", 401],
    [() => new Response(privateText, { status: 403 }), "provider_auth", 403],
    [() => new Response(privateText, { status: 400 }), "provider_request", 400],
    [
      () => new Response(privateText, { status: 429 }),
      "provider_capacity",
      429,
    ],
    [
      () => new Response(privateText, { status: 503 }),
      "provider_unavailable",
      503,
    ],
    [() => new Response(privateText), "invalid_response"],
    [() => Response.json(null), "invalid_response"],
    [() => output(project, { output: [null] }), "invalid_project"],
    [() => output(project, { status: "incomplete" }), "incomplete_result"],
    [
      () =>
        output(project, {
          output: [{ content: [{ type: "refusal", refusal: privateText }] }],
        }),
      "refused",
    ],
    [
      () => {
        throw new DOMException(privateText, "TimeoutError");
      },
      "provider_timeout",
    ],
    [
      () => {
        throw new Error(privateText);
      },
      "provider_unavailable",
    ],
  ];
  for (const [index, [respond, code, status]] of cases.entries())
    await t.test(`${index}: ${code}`, async (t) => {
      const f = await fixture(t);
      f.activate();
      const input = await f.input();
      const logs = [];
      t.mock.method(console, "warn", (line) => logs.push(JSON.parse(line)));
      let calls = 0;
      const fetcher = async () => {
        calls++;
        return respond();
      };
      const result = await (await f.call("prepare", input, { fetcher })).json();
      assert.equal(result.state, "failed");
      assert.equal(result.errorCode, code);
      assert.equal(logs.length, 1);
      assert.deepEqual(logs[0], {
        service: "streamlion",
        event: "brief_failure",
        code,
        reference: result.reference,
        ...(status ? { status } : {}),
      });
      assert(!JSON.stringify([logs, result]).includes(privateText));
      assert.equal(f.balance(), 1050000);
      const retry = await (await f.call("prepare", input, { fetcher })).json();
      assert.deepEqual(retry, result);
      const recovered = await (await f.call("result?id=" + id)).json();
      assert.deepEqual(recovered, result);
      assert.equal(
        (await f.call("result?id=" + id, null, { subject: "b" })).status,
        404,
      );
      assert.equal(calls, 1);
      assert.equal(logs.length, 1);
      assert.equal(f.balance(), 1050000);
    });
});

test("post-provider storage failure is safely classified and refunds exactly once", async (t) => {
  const f = await fixture(t);
  f.activate();
  const input = await f.input();
  const logs = [];
  t.mock.method(console, "warn", (line) => logs.push(JSON.parse(line)));
  const prepare = f.db.prepare;
  f.db.prepare = (query) => {
    if (
      query.startsWith("UPDATE streamlion_brief_jobs_v1 SET state='complete'")
    )
      throw new Error("private database details and project text");
    return prepare(query);
  };
  const result = await (await f.call("prepare", input)).json();
  assert.equal(result.state, "failed");
  assert.equal(result.errorCode, "processing_failed");
  assert.equal(logs[0].code, "processing_failed");
  assert(!JSON.stringify([result, logs]).includes("private database"));
  assert.equal(f.balance(), 1050000);
  assert.equal(f.calls(), 2);
});

test("a failed job from before the receipt migration remains recoverable without an invented reason", async (t) => {
  const f = await fixture(t, { receipts: false });
  f.activate();
  t.mock.method(console, "warn", () => {});
  const input = await f.input();
  const failure = await (
    await f.call("prepare", input, {
      fetcher: async () => new Response(null, { status: 503 }),
    })
  ).json();
  assert.equal(failure.errorCode, "provider_unavailable");
  assert.equal(f.balance(), 1050000);
  f.sql.exec(
    readFileSync(
      new URL(
        "../../migrations/0032_brief_failure_receipts.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const recovered = await (await f.call("result?id=" + id)).json();
  assert.equal(recovered.state, "failed");
  assert.equal(recovered.errorCode, undefined);
  assert.equal(recovered.reference, undefined);
  assert.match(recovered.error, /Reserved credits were returned/);
  assert.equal(f.balance(), 1050000);
  assert.equal(f.calls(), 0);
});

test("model request is bounded and cannot inherit a premium processing tier", async (t) => {
  let calls = 0;
  await assert.rejects(
    extractBrief(
      { OPENAI_API_KEY: "mock-only" },
      { text: "x".repeat(70000), sourceName: "brief" },
      async () => {
        calls++;
        return output();
      },
    ),
    /request_size/,
  );
  assert.equal(calls, 0);
});

test("QA checks exact policy atomically and cannot grow its approved budget during reservation", async (t) => {
  const f = await fixture(t);
  ownerQA(f);
  const input = await f.input();
  const original = f.db.prepare;
  f.db.prepare = (query) => {
    if (query.startsWith("INSERT INTO streamlion_brief_jobs"))
      f.sql.exec(
        "UPDATE streamlion_brief_policy_v1 SET daily_budget_micros=600000,total_budget_micros=600000,daily_requests=6 WHERE mode='test'",
      );
    return original(query);
  };
  assert.equal((await f.call("prepare", input)).status, 429);
  assert.equal(f.calls(), 0);
  assert.equal(
    f.sql.prepare("SELECT COUNT(*) n FROM streamlion_brief_jobs_v1").get().n,
    0,
  );
});

test("QA expiry or revocation after reservation refunds without invoking the provider", async (t) => {
  for (const change of ["expire", "revoke", "workbook"])
    await t.test(change, async (t) => {
      const f = await fixture(t);
      ownerQA(f);
      const input = await f.input();
      const original = f.db.prepare;
      f.db.prepare = (query) => {
        if (query.startsWith("INSERT INTO streamlion_brief_jobs")) {
          if (change === "expire") f.advance(86400000);
          if (change === "revoke")
            f.env.STREAMLION_BRIEF_IMPORT_QA_ENABLED = "false";
          if (change === "workbook")
            f.sql.exec(
              "UPDATE streamlion_google_sessions_v1 SET workbook_id='changed' WHERE google_subject='a'",
            );
        }
        return original(query);
      };
      assert.equal(
        (await (await f.call("prepare", input)).json()).state,
        "failed",
      );
      assert.equal(f.calls(), 0);
      assert.equal(
        f.sql
          .prepare(
            "SELECT balance_micros b FROM streamlion_credit_wallets_v1 WHERE mode='test'",
          )
          .get().b,
        19000000,
      );
      assert.equal(
        f.sql
          .prepare("SELECT SUM(reserve_micros) n FROM streamlion_brief_jobs_v1")
          .get().n,
        100000,
      );
    });
});

test("concurrent final QA attempts cannot exceed three; pending and completed results recover at exhaustion", async (t) => {
  const f = await fixture(t);
  ownerQA(f);
  for (let n = 1; n <= 2; n++) await f.call("prepare", await f.input(qaId(n)));
  const input = await f.input(qaId(3));
  let release,
    started,
    calls = 0;
  const ready = new Promise((r) => (started = r)),
    hold = new Promise((r) => (release = r));
  const fetcher = async (url, init) => {
    calls++;
    started();
    await hold;
    return JSON.parse(init.body).text.format.name === "streamlion_brief_review"
      ? output({ issues: [] })
      : output();
  };
  const first = f.call("prepare", input, { fetcher });
  await ready;
  assert.equal((await f.call("prepare", input, { fetcher })).status, 202);
  assert.equal(
    (await f.call("prepare", { ...input, requestId: qaId(4) }, { fetcher }))
      .status,
    429,
  );
  assert.equal((await f.call("result?id=" + qaId(3))).status, 202);
  release();
  assert.equal((await first).status, 200);
  assert.equal(
    (await (await f.call("prepare", input, { fetcher })).json()).state,
    "complete",
  );
  assert.equal(calls, 2);
  assert.equal(
    f.sql.prepare("SELECT COUNT(*) n FROM streamlion_brief_jobs_v1").get().n,
    3,
  );
  f.env.STREAMLION_BRIEF_IMPORT_QA_ENABLED = "false";
  assert.equal(
    (await (await f.call("result?id=" + qaId(3))).json()).state,
    "complete",
  );
  assert.equal(
    (await f.call("result?id=" + qaId(3), null, { subject: "b" })).status,
    404,
  );
});

test("auth, same-origin, license, quote and scope failures preserve credits and never infer", async (t) => {
  const f = await fixture(t);
  f.activate();
  const value = await f.input();
  for (const headers of [
    { Origin: "https://evil.example" },
    { "Sec-Fetch-Site": "cross-site" },
    { Cookie: "" },
  ])
    assert(
      [401, 403].includes((await f.call("prepare", value, { headers })).status),
    );
  for (const changed of [
    { priceMicros: 50000 },
    { scope: "wrong" },
    { quoteKey: "old" },
    { text: "x".repeat(10001) },
    { requestId: "invalid" },
    { sourceName: "bad\nname" },
  ])
    assert(
      [400, 409].includes(
        (await f.call("prepare", { ...value, ...changed })).status,
      ),
    );
  assert.equal(
    (await f.call("prepare", "x".repeat(BRIEF_LIMITS.requestBytes + 1))).status,
    413,
  );
  f.sql.exec(
    "UPDATE streamlion_purchases_v1 SET status='refunded' WHERE google_subject='a'",
  );
  assert.equal((await f.call("prepare", value)).status, 402);
  assert.equal(f.calls(), 0);
  assert.equal(f.balance(), 1000000); // Existing purchase revocation clears its promotional balance.
});

test("a 10,000-character multilingual brief reaches preparation and review intact", async (t) => {
  const f = await fixture(t);
  f.activate();
  const quote = await (await f.call()).json();
  assert.equal(quote.maxCharacters, 10000);
  const tail = "\n[Document 2]\nDeliver labeled floor plans.";
  const text = "界".repeat(10000 - tail.length) + tail;
  const input = { ...(await f.input()), ...filterBrief(text) };
  assert.ok(Buffer.byteLength(JSON.stringify(input)) > 30000);
  const providerCalls = [];
  const response = await f.call("prepare", input, {
    fetcher: async (_url, options) => {
      const data = JSON.parse(options.body);
      const evidence = JSON.parse(data.input[0].content);
      providerCalls.push(data.text.format.name);
      if (data.text.format.name === "streamlion_brief_review") {
        assert.equal(evidence.briefPassages.join(""), text);
        return output({ issues: [] });
      }
      assert.equal(evidence.brief, text);
      return output();
    },
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).state, "complete");
  assert.equal(providerCalls.length, 2);
});

test("a brief with a confirmed time and quoted fee but missing time zone and currency completes and is recoverable", async (t) => {
  const f = await fixture(t);
  f.activate();
  const input = {
    ...(await f.input()),
    ...filterBrief(
      "[Document 1]\nScan the store interior and exterior. Deliver within 24 hours.\n\n" +
        "[Pasted notes]\nConfirmed appointment December 27, 2026 at 8:00 AM. Quoted fee is $200 plus $75 travel ($275 total).",
    ),
  };
  // Mock valid individual field values in the incomplete combination that the
  // provider schema can return even though the saved-project schema forbids it.
  const incomplete = intakeFor({
    title: "Store scan",
    scope: "Scan the store interior and exterior.",
    deliveryDeadline: "Within 24 hours.",
    appointmentStatus: "confirmed",
    notes: "Quoted $200 plus $75 travel.",
  });
  incomplete.fields.startLocal = "2026-12-27T08:00";
  incomplete.fields.offeredFee = "275";
  let calls = 0;
  const mockProvider = async (_url, options) => {
    const data = JSON.parse(options.body);
    calls++;
    if (data.text.format.name !== "streamlion_brief_review")
      return output(incomplete);
    const { candidate } = JSON.parse(data.input[0].content);
    assert.equal(candidate.fields.startLocal, "");
    assert.equal(candidate.fields.offeredFee, "");
    assert.equal(candidate.fields.appointmentStatus, "");
    assert.match(candidate.fields.notes, /2026-12-27T08:00/);
    assert.match(candidate.fields.notes, /Offered fee: 275/);
    assert.match(candidate.fields.notes, /Appointment status: confirmed/);
    return output({
      issues:
        calls === 2
          ? [
              {
                kind: "source_gap",
                field: "timeZone",
                message: "The appointment time is stated without a time zone.",
                evidencePassage: 0,
              },
              {
                kind: "source_gap",
                field: "currency",
                message: "The quoted amount is stated without a currency code.",
                evidencePassage: 0,
              },
            ]
          : [],
    });
  };
  const result = await (
    await f.call("prepare", input, { fetcher: mockProvider })
  ).json();
  assert.equal(result.state, "complete", result.error);
  assert.equal(result.project.fields.timeZone, "");
  assert.equal(result.project.fields.currency, "");
  assert.match(result.project.fields.notes, /2026-12-27T08:00/);
  assert.match(result.project.fields.notes, /Offered fee: 275/);
  assert.match(result.project.fields.unresolved, /confirm the time zone/i);
  assert.match(result.project.fields.unresolved, /confirm the currency/i);
  assert.equal(result.project.fields.deliveryDeadline, "Within 24 hours.");
  assert.deepEqual(
    (await (await f.call("result?id=" + id)).json()).project,
    result.project,
  );
  assert.equal(f.balance(), 900000);
  assert.equal(calls, 4);
});

test("completed preparation charges once, stores only encrypted results, and recovers after response loss or pause", async (t) => {
  const f = await fixture(t);
  f.activate();
  const value = await f.input();
  const policies = f.sql.prepare("SELECT * FROM streamlion_ai_policy_v1").all();
  assert.equal((await f.call("prepare", value)).status, 200); // Simulate a lost response: discard its body.
  const replay = await (await f.call("prepare", value)).json();
  assert.equal(replay.state, "complete");
  assert.deepEqual(replay.project, project);
  assert.equal(f.calls(), 2);
  assert.equal(f.balance(), 900000);
  const row = f.sql.prepare("SELECT * FROM streamlion_brief_jobs_v1").get();
  assert(!JSON.stringify(row).includes("Example Street"));
  assert(!JSON.stringify(row).includes("brief.pdf"));
  assert.equal(
    (await f.call("prepare", { ...value, text: "Another brief" })).status,
    409,
  );
  assert.equal(
    (await f.call("result?id=" + id, null, { subject: "b" })).status,
    404,
  );
  f.env.ENABLE_BRIEF_IMPORT = "false";
  assert.equal(
    (await (await f.call("result?id=" + id)).json()).state,
    "complete",
  );
  assert.deepEqual(
    f.sql.prepare("SELECT * FROM streamlion_ai_policy_v1").all(),
    policies,
  );
  assert.equal(f.env.STREAMLION_AI_CREDITS_MODE, "test");
  assert.equal(
    f.sql
      .prepare("SELECT COUNT(*) AS n FROM streamlion_coordination_jobs_v1")
      .get().n,
    0,
  );
});

test("concurrent same-ID retries infer once; a second job cannot overlap the account reservation", async (t) => {
  const f = await fixture(t);
  f.activate();
  const value = await f.input();
  let release, started;
  const ready = new Promise((r) => (started = r)),
    hold = new Promise((r) => (release = r));
  let calls = 0;
  const fetcher = async (url, init) => {
    calls++;
    started();
    await hold;
    return JSON.parse(init.body).text.format.name === "streamlion_brief_review"
      ? output({ issues: [] })
      : output();
  };
  const first = f.call("prepare", value, { fetcher });
  await ready;
  assert.equal((await f.call("prepare", value, { fetcher })).status, 202);
  assert.equal(
    (await f.call("prepare", { ...value, requestId: otherId }, { fetcher }))
      .status,
    429,
  );
  assert.equal(f.balance(), 900000);
  release();
  assert.equal((await first).status, 200);
  assert.equal(calls, 2);
});

test("refusal, incomplete, invalid and empty outputs, errors and timeouts refund once without inference retries", async (t) => {
  const cases = [
    () => output(project, { status: "incomplete" }),
    () =>
      output(project, {
        output: [{ content: [{ type: "refusal", refusal: "No" }] }],
      }),
    () =>
      output({
        ...project,
        fields: { ...project.fields, document1Url: "javascript:alert(1)" },
      }),
    () => output({ ...project, fields: { title: "Partial" } }),
    () => output(intakeFor({ unresolved: "No facts" })),
    () => new Response("broken", { status: 502 }),
    () => new Response("x".repeat(48001)),
    () => {
      throw new DOMException("Timed out", "TimeoutError");
    },
  ];
  for (let i = 0; i < cases.length; i++)
    await t.test(String(i), async (t) => {
      const f = await fixture(t);
      f.activate();
      const value = await f.input();
      let calls = 0;
      const fetcher = async () => {
        calls++;
        return cases[i]();
      };
      assert.equal(
        (await (await f.call("prepare", value, { fetcher })).json()).state,
        "failed",
      );
      assert.equal(f.balance(), 1050000);
      assert.equal(
        (await (await f.call("prepare", value, { fetcher })).json()).state,
        "failed",
      );
      assert.equal(calls, 1);
      assert.equal(f.balance(), 1050000);
      assert.equal(
        f.sql
          .prepare(
            "SELECT SUM(reserve_micros) AS n FROM streamlion_brief_jobs_v1",
          )
          .get().n,
        100000,
      );
    });
});

test("budget, insufficient funds and concurrent policy changes fail closed before provider invocation", async (t) => {
  for (const change of [
    "UPDATE streamlion_brief_policy_v1 SET daily_requests=0",
    "UPDATE streamlion_brief_policy_v1 SET daily_budget_micros=0",
    "UPDATE streamlion_brief_policy_v1 SET total_budget_micros=0",
    "UPDATE streamlion_credit_wallets_v1 SET balance_micros=0; UPDATE streamlion_promotional_wallets_v1 SET balance_micros=0",
  ])
    await t.test(change, async (t) => {
      const f = await fixture(t);
      f.activate();
      f.sql.exec(change);
      const value = await f.input();
      assert.equal((await f.call("prepare", value)).status, 429);
      assert.equal(f.calls(), 0);
    });
  const f = await fixture(t);
  f.activate();
  const value = await f.input();
  const original = f.db.prepare;
  f.db.prepare = (q) => {
    if (q.startsWith("INSERT INTO streamlion_brief_jobs"))
      f.sql.exec("UPDATE streamlion_brief_policy_v1 SET price_micros=200000");
    return original(q);
  };
  assert.equal((await f.call("prepare", value)).status, 429);
  assert.equal(f.calls(), 0);
  assert.equal(f.balance(), 1050000);
});

test("workbook changes block recovery; stale interrupted jobs refund and cannot run again", async (t) => {
  const f = await fixture(t);
  f.activate();
  const value = await f.input();
  await f.call("prepare", value);
  f.sql.exec(
    "UPDATE streamlion_google_sessions_v1 SET workbook_id='other' WHERE google_subject='a'",
  );
  assert.equal((await f.call("result?id=" + id)).status, 409);
  f.sql.exec(
    "UPDATE streamlion_google_sessions_v1 SET workbook_id='book-a' WHERE google_subject='a'",
  );
  // Reserve directly to simulate an isolate dying after debit and before inference completion.
  f.sql
    .prepare(
      "INSERT INTO streamlion_brief_jobs_v1(mode,google_subject,request_id,scope,input_hash,quote_key,price_micros,reserve_micros,promotional,purchased,created_at,expires_at) VALUES('live','a',?,?,?,'quote',150000,100000,0,150000,?,?)",
    )
    .run(otherId, value.scope, "hash", f.now(), f.now() + 86400000);
  assert.equal(f.balance(), 750000);
  f.advance(300001);
  const interrupted = await (await f.call("result?id=" + otherId)).json();
  assert.equal(interrupted.state, "failed");
  assert.equal(interrupted.errorCode, "interrupted");
  assert.match(interrupted.error, /interrupted before it could finish/);
  assert.equal(f.balance(), 900000);
  await f.call("result?id=" + otherId);
  assert.equal(f.balance(), 900000);
  assert.equal(f.calls(), 2);
});

test("daily cleanup supports pre-migration databases, erases expired results and retains financial history", async (t) => {
  const f = await fixture(t, { migration: false });
  assert.deepEqual(await purgeBriefState(f.db), {
    briefResultsRemoved: 0,
    staleBriefsReturned: 0,
  });
  f.sql.exec(
    readFileSync(
      new URL("../../migrations/0016_brief_import.sql", import.meta.url),
      "utf8",
    ),
  );
  f.activate();
  await f.call("prepare", await f.input());
  f.advance(86400001);
  assert.deepEqual(await purgeBriefState(f.db, f.now()), {
    briefResultsRemoved: 1,
    staleBriefsReturned: 0,
  });
  assert.equal(
    (await (await f.call("result?id=" + id)).json()).state,
    "expired",
  );
  const row = f.sql.prepare("SELECT * FROM streamlion_brief_jobs_v1").get();
  assert.equal(row.result, null);
  assert.equal(row.state, "complete");
  assert.equal(f.balance(), 900000);
});

test("scheduled cleanup records an interrupted job and refunds only once", async (t) => {
  const f = await fixture(t);
  f.activate();
  const value = await f.input();
  f.sql
    .prepare(
      "INSERT INTO streamlion_brief_jobs_v1(mode,google_subject,request_id,scope,input_hash,quote_key,price_micros,reserve_micros,promotional,purchased,created_at,expires_at) VALUES('live','a',?,?,?,'quote',150000,100000,50000,100000,?,?)",
    )
    .run(id, value.scope, "hash", f.now(), f.now() + BRIEF_LIMITS.retentionMs);
  assert.equal(f.balance(), 900000);
  f.advance(BRIEF_LIMITS.staleMs + 1);
  assert.ok((await purgeBriefState(f.db, f.now())).staleBriefsReturned > 0);
  assert.equal((await purgeBriefState(f.db, f.now())).staleBriefsReturned, 0);
  const recovered = await (await f.call("result?id=" + id)).json();
  assert.equal(recovered.errorCode, "interrupted");
  assert.equal(f.balance(), 1050000);
  assert.equal(f.calls(), 0);
});

test("a persistent content finding is shown only on the signed-in refunded response", async (t) => {
  const f = await fixture(t);
  f.activate();
  const input = {
    ...(await f.input()),
    ...filterBrief("Client: Avery Jones\nArrive around 10 AM."),
  };
  const reference = input.privacy.entries.find(
    ({ value }) => value === "Avery Jones",
  ).token;
  const log = t.mock.method(console, "warn", () => {});
  let calls = 0;
  const fetcher = async () => {
    calls++;
    return calls % 2
      ? output()
      : output({
          issues: [
            {
              kind: "brief_error",
              field: "appointmentStatus",
              message: `The source gives ${reference} an approximate arrival, without confirming the appointment`,
              evidencePassage: 1,
            },
          ],
        });
  };
  const body = await (await f.call("prepare", input, { fetcher })).json();
  assert.equal(body.state, "failed");
  assert.equal(body.errorCode, "review_failed");
  assert.match(
    body.error,
    /Appointment status.*\[private detail\].*approximate arrival/,
  );
  assert.doesNotMatch(body.error, /Avery Jones|SLP_|Arrive around 10 AM/);
  assert.equal(f.balance(), 1050000);
  assert.equal(calls, 4);
  const warning = JSON.parse(log.mock.calls[0].arguments[0]);
  assert.equal(warning.reviewStage, "final");
  assert.deepEqual(warning.reviewFields, ["appointmentStatus"]);
  assert.doesNotMatch(
    JSON.stringify(warning),
    /Avery Jones|SLP_|approximate arrival|Arrive around/,
  );
  const saved = f.sql
    .prepare(
      "SELECT state, result, failure_receipt FROM streamlion_brief_jobs_v1",
    )
    .get();
  assert.equal(saved.state, "failed");
  assert.equal(saved.result, null);
  assert.deepEqual(JSON.parse(saved.failure_receipt), {
    code: body.errorCode,
    reference: body.reference,
  });
  const retry = await (await f.call("prepare", input, { fetcher })).json();
  assert.doesNotMatch(retry.error, /approximate arrival/);
  const recovered = await (await f.call("result?id=" + id)).json();
  assert.deepEqual(recovered, retry);
  assert.match(
    recovered.error,
    /final check still found errors after correction/,
  );
  assert.equal(calls, 4);
});

test("legacy projection accepts the exact failure receipt schema and rejects altered constraints", async (t) => {
  const f = await fixture(t);
  const schema = f.sql
    .prepare("SELECT name,type,sql FROM sqlite_master WHERE sql IS NOT NULL")
    .all();
  const job = schema.find((row) => row.name === "streamlion_brief_jobs_v1");
  assert.match(job.sql, /failure_receipt/);
  const projected = projectBeforeBriefGoodwill({ schema });
  assert.doesNotMatch(
    projected.schema.find((row) => row.name === job.name).sql,
    /failure_receipt/,
  );
  job.sql = job.sql.replace("BETWEEN 1 AND 256", "BETWEEN 1 AND 512");
  assert.throws(
    () => projectBeforeBriefGoodwill({ schema }),
    /altered brief failure receipt/,
  );
});
