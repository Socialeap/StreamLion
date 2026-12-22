import React from "react";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost",
});
Object.assign(globalThis, {
  React,
  window: dom.window,
  document: dom.window.document,
  HTMLElement: dom.window.HTMLElement,
  localStorage: dom.window.localStorage,
  IS_REACT_ACT_ENVIRONMENT: true,
});
Object.defineProperty(globalThis, "navigator", {
  value: dom.window.navigator,
  configurable: true,
});
const { render, fireEvent, cleanup, waitFor } =
  await import("@testing-library/react");
const { default: BriefImporter } = await import("./BriefImporter.jsx");
const { BriefFailure, briefFailure } =
  await import("../server/brief-failure.js");
const { intakeFor } = await import("./project-schema.js");
const {
  fillEmptyBriefFields,
  keepPendingBrief,
  readPendingBrief,
  briefRequest,
} = await import("./brief-import.js");
const { BRIEF_LIMITS } = await import("./brief-import-contract.js");
const fields = intakeFor({
  title: "Existing draft",
  notes: "Keep this note",
}).fields;
const config = {
  enabled: true,
  canPrepare: true,
  priceMicros: 150000,
  balanceMicros: 1000000,
  scope: "scope",
  quoteKey: "quote",
};
const completed = {
  state: "complete",
  project: intakeFor({
    title: "AI title",
    address: "10 Example Street",
    unresolved: "Check visit date",
  }),
};

test("privacy preview masks contacts before sending and recovery needs no local replacement map", async (t) => {
  t.after(cleanup);
  localStorage.clear();
  const requests = [];
  const request = async (route, body) => {
    if (route === "prepare") {
      requests.push(body);
      throw new Error("Lost response");
    }
    if (route.startsWith("result"))
      return {
        ...completed,
        project: intakeFor({
          title: "Venue",
          requesterName: "Jane Smith",
          requesterEmail: "jane@example.test",
        }),
      };
    return config;
  };
  let ui = render(
    <BriefImporter
      draftKey="privacy-recovery"
      fields={fields}
      onUse={() => {}}
      request={request}
    />,
  );
  fireEvent.click(
    ui.getByRole("button", { name: "Upload files or paste text" }),
  );
  await waitFor(() =>
    assert(ui.getByRole("button", { name: /Prepare my project ·/ })),
  );
  fireEvent.change(ui.getByLabelText(/Paste any project notes/), {
    target: {
      value:
        "Client: Jane Smith\nEmail jane@example.test\nPhotos of stage\nDoor code: 9842",
    },
  });
  assert(ui.getByRole("button", { name: /Prepare my project ·/ }).disabled);
  fireEvent.click(
    ui.getByRole("button", { name: "Preview what OpenAI will receive" }),
  );
  assert.doesNotMatch(
    ui.getByLabelText("Text for OpenAI").value,
    /Jane Smith|jane@example|9842/,
  );
  fireEvent.click(ui.getByRole("button", { name: /Prepare my project ·/ }));
  await waitFor(() => assert.equal(requests.length, 1));
  assert.doesNotMatch(requests[0].text, /Jane Smith|jane@example|9842/);
  assert.equal(requests[0].sourceName, "Project brief");
  assert(requests[0].privacy.entries.some((e) => e.value === "Jane Smith"));
  assert.doesNotMatch(
    JSON.stringify(localStorage),
    /Jane Smith|jane@example|9842/,
  );
  ui.unmount();
  ui = render(
    <BriefImporter
      draftKey="privacy-recovery"
      fields={fields}
      onUse={() => {}}
      request={request}
    />,
  );
  fireEvent.click(ui.getByRole("button", { name: "Recover prepared brief" }));
  await waitFor(() => assert(ui.getByText("jane@example.test")));
  assert.equal(requests.length, 1);
});

test("replacement QA shows one attempt and preserves the original expiry", async (t) => {
  t.after(cleanup);
  localStorage.clear();
  const ui = render(
    <BriefImporter
      draftKey="replacement-draft"
      fields={fields}
      onUse={() => {}}
      request={async () => ({
        ...config,
        priceMicros: 100000,
        ownerQA: {
          attemptsRemaining: 1,
          attemptLimit: 1,
          replacement: true,
          expiresAt: "2026-10-18T00:46:02.266Z",
        },
      })}
    />,
  );
  fireEvent.click(
    ui.getByRole("button", { name: "Upload files or paste text" }),
  );
  await waitFor(() => assert(ui.getByText(/Owner-only replacement QA/)));
  assert.match(
    ui.getByText(/Owner-only replacement QA/).textContent,
    /1 of 1 attempts remaining/,
  );
  assert(ui.getByRole("button", { name: "Prepare my project · 8 credits" }));
});

test("a classified failed replacement preserves source and draft and never suggests another paid attempt", async (t) => {
  t.after(cleanup);
  localStorage.clear();
  localStorage.setItem("preserved-draft", "original draft contents");
  t.mock.method(console, "warn", () => {});
  const failure = briefFailure(new BriefFailure("invalid_project")),
    { reference } = failure;
  let posts = 0,
    imports = 0;
  const ui = render(
    <BriefImporter
      draftKey="failed-replacement"
      fields={fields}
      onUse={() => imports++}
      request={async (route) => {
        if (route === "prepare") {
          posts++;
          return {
            state: "failed",
            ...failure,
          };
        }
        return posts
          ? { enabled: false, reason: "qa_replacement_exhausted" }
          : {
              ...config,
              priceMicros: 100000,
              ownerQA: {
                attemptsRemaining: 1,
                attemptLimit: 1,
                replacement: true,
                expiresAt: "2026-10-18T00:46:02.266Z",
              },
            };
      }}
    />,
  );
  fireEvent.click(
    ui.getByRole("button", { name: "Upload files or paste text" }),
  );
  await waitFor(() =>
    assert(ui.getByRole("button", { name: "Prepare my project · 8 credits" })),
  );
  fireEvent.change(ui.getByLabelText(/Paste any project notes/), {
    target: {
      value:
        "Keep these NYC venue details and the exact 6 7/16 inch measurement.",
    },
  });
  fireEvent.click(
    ui.getByRole("button", { name: "Preview what OpenAI will receive" }),
  );
  fireEvent.click(
    ui.getByRole("button", { name: "Prepare my project · 8 credits" }),
  );
  await waitFor(() => assert(ui.getByText(new RegExp(reference))));
  assert(ui.getByText(/replacement QA attempt has been used/));
  assert.equal(
    ui.getByLabelText(/Paste any project notes/).value,
    "Keep these NYC venue details and the exact 6 7/16 inch measurement.",
  );
  assert(ui.getByRole("button", { name: "Prepare my project" }).disabled);
  assert.equal(readPendingBrief("failed-replacement"), null);
  assert.equal(
    ui.queryByRole("button", { name: "Recover prepared brief" }),
    null,
  );
  assert.doesNotMatch(
    ui.getByText(new RegExp(reference)).textContent,
    /recover/i,
  );
  assert.equal(
    localStorage.getItem("preserved-draft"),
    "original draft contents",
  );
  fireEvent.click(ui.getByRole("button", { name: "Check brief availability" }));
  await waitFor(() =>
    assert(
      !ui.getByRole("button", { name: "Check brief availability" }).disabled,
    ),
  );
  assert.equal(posts, 1);
  assert.equal(imports, 0);
});

test("pending preparation refreshes the reserved balance and remaining attempts without another POST", async (t) => {
  t.after(cleanup);
  localStorage.clear();
  let posts = 0;
  const request = async (route) => {
    if (route === "config")
      return {
        ...config,
        priceMicros: 100000,
        balanceMicros: 19000000 - posts * 100000,
        ownerQA: {
          attemptsRemaining: 3 - posts,
          expiresAt: "2026-10-17T20:00:00.000Z",
        },
      };
    assert.equal(route, "prepare");
    posts++;
    return { state: "pending" };
  };
  const ui = render(
    <BriefImporter
      draftKey="pending-draft"
      fields={fields}
      onUse={() => {}}
      request={request}
    />,
  );
  fireEvent.click(
    ui.getByRole("button", { name: "Upload files or paste text" }),
  );
  await waitFor(() =>
    assert.match(ui.getByText(/Owner-only QA/).textContent, /3 of 3/),
  );
  fireEvent.change(ui.getByLabelText(/Paste any project notes/), {
    target: { value: "Synthetic venue brief" },
  });
  fireEvent.click(
    ui.getByRole("button", { name: "Preview what OpenAI will receive" }),
  );
  fireEvent.click(
    ui.getByRole("button", { name: "Prepare my project · 8 credits" }),
  );
  await waitFor(() =>
    assert.match(ui.getByText(/Owner-only QA/).textContent, /2 of 3/),
  );
  assert.match(
    ui.getByText(/per completed preparation/).textContent,
    /1512 credits available/,
  );
  assert(ui.getByRole("button", { name: "Recover prepared brief" }));
  assert.equal(
    ui.getByLabelText(/Paste any project notes/).value,
    "Synthetic venue brief",
  );
  assert(readPendingBrief("pending-draft"));
  assert.equal(posts, 1);
});

test("owner QA displays its remaining attempts and expiry without suggesting a credit purchase", async (t) => {
  t.after(cleanup);
  localStorage.clear();
  const request = async () => ({
    ...config,
    priceMicros: 100000,
    canPrepare: false,
    ownerQA: { attemptsRemaining: 2, expiresAt: "2026-10-17T20:00:00.000Z" },
  });
  const ui = render(
    <BriefImporter
      draftKey="qa-draft"
      fields={fields}
      onUse={() => {}}
      request={request}
    />,
  );
  fireEvent.click(
    ui.getByRole("button", { name: "Upload files or paste text" }),
  );
  await waitFor(() => assert(ui.getByText(/Owner-only QA/)));
  assert.match(
    ui.getByText(/Owner-only QA/).textContent,
    /2 of 3 attempts remaining/,
  );
  assert(ui.getByText(/do not buy or transfer credits/));
  assert.equal(ui.queryByText("View credits"), null);
  assert(
    ui.getByRole("button", { name: "Prepare my project · 8 credits" }).disabled,
  );
});

test("exhausted QA preserves pasted source and explains recovery instead of top-ups", async (t) => {
  t.after(cleanup);
  localStorage.clear();
  const ui = render(
    <BriefImporter
      draftKey="qa-draft"
      fields={fields}
      onUse={() => {}}
      request={async () => ({ enabled: false, reason: "qa_exhausted" })}
    />,
  );
  fireEvent.click(
    ui.getByRole("button", { name: "Upload files or paste text" }),
  );
  fireEvent.change(ui.getByLabelText(/Paste any project notes/), {
    target: { value: "Synthetic venue brief" },
  });
  await waitFor(() => assert(ui.getByText(/All three owner QA attempts/)));
  assert.equal(
    ui.getByLabelText(/Paste any project notes/).value,
    "Synthetic venue brief",
  );
  assert(
    ui.getByRole("button", { name: "Prepare my project", exact: true })
      .disabled,
  );
});

test("disabled importer exposes PDF tips and preserves source text without preparing or changing drafts", async (t) => {
  t.after(cleanup);
  localStorage.clear();
  let preparations = 0,
    uses = 0;
  const request = async (route) => {
    if (route !== "config") preparations++;
    return { enabled: false, reason: "not_open" };
  };
  const ui = render(
    <BriefImporter
      draftKey="draft"
      fields={fields}
      onUse={() => uses++}
      request={request}
    />,
  );
  fireEvent.click(
    ui.getByRole("button", { name: "Upload files or paste text" }),
  );
  await waitFor(() =>
    assert(ui.getByRole("status").textContent.includes("not open")),
  );
  assert(
    ui
      .getByText("Easy ways to turn emails or messages into a PDF")
      .closest("details"),
  );
  fireEvent.change(ui.getByLabelText(/Paste any project notes/), {
    target: { value: "My email thread" },
  });
  assert(ui.getByRole("button", { name: "Prepare my project" }).disabled);
  fireEvent.click(ui.getByRole("button", { name: "Hide brief preparation" }));
  fireEvent.click(
    ui.getByRole("button", { name: "Upload files or paste text" }),
  );
  await waitFor(() =>
    assert.equal(
      ui.getByLabelText(/Paste any project notes/).value,
      "My email thread",
    ),
  );
  assert.equal(preparations, 0);
  assert.equal(uses, 0);
});

test("PDF text and quoted price lead to review; explicit use fills only empty fields", async (t) => {
  t.after(cleanup);
  localStorage.clear();
  let imported,
    prepared,
    reads = 0;
  const request = async (route, body) => {
    if (route === "config") return config;
    if (route === "prepare") {
      prepared = body;
      return completed;
    }
    reads++;
    return completed;
  };
  const ui = render(
    <BriefImporter
      draftKey="draft"
      fields={fields}
      onUse={(value) => (imported = fillEmptyBriefFields(fields, value))}
      request={request}
      readFile={async () => ({
        text: "Capture 10 Example Street.",
        sourceName: "capture.pdf",
      })}
    />,
  );
  fireEvent.click(
    ui.getByRole("button", { name: "Upload files or paste text" }),
  );
  await waitFor(() => assert(ui.getByText(/12 credits \(\$0.15\)/)));
  fireEvent.change(ui.getByLabelText("Add brief files"), {
    target: { files: [new File(["PDF"], "capture.pdf")] },
  });
  await waitFor(() =>
    assert.equal(
      ui.getByLabelText("Text from capture.pdf").value,
      "Capture 10 Example Street.",
    ),
  );
  assert.doesNotMatch(
    ui.getByLabelText("Text for OpenAI").value,
    /10 Example Street/,
  );
  assert.equal(prepared, undefined);
  assert(
    !ui.getByRole("button", { name: "Prepare my project · 12 credits" })
      .disabled,
  );
  fireEvent.click(
    ui.getByRole("button", { name: "Prepare my project · 12 credits" }),
  );
  await waitFor(() =>
    assert(ui.getByRole("region", { name: "Review prepared brief" })),
  );
  assert.equal(imported, undefined);
  assert.equal(prepared.sourceName, "Project brief");
  assert.doesNotMatch(prepared.text, /10 Example Street/);
  assert.equal(prepared.priceMicros, 150000);
  assert.equal(readPendingBrief("draft").requestId, prepared.requestId);
  assert(ui.getByText(/Keeping your existing detail: Existing draft/));
  fireEvent.click(
    ui.getByRole("button", { name: "Fill empty fields with these details" }),
  );
  await waitFor(() => assert.equal(imported?.address, "10 Example Street"));
  assert.equal(imported.title, "Existing draft");
  assert.equal(imported.notes, "Keep this note");
  assert.equal(reads, 1);
  assert.equal(readPendingBrief("draft"), null);
});

test("one preparation uses files added in separate selections and pasted notes", async (t) => {
  t.after(cleanup);
  localStorage.clear();
  const submissions = [];
  const ui = render(
    <BriefImporter
      draftKey="multi-file"
      fields={fields}
      onUse={() => {}}
      request={async (route, body) => {
        if (route === "config") return config;
        submissions.push(body);
        return completed;
      }}
    />,
  );
  fireEvent.click(
    ui.getByRole("button", { name: "Upload files or paste text" }),
  );
  await waitFor(() => assert(ui.getByText(/12 credits \(\$0.15\)/)));
  const picker = ui.getByLabelText("Add brief files");
  const prepare = ui.getByRole("button", { name: /Prepare my project ·/ });
  assert(picker.multiple);
  fireEvent.change(picker, {
    target: {
      files: [
        new File(["Capture the south hall."], "Private scope.txt"),
        new File(["Capture the courtyard."], "remove-me.txt"),
      ],
    },
  });
  await ui.findByText("Document 2 · remove-me.txt");
  fireEvent.change(picker, {
    target: {
      files: [
        new File(
          ["Contact coordinator@example.test. Bring a level."],
          "Private visit notes.txt",
        ),
      ],
    },
  });
  await ui.findByText("Document 3 · Private visit notes.txt");
  fireEvent.click(ui.getByRole("button", { name: /Remove remove-me.txt/ }));
  assert.equal(ui.queryByLabelText("Text for OpenAI"), null);
  assert(prepare.disabled);
  fireEvent.change(ui.getByLabelText(/Paste any project notes/), {
    target: { value: "Include the entry sign." },
  });
  fireEvent.click(
    ui.getByRole("button", { name: "Preview what OpenAI will receive" }),
  );
  const preview = ui.getByLabelText("Text for OpenAI").value;
  assert.match(preview, /\[Document 1\]\nCapture the south hall/);
  assert.match(preview, /\[Document 2\]\nContact SLP_1_.*Bring a level/);
  assert.match(preview, /\[Pasted notes\]\nInclude the entry sign/);
  assert.doesNotMatch(
    preview,
    /courtyard|coordinator@example|Private scope|Private visit notes/,
  );
  assert.equal(submissions.length, 0);
  fireEvent.click(prepare);
  await ui.findByRole("region", { name: "Review prepared brief" });
  assert.equal(submissions.length, 1);
  assert.equal(submissions[0].text, preview);
  assert.equal(submissions[0].sourceName, "Project brief");
  assert(!JSON.stringify(submissions[0]).includes(".txt"));
});

test("file limits reject the selection before reading and preserve previously added files", async (t) => {
  t.after(cleanup);
  localStorage.clear();
  const reads = [];
  const ui = render(
    <BriefImporter
      draftKey="file-limits"
      fields={fields}
      onUse={() => {}}
      request={async () => config}
      readFile={async (file) => {
        reads.push(file.name);
        return { text: "Capture the hall." };
      }}
    />,
  );
  fireEvent.click(
    ui.getByRole("button", { name: "Upload files or paste text" }),
  );
  await waitFor(() => assert(ui.getByText(/12 credits \(\$0.15\)/)));
  const picker = ui.getByLabelText("Add brief files");
  const limit = 5 * 1024 * 1024;
  const choose = (files) => fireEvent.change(picker, { target: { files } });
  choose([{ name: "keep.pdf", size: limit }]);
  await ui.findByText("Document 1 · keep.pdf");

  for (const [files, error] of [
    [
      [{ name: "oversized.pdf", size: limit + 1 }],
      /oversized.pdf exceeds 5 MB/,
    ],
    [
      [1, 2, 3].map((n) => ({ name: `${n}.pdf`, size: limit })),
      /15 MB or less/,
    ],
    [
      [1, 2, 3, 4, 5].map((n) => ({ name: `${n}.txt`, size: 1 })),
      /up to 5 files total/,
    ],
    [[{ name: "empty.txt", size: 0 }], /empty.txt is empty/],
  ]) {
    choose(files);
    assert.match(ui.getByRole("alert").textContent, error);
    assert(ui.getByText("Document 1 · keep.pdf"));
    assert.equal(ui.queryByLabelText("Text for OpenAI"), null);
  }
  assert.deepEqual(reads, ["keep.pdf"]);
});

test("two files can use all 10,000 characters after trimming and refreshing the preview", async (t) => {
  t.after(cleanup);
  localStorage.clear();
  const ui = render(
    <BriefImporter
      draftKey="trim-brief"
      fields={fields}
      onUse={() => {}}
      request={async () => config}
    />,
  );
  fireEvent.click(
    ui.getByRole("button", { name: "Upload files or paste text" }),
  );
  await waitFor(() => assert(ui.getByText(/12 credits \(\$0.15\)/)));
  fireEvent.change(ui.getByLabelText("Add brief files"), {
    target: {
      files: [
        new File(["x".repeat(10001)], "notes.txt"),
        new File(["Capture the lobby."], "scope.txt"),
      ],
    },
  });
  await ui.findByText(/Open a file above to trim/);
  const review = ui.getByRole("button", {
    name: "Preview what OpenAI will receive",
  });
  const prepare = ui.getByRole("button", { name: /Prepare my project ·/ });
  assert(review.disabled);
  assert(prepare.disabled);
  fireEvent.click(ui.getByText("Document 1 · notes.txt"));
  const source = ui.getByLabelText("Text from notes.txt");
  assert.equal(source.value.length, 10001);
  const notes = "Start at the side door.";
  const markers = "[Document 1]\n\n\n[Document 2]\nCapture the lobby.";
  fireEvent.change(source, {
    target: { value: notes.padEnd(10000 - markers.length, "x") },
  });
  fireEvent.click(review);
  assert.equal(ui.getByLabelText("Text for OpenAI").value.length, 10000);
  assert.match(
    ui.getByLabelText("Text for OpenAI").value,
    /side door[\s\S]*lobby/,
  );
  assert(!prepare.disabled);
  fireEvent.change(source, { target: { value: "Start at reception." } });
  assert(prepare.disabled);
  fireEvent.click(review);
  assert.match(
    ui.getByLabelText("Text for OpenAI").value,
    /reception[\s\S]*lobby/,
  );
});

test("interrupted preparation survives remount and recovers without another paid POST", async (t) => {
  t.after(cleanup);
  localStorage.clear();
  let posts = 0;
  const request = async (route) => {
    if (route === "config") return config;
    if (route === "prepare") {
      posts++;
      throw new Error("Connection lost");
    }
    return completed;
  };
  let ui = render(
    <BriefImporter
      draftKey="draft"
      fields={fields}
      onUse={() => {}}
      request={request}
    />,
  );
  fireEvent.click(
    ui.getByRole("button", { name: "Upload files or paste text" }),
  );
  await waitFor(() => assert(ui.getByText(/12 credits \(\$0.15\)/)));
  fireEvent.change(ui.getByLabelText(/Paste any project notes/), {
    target: { value: "Capture the lobby" },
  });
  fireEvent.click(
    ui.getByRole("button", { name: "Preview what OpenAI will receive" }),
  );
  fireEvent.click(
    ui.getByRole("button", { name: "Prepare my project · 12 credits" }),
  );
  await waitFor(() =>
    assert(
      ui.getByRole("alert").textContent.includes("Recover prepared brief"),
    ),
  );
  const marker = readPendingBrief("draft");
  assert(marker);
  assert.equal(Object.keys(marker).length, 2);
  ui.unmount();
  ui = render(
    <BriefImporter
      draftKey="draft"
      fields={fields}
      onUse={() => {}}
      request={request}
    />,
  );
  fireEvent.click(ui.getByRole("button", { name: "Recover prepared brief" }));
  await waitFor(() =>
    assert(ui.getByRole("region", { name: "Review prepared brief" })),
  );
  assert.equal(posts, 1);
  assert.equal(readPendingBrief("draft").requestId, marker.requestId);
});

test("unreadable PDF and failed preparation keep existing fields and return to a usable input", async (t) => {
  t.after(cleanup);
  localStorage.clear();
  t.mock.method(console, "warn", () => {});
  const failure = briefFailure(new BriefFailure("invalid_project"));
  let uses = 0;
  const ui = render(
    <BriefImporter
      draftKey="draft"
      fields={fields}
      onUse={() => uses++}
      readFile={async (file) => {
        if (file.name === "readable.txt") return { text: "Capture the lobby." };
        throw new Error("Page 1 has no readable text");
      }}
      request={async (route) =>
        route === "config" ? config : { state: "failed", ...failure }
      }
    />,
  );
  fireEvent.click(
    ui.getByRole("button", { name: "Upload files or paste text" }),
  );
  await waitFor(() => assert(ui.getByText(/12 credits \(\$0.15\)/)));
  const input = ui.getByLabelText(/Paste any project notes/);
  fireEvent.change(input, { target: { value: "Keep this pasted source" } });
  fireEvent.change(ui.getByLabelText("Add brief files"), {
    target: {
      files: [
        new File(["Scope"], "readable.txt"),
        new File(["PDF"], "scan.pdf"),
      ],
    },
  });
  await waitFor(() =>
    assert.match(
      ui.getByRole("alert").textContent,
      /scan.pdf.*no readable text/,
    ),
  );
  assert.equal(ui.queryByRole("list", { name: "Brief files" }), null);
  assert.equal(input.value, "Keep this pasted source");
  fireEvent.click(
    ui.getByRole("button", { name: "Preview what OpenAI will receive" }),
  );
  fireEvent.click(
    ui.getByRole("button", { name: "Prepare my project · 12 credits" }),
  );
  await waitFor(() => assert(ui.getByText(new RegExp(failure.reference))));
  assert.equal(readPendingBrief("draft"), null);
  assert.equal(
    ui.queryByRole("button", { name: "Recover prepared brief" }),
    null,
  );
  assert.doesNotMatch(
    ui.getByText(new RegExp(failure.reference)).textContent,
    /recover/i,
  );
  assert.equal(
    ui.getByRole("button", { name: "Prepare my project · 12 credits" })
      .disabled,
    false,
  );
  assert.equal(input.disabled, false);
  assert.equal(uses, 0);
  assert.equal(fields.title, "Existing draft");
});

test("brief POST waits beyond the server timeout and never automatically retries", async (t) => {
  const timeout = t.mock.method(AbortSignal, "timeout");
  let calls = 0;
  await assert.rejects(
    briefRequest("prepare", { text: "brief" }, async (_url, options) => {
      calls++;
      assert(options.signal instanceof AbortSignal);
      assert.equal(options.method, "POST");
      throw new DOMException("Timeout", "TimeoutError");
    }),
    /Timeout/,
  );
  assert.equal(calls, 1);
  assert.equal(timeout.mock.calls.length, 1);
  const [waitMs] = timeout.mock.calls[0].arguments;
  assert.equal(waitMs, 60000);
  assert.ok(waitMs > BRIEF_LIMITS.timeoutMs);
});

test("recovering a failed job displays its cause and clears the pending marker without resubmitting", async (t) => {
  t.after(cleanup);
  localStorage.clear();
  t.mock.method(console, "warn", () => {});
  const failure = briefFailure(new BriefFailure("provider_timeout"));
  const routes = [];
  keepPendingBrief("failed-draft", {
    requestId: "existing-id",
    scope: "scope",
  });
  const ui = render(
    <BriefImporter
      draftKey="failed-draft"
      fields={fields}
      onUse={() => assert.fail("A failure cannot populate the draft")}
      request={async (route) => {
        routes.push(route);
        return route === "config" ? config : { state: "failed", ...failure };
      }}
    />,
  );
  fireEvent.click(ui.getByRole("button", { name: "Recover prepared brief" }));
  assert.equal(
    (await ui.findByText(/did not finish in time/)).textContent,
    failure.error,
  );
  assert.equal(readPendingBrief("failed-draft"), null);
  assert.deepEqual(routes, ["result?id=existing-id", "config"]);
});

test("blocked device storage prevents a paid request; failed draft import keeps its recoverable result", async (t) => {
  t.after(cleanup);
  localStorage.clear();
  let posts = 0;
  const request = async (route) => {
    if (route === "config") return config;
    if (route === "prepare") posts++;
    return completed;
  };
  const ui = render(
    <BriefImporter
      draftKey="storage"
      fields={fields}
      request={request}
      onUse={() => {
        throw new Error("Draft storage is full");
      }}
    />,
  );
  fireEvent.click(
    ui.getByRole("button", { name: "Upload files or paste text" }),
  );
  await waitFor(() => assert(ui.getByText(/12 credits \(\$0.15\)/)));
  fireEvent.change(ui.getByLabelText(/Paste any project notes/), {
    target: { value: "Capture the lobby" },
  });
  const original = dom.window.Storage.prototype.setItem;
  dom.window.Storage.prototype.setItem = () => {
    throw new Error("Storage full");
  };
  t.after(() => (dom.window.Storage.prototype.setItem = original));
  fireEvent.click(
    ui.getByRole("button", { name: "Preview what OpenAI will receive" }),
  );
  fireEvent.click(
    ui.getByRole("button", { name: "Prepare my project · 12 credits" }),
  );
  await waitFor(() =>
    assert(ui.getByRole("alert").textContent.includes("No request was sent")),
  );
  assert.equal(posts, 0);
  dom.window.Storage.prototype.setItem = original;
  fireEvent.click(
    ui.getByRole("button", { name: "Preview what OpenAI will receive" }),
  );
  fireEvent.click(
    ui.getByRole("button", { name: "Prepare my project · 12 credits" }),
  );
  await waitFor(() =>
    assert(ui.getByRole("region", { name: "Review prepared brief" })),
  );
  fireEvent.click(
    ui.getByRole("button", { name: "Fill empty fields with these details" }),
  );
  await waitFor(() =>
    assert(ui.getByRole("alert").textContent.includes("Draft storage is full")),
  );
  assert(readPendingBrief("storage"));
  assert.equal(posts, 1);
});
