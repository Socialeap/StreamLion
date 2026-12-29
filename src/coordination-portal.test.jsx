import React from "react";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import jsQR from "jsqr";
import {
  newClientJob,
  reduceClientJob,
  clientView,
  CLIENT_FIELDS,
} from "./client-workflow.js";
const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://app.example/client/?job=job-a",
});
Object.assign(globalThis, {
  React,
  window: dom.window,
  document: dom.window.document,
  HTMLElement: dom.window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
});
Object.defineProperty(globalThis, "navigator", {
  value: dom.window.navigator,
  configurable: true,
});
const { render, fireEvent, cleanup, waitFor, within, act } =
  await import("@testing-library/react");
const { default: Portal, coordinationAPI } =
  await import("./CoordinationPortal.jsx");
test.beforeEach(() =>
  window.history.replaceState(null, "", "/client/?job=job-a"),
);
const { coordinationDraftKey } = await import("./coordination-drafts.js");
const { blankPricing } = await import("./provider-pricing.js");
const { offerUpdate } = await import("./updates.js");
const { reviseIntakeTemplate, INTAKE_PRESETS } =
  await import("./intake-templates.js");
const { default: TemplateSettings } =
  await import("./IntakeTemplateSettings.jsx");
const { default: ArchiveSettings } =
  await import("./ArchiveRecoverySettings.jsx");
const accessError = (status, message, serviceUnavailable = false) =>
  Object.assign(new Error(message), { status, serviceUnavailable });
function providerAPI(job) {
  return async (path) => {
    if (path === "provider/status")
      return {
        enabled: true,
        connected: true,
        subject: "a",
        wallet: { available: 7500000 },
        projectMicros: 3000000,
        delivery: { email: true },
      };
    if (path === "provider/jobs")
      return { jobs: [job], pending: [], archives: [] };
    if (path === "provider/notifications")
      return { enabled: false, devices: [] };
    throw new Error("Unexpected fixture request: " + path);
  };
}
test("provider can review exact client wording, measurement needs and agreement without implying a scheduled visit", async (t) => {
  t.after(cleanup);
  const job = fixture();
  const fields = {
    ...job.fields,
    scope: "Capture the lobby. Exclude the storage room.",
    exclusions: "",
    notes:
      "Clarify ceiling height.\nExact dimensions needed for: Both meeting rooms",
  };
  job.fields = fields;
  job.accepted = { ...fields };
  job.questions = [
    { id: "q1", text: "Confirm the atrium clearance.", answer: "" },
  ];
  const base = providerAPI(job);
  const ui = render(
    <Portal
      api={async (path) =>
        path === "provider/status"
          ? {
              ...(await base(path)),
              email: "owner@example.test",
              workbook: "selected-book",
            }
          : base(path)
      }
    />,
  );
  const order = within(await ui.findByRole("region", { name: "Work order" }));
  assert.equal(
    order.getByText("Brief agreed", { selector: ".coord-pill" }).textContent,
    "Brief agreed",
  );
  assert.ok(order.getByText("Visit not scheduled"));
  assert.ok(
    ui.getByRole("button", {
      name: /Account: owner@example.test.*workbook selected/i,
    }),
  );
  fireEvent.click(order.getByText("Briefing highlights"));
  const highlights = within(
    order.getByRole("region", { name: "Briefing highlights" }),
  );
  assert.ok(
    highlights.getByText("Capture the lobby. Exclude the storage room."),
  );
  assert.ok(highlights.getByText("Both meeting rooms"));
  assert.ok(highlights.getByText(/Clarify ceiling height/));
  assert.ok(highlights.getByText("Confirm the atrium clearance."));
  assert.equal(order.getByRole("textbox", { name: "Exclusions" }).value, "");
  assert.equal(
    order.getByRole("textbox", { name: /Scope of work/ }).value,
    fields.scope,
  );
});
for (const [appointmentStatus, expected] of [
  ["proposed", "Proposed · 2026-11-10 09:00 · America/New_York"],
  ["confirmed", "2026-11-10 09:00 · America/New_York"],
])
  test(`appointment summary distinguishes ${appointmentStatus} timing`, async (t) => {
    t.after(cleanup);
    const job = fixture();
    job.fields = {
      ...job.fields,
      appointmentStatus,
      startLocal: "2026-11-10T09:00",
      timeZone: "America/New_York",
    };
    const ui = render(<Portal api={providerAPI(job)} />);
    const order = within(await ui.findByRole("region", { name: "Work order" }));
    assert.ok(order.getByText(expected));
  });
async function selectPageSection(ui, label) {
  const name = "Go to " + label;
  let button = ui.queryByRole("button", { name, exact: true });
  if (!button) {
    fireEvent.click(ui.getByRole("button", { name: /^Sections:/ }));
    button = await ui.findByRole("button", { name, exact: true });
  }
  fireEvent.click(button);
}
test("provider section navigation preserves invitation, service and recovery inputs without submitting them", async (t) => {
  t.after(cleanup);
  window.history.replaceState(null, "", "/api/client-requests");
  const writes = [],
    base = providerAPI(fixture());
  const ui = render(
    <Portal
      api={async (path, body) => {
        if (body) writes.push({ path, body });
        return base(path);
      }}
    />,
  );
  await ui.findByRole("heading", { name: "Invite a client" });
  fireEvent.change(ui.getByLabelText("Project name"), {
    target: { value: "Unsaved invitation" },
  });
  fireEvent.click(ui.getByText("Services & intake templates"));
  fireEvent.change(ui.getByLabelText("Service name"), {
    target: { value: "Unsaved service" },
  });
  fireEvent.click(ui.getByText("Archives and workbook recovery"));
  fireEvent.change(ui.getByLabelText("Archive file link or ID"), {
    target: { value: "unsaved-archive-id" },
  });
  const invitation = ui.getByLabelText("Project name");
  const service = ui.getByLabelText("Service name");
  const archive = ui.getByLabelText("Archive file link or ID");
  await selectPageSection(ui, "Projects");
  await waitFor(() =>
    assert.equal(document.activeElement.id, "coord-projects"),
  );
  await selectPageSection(ui, "Services");
  await waitFor(() =>
    assert.equal(document.activeElement.id, "coord-services"),
  );
  await selectPageSection(ui, "Recovery");
  await waitFor(() =>
    assert.equal(document.activeElement.id, "coord-recovery"),
  );
  await selectPageSection(ui, "Invite");
  await waitFor(() => assert.equal(document.activeElement.id, "coord-invite"));
  assert.equal(ui.getByLabelText("Project name"), invitation);
  assert.equal(invitation.value, "Unsaved invitation");
  assert.equal(ui.getByLabelText("Service name"), service);
  assert.equal(service.value, "Unsaved service");
  assert.equal(ui.getByLabelText("Archive file link or ID"), archive);
  assert.equal(archive.value, "unsaved-archive-id");
  assert.deepEqual(writes, []);
});
test("work-order section navigation focuses rendered panels and preserves the mounted brief draft", async (t) => {
  t.after(cleanup);
  t.after(() =>
    window.localStorage.removeItem(
      coordinationDraftKey("provider", "a", "job-a"),
    ),
  );
  const writes = [],
    base = providerAPI(fixture());
  const ui = render(
    <Portal
      api={async (path, body) => {
        if (body) writes.push({ path, body });
        return base(path);
      }}
    />,
  );
  const order = within(await ui.findByRole("region", { name: "Work order" }));
  const scope = order.getByRole("textbox", { name: /^Scope of work/ });
  fireEvent.change(scope, {
    target: { value: "Unsaved exact wording 12 7/16 in." },
  });
  await selectPageSection(ui, "Agreement");
  await waitFor(() =>
    assert.equal(document.activeElement.id, "coord-work-agreement"),
  );
  assert.equal(document.getElementById("coord-work-agreement").hidden, false);
  assert.equal(document.getElementById("coord-work-brief").hidden, true);
  assert.equal(scope.isConnected, true);
  await selectPageSection(ui, "Brief");
  await waitFor(() =>
    assert.equal(document.activeElement.id, "coord-work-brief"),
  );
  assert.equal(order.getByRole("textbox", { name: /^Scope of work/ }), scope);
  assert.equal(scope.value, "Unsaved exact wording 12 7/16 in.");
  assert.deepEqual(writes, []);
});
test("client section navigation exposes project sections without provider management controls", async (t) => {
  t.after(cleanup);
  const ui = render(
    <Portal
      client
      api={async (path) => {
        if (path === "client/job")
          return {
            job: clientView(fixture()),
            brand: "Synthetic provider",
            activity: [],
          };
        if (path === "client/notifications")
          return { enabled: false, devices: [] };
        throw new Error("Unexpected client request: " + path);
      }}
    />,
  );
  await ui.findByRole("region", { name: "Work order" });
  assert.equal(
    ui.queryByRole("button", { name: "Open provider manual" }),
    null,
  );
  fireEvent.click(
    ui.getByRole("button", { name: "Client access: private project open" }),
  );
  assert.equal(document.activeElement.id, "coord-client-access");
  await selectPageSection(ui, "Updates");
  await waitFor(() =>
    assert.equal(document.activeElement.id, "coord-work-updates"),
  );
  fireEvent.click(ui.getByRole("button", { name: /^Sections:/ }));
  for (const label of ["Invite", "Projects", "Services", "Recovery", "Setup"]) {
    assert.equal(
      ui.queryByRole("button", { name: "Go to " + label, exact: true }),
      null,
    );
  }
  for (const link of ui.getAllByRole("link", { name: "Home", exact: true })) {
    assert.equal(link.getAttribute("href"), "/?page=Projects");
  }
});
test("rejected field validation keeps the draft and uses a new corrected operation instead of retrying invalid input", async (t) => {
  t.after(cleanup);
  let job = newClientJob({
    id: "job-validation-ui",
    provider: "a",
    clientEmail: "client@example.com",
    title: "Validation guidance",
    now: 1,
  });
  const calls = [],
    base = async (path) => providerAPI(job)(path);
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "/api/coordination/provider/command");
    const body = JSON.parse(options.body);
    calls.push(body);
    try {
      job = reduceClientJob(job, body.command, { role: "provider" }, 2);
      return Response.json({ complete: true });
    } catch (error) {
      return Response.json(
        { error: error.message, code: error.code },
        { status: error.status },
      );
    }
  });
  const ui = render(
    <Portal
      api={(path, body) =>
        path === "provider/command"
          ? coordinationAPI(path, body, "a")
          : base(path)
      }
    />,
  );
  await ui.findByRole("heading", { name: "Invite a client" });
  fireEvent.click(
    await ui.findByRole("button", {
      name: /Validation guidance.*Draft request/,
    }),
  );
  const order = within(ui.getByRole("region", { name: "Work order" }));
  fireEvent.click(order.getByRole("button", { name: "Money", exact: true }));
  fireEvent.change(order.getByLabelText("Offered fee"), {
    target: { value: "100" },
  });
  fireEvent.click(
    order.getByRole("button", { name: "Save current information" }),
  );
  assert.match(
    (await ui.findByRole("alert")).textContent,
    /Specify the currency/,
  );
  assert.equal(order.getByLabelText("Offered fee").value, "100");
  assert.equal(
    ui.queryByRole("button", { name: "Retry original request" }),
    null,
  );
  fireEvent.change(order.getByLabelText("Currency (ISO code)"), {
    target: { value: "USD" },
  });
  fireEvent.click(
    order.getByRole("button", { name: "Save current information" }),
  );
  await waitFor(() => assert.equal(job.fields.currency, "USD"));
  await waitFor(() =>
    assert.equal(
      order.getByRole("button", { name: "Save current information" }).disabled,
      true,
    ),
  );
  assert.equal(calls.length, 2);
  assert.notEqual(calls[0].operation, calls[1].operation);
  assert.equal(job.fields.offeredFee, "100");
  assert.equal(job.revision, 1);
  assert.equal(ui.queryByRole("alert"), null);
});
test("archive form retries the original recovery identity and holds new inputs behind a pending writer", async (t) => {
  t.after(cleanup);
  const calls = [];
  const restore = async (body) => {
    calls.push({ ...body });
    return calls.length > 1 ? { complete: true } : undefined;
  };
  const ui = render(
    <ArchiveSettings busy={false} recovering={false} restore={restore} />,
  );
  fireEvent.change(ui.getByLabelText("Archive file link or ID"), {
    target: { value: "archive-id" },
  });
  fireEvent.click(
    ui.getByRole("button", { name: "Verify and recover archived job" }),
  );
  await waitFor(() => assert.equal(calls.length, 1));
  fireEvent.click(
    ui.getByRole("button", { name: "Verify and recover archived job" }),
  );
  await waitFor(() => assert.equal(calls.length, 2));
  assert.equal(calls[0].operation, calls[1].operation);
  await waitFor(() =>
    assert.equal(ui.getByLabelText("Archive file link or ID").value, ""),
  );
  ui.rerender(
    <ArchiveSettings busy={false} recovering={true} restore={restore} />,
  );
  assert.equal(ui.getByLabelText("Archive file link or ID").disabled, true);
  assert.equal(
    ui.getByRole("button", { name: "Verify and recover archived job" })
      .disabled,
    true,
  );
});
test("verified archive recovery selects archived history and permits only a reasoned reopen", async (t) => {
  t.after(cleanup);
  const job = { ...fixture(), state: "archived", closedAt: 2, archiveAt: 3 };
  let recovered = false;
  const base = providerAPI(job),
    calls = [];
  const ui = render(
    <Portal
      api={async (path, body) => {
        if (path === "provider/jobs")
          return { jobs: recovered ? [job] : [], pending: [], archives: [] };
        if (path === "provider/archive-restore") {
          recovered = true;
          calls.push(body);
          return { complete: true, jobId: job.id, archived: true };
        }
        if (path === "provider/command") {
          calls.push(body);
          Object.assign(
            job,
            reduceClientJob(job, body.command, { role: "provider" }, 20),
          );
          return { complete: true };
        }
        return base(path, body);
      }}
    />,
  );
  await ui.findByRole("heading", { name: "Invite a client" });
  fireEvent.change(ui.getByLabelText("Archive file link or ID"), {
    target: { value: "archive-id" },
  });
  // Flush recovery's selection effects before navigating: the notice can
  // render before the newly selected job's initial Brief-tab reset runs.
  await act(async () => {
    fireEvent.click(
      ui.getByRole("button", { name: "Verify and recover archived job" }),
    );
  });
  await ui.findByText(
    "Archive recovery verified. The job remains archived and client access remains expired.",
  );
  assert.equal(calls.length, 1);
  assert.equal(ui.queryByLabelText("Private project link"), null);
  fireEvent.click(ui.getByRole("button", { name: "Progress", exact: true }));
  assert.equal(
    ui.getByRole("button", { name: "Reopen for correction" }).disabled,
    true,
  );
  assert.equal(
    ui.queryByRole("button", { name: "Extend client access 90 days" }),
    null,
  );
  assert.equal(
    ui.queryByRole("button", { name: "Send a fresh client sign-in link" }),
    null,
  );
  assert.equal(
    ui.queryByRole("button", { name: "Restore provider view" }),
    null,
  );
  fireEvent.change(ui.getByLabelText("Reason to reopen"), {
    target: { value: "Correct a delivery detail" },
  });
  assert.equal(
    ui.getByRole("button", { name: "Reopen for correction" }).disabled,
    false,
  );
  fireEvent.click(ui.getByRole("button", { name: "Reopen for correction" }));
  await ui.findByText(
    /Provider reopened for correction.*Correct a delivery detail/,
  );
  assert.equal(job.reopenReason, "Correct a delivery detail");
  assert.equal(job.reopenedAt, 20);
});
test("a provider creates an invitation with the selected saved service version", async (t) => {
  t.after(cleanup);
  const job = fixture(),
    base = providerAPI(job),
    calls = [];
  const record = reviseIntakeTemplate(
    null,
    {
      id: "intake-capture",
      provider: "a",
      expectedVersion: 0,
      config: INTAKE_PRESETS[0],
    },
    1,
  );
  const ui = render(
    <Portal
      api={async (path, body) => {
        if (path === "provider/jobs")
          return {
            jobs: [job],
            pending: [],
            archives: [],
            templates: [record],
          };
        if (path === "provider/create") {
          calls.push(body);
          return {
            jobId: "job-new",
            url: "https://app.example/api/client-portal?job=job-new",
          };
        }
        return base(path);
      }}
    />,
  );
  await ui.findByRole("heading", { name: "Invite a client" });
  fireEvent.click(
    await ui.findByRole("button", { name: "Start another invitation" }),
  );
  fireEvent.change(ui.getByLabelText("Service & intake"), {
    target: { value: record.id },
  });
  fireEvent.change(ui.getByLabelText("Project name"), {
    target: { value: "New office" },
  });
  fireEvent.change(ui.getByLabelText("Client email"), {
    target: { value: "client@example.com" },
  });
  fireEvent.click(ui.getByRole("button", { name: "Create request & invite" }));
  await ui.findByText(/Invitation queued/);
  assert.deepEqual(calls[0].template, { id: record.id, version: 1 });
  assert.equal(calls[0].config, undefined);
});
test("New Project retains the private request template through Google sign-in", async (t) => {
  t.after(cleanup);
  t.after(() => window.sessionStorage.clear());
  window.history.replaceState(
    null,
    "",
    "/api/client-requests?projectTemplate=construction-progress-photography-v1",
  );
  const signedOut = render(
    <Portal
      api={async () => {
        throw accessError(401, "Sign in with Google.");
      }}
    />,
  );
  await signedOut.findByRole("link", { name: "Sign in with Google" });
  signedOut.unmount();
  window.history.replaceState(null, "", "/api/client-requests");
  const base = providerAPI(fixture());
  const calls = [];
  const ui = render(
    <Portal
      api={async (path, body) => {
        if (path === "provider/jobs")
          return { jobs: [], pending: [], archives: [] };
        if (path === "provider/create") {
          calls.push(body);
          return {
            jobId: "job-pilot",
            url: "https://app.example/api/client-portal?job=job-pilot",
          };
        }
        return base(path);
      }}
    />,
  );
  await ui.findByRole("heading", { name: "Invite a client" });
  assert.equal(
    ui.getByLabelText("Service & intake").value,
    "preset:construction-progress-photography-v1",
  );
  assert.equal(calls.length, 0);
  fireEvent.change(ui.getByLabelText("Client email"), {
    target: { value: "practice@example.com" },
  });
  fireEvent.click(ui.getByRole("button", { name: "Create request & invite" }));
  await ui.findByText(/Invitation queued/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].preset, "construction-progress-photography-v1");
  assert.notEqual(calls[0].publicForm, true);
  assert.equal(calls[0].email, "practice@example.com");
  assert.equal(
    window.sessionStorage.getItem("streamlion-pending-client-template"),
    null,
  );
});
test("a full portal refresh preserves an explicit Standard work order selection", async (t) => {
  t.after(cleanup);
  t.after(() => window.sessionStorage.clear());
  t.mock.getter(document, "visibilityState", () => "visible");
  window.history.replaceState(
    null,
    "",
    "/api/client-requests?projectTemplate=construction-progress-photography-v1",
  );
  const base = providerAPI(fixture());
  let jobReads = 0;
  let request;
  const ui = render(
    <Portal
      api={async (path, body) => {
        if (path === "provider/jobs") {
          jobReads++;
          return { jobs: [], pending: [], archives: [] };
        }
        if (path === "provider/create") {
          request = body;
          return {
            jobId: "job-standard",
            url: "https://app.example/api/client-portal?job=job-standard",
          };
        }
        return base(path);
      }}
    />,
  );
  await ui.findByRole("heading", { name: "Invite a client" });
  const service = ui.getByLabelText("Service & intake");
  assert.equal(service.value, "preset:construction-progress-photography-v1");
  fireEvent.change(service, { target: { value: "" } });
  const beforeFocus = jobReads;
  await act(async () => window.dispatchEvent(new window.Event("focus")));
  assert.equal(jobReads, beforeFocus + 1);
  assert.equal(service.value, "");
  fireEvent.change(ui.getByLabelText("Client email"), {
    target: { value: "practice@example.com" },
  });
  fireEvent.click(ui.getByRole("button", { name: "Create request & invite" }));
  await ui.findByText(/Invitation queued/);
  assert.equal(request.preset, undefined);
  assert.equal(request.template, undefined);
});
test("conditional service questions respond to unsaved answers without deleting hidden wording", async (t) => {
  t.after(cleanup);
  const record = reviseIntakeTemplate(
    null,
    {
      id: "intake-capture",
      provider: "a",
      expectedVersion: 0,
      config: {
        name: "Capture",
        questions: [
          {
            field: "propertySizeSqFt",
            label: "Capture area",
            help: "",
            required: true,
          },
          {
            field: "notes",
            label: "Large-site preparation",
            help: "",
            required: true,
            when: {
              field: "propertySizeSqFt",
              op: "greater_than",
              value: "10000",
            },
          },
        ],
      },
    },
    1,
  );
  const job = newClientJob({
    id: "job-a",
    provider: "a",
    clientEmail: "client@example.com",
    title: "Office",
    now: 2,
    intakeTemplate: record,
  });
  job.fields.notes = "Keep exact wording 12 7/16";
  job.fields.offeredFee = "100";
  job.fields.currency = "USD";
  const ui = render(
    <Portal
      client
      api={async () => ({ job: clientView(job), brand: "Provider" })}
    />,
  );
  await ui.findByRole("heading", { name: "Office" });
  assert.ok(ui.getByText("Capture · intake version 1"));
  assert.equal(ui.queryByLabelText(/Large-site preparation/), null);
  fireEvent.click(ui.getByRole("button", { name: "Project", exact: true }));
  fireEvent.change(ui.getByLabelText(/Capture area/), {
    target: { value: "12000" },
  });
  fireEvent.click(ui.getByRole("button", { name: "Scope", exact: true }));
  assert.equal(
    ui.getByLabelText(/Large-site preparation/).value,
    "Keep exact wording 12 7/16",
  );
  fireEvent.click(ui.getByRole("button", { name: "Project", exact: true }));
  fireEvent.change(ui.getByLabelText(/Capture area/), {
    target: { value: "9000" },
  });
  fireEvent.click(ui.getByRole("button", { name: "Scope", exact: true }));
  assert.equal(ui.queryByLabelText(/Large-site preparation/), null);
  fireEvent.click(ui.getByRole("button", { name: "Agreement", exact: true }));
  assert.ok(ui.getByText("Large-site preparation"));
  assert.ok(ui.getByText("Offered fee"));
  assert.ok(ui.getByText("100"));
});
test("template editing preserves unsaved wording and blocks a stale save until the provider reloads", async (t) => {
  t.after(cleanup);
  const first = reviseIntakeTemplate(
    null,
    {
      id: "intake-capture",
      provider: "a",
      expectedVersion: 0,
      config: INTAKE_PRESETS[0],
    },
    1,
  );
  const ui = render(
    <TemplateSettings
      templates={[first]}
      busy={false}
      save={async () => assert.fail("A stale save must not be sent")}
    />,
  );
  fireEvent.click(ui.getByText("Services & intake templates"));
  fireEvent.change(ui.getByLabelText("Edit a saved service"), {
    target: { value: first.id },
  });
  fireEvent.change(ui.getByLabelText("Service name"), {
    target: { value: "Keep my service wording" },
  });
  const second = reviseIntakeTemplate(
    first,
    {
      id: first.id,
      provider: "a",
      expectedVersion: 1,
      config: INTAKE_PRESETS[1],
    },
    2,
  );
  ui.rerender(
    <TemplateSettings
      templates={[second]}
      busy={false}
      save={async () => assert.fail("A stale save must not be sent")}
    />,
  );
  assert.equal(
    ui.getByLabelText("Service name").value,
    "Keep my service wording",
  );
  assert.equal(
    ui.getByRole("button", { name: "Save version 2" }).disabled,
    true,
  );
  fireEvent.click(
    ui.getByRole("button", { name: "Load the latest saved template" }),
  );
  assert.equal(ui.getByLabelText("Service name").value, "Floor plan");
  assert.equal(
    ui.getByRole("button", { name: "Save version 3" }).disabled,
    false,
  );
});
test("a verified template save followed by a failed refresh retains its original recovery operation", async (t) => {
  t.after(cleanup);
  const base = providerAPI(fixture()),
    calls = [];
  let reads = 0,
    refreshFailure = true;
  const ui = render(
    <Portal
      api={async (path, body) => {
        if (path === "provider/jobs") {
          reads++;
          if (reads > 1 && refreshFailure)
            throw new Error("Synthetic read interruption");
        }
        if (path === "provider/template") {
          calls.push(body);
          return { complete: true };
        }
        return base(path);
      }}
    />,
  );
  await ui.findByRole("heading", { name: "Invite a client" });
  fireEvent.click(ui.getByText("Services & intake templates"));
  fireEvent.change(ui.getByLabelText("Service name"), {
    target: { value: "Capture" },
  });
  fireEvent.click(ui.getByRole("button", { name: "Save service template" }));
  await ui.findByRole("alert");
  assert.equal(
    ui.queryByText(/Service template version 1 saved and verified/),
    null,
  );
  refreshFailure = false;
  fireEvent.click(ui.getByRole("button", { name: "Retry original request" }));
  await waitFor(() => assert.equal(calls.length, 2));
  assert.deepEqual(calls[1], calls[0]);
});
test("paused coordination explains the workflow without presenting sign-in as a fix", async () => {
  const ui = render(
    <Portal
      api={async () => {
        throw accessError(
          503,
          "Client coordination is awaiting activation.",
          true,
        );
      }}
    />,
  );
  await ui.findByRole("heading", {
    name: "Client coordination is unavailable",
  });
  assert.equal(ui.queryByRole("link", { name: "Sign in with Google" }), null);
  assert.ok(ui.getByText(/Signing in with Google does not activate/));
  assert.ok(ui.getByRole("button", { name: "Check availability again" }));
  assert.ok(ui.getByText(/Build the work order/));
  cleanup();
});
test("an available service distinguishes sign-in from a missing Core purchase", async () => {
  for (const status of [401, 403]) {
    const ui = render(
      <Portal
        api={async () => {
          throw accessError(
            status,
            status === 401
              ? "Sign in with Google."
              : "StreamLion Core purchase required.",
          );
        }}
      />,
    );
    await ui.findByRole("heading", {
      name:
        status === 401
          ? "Sign in to manage client requests"
          : "StreamLion Core is required",
    });
    assert.equal(
      Boolean(ui.queryByRole("link", { name: "Sign in with Google" })),
      status === 401,
    );
    if (status === 401)
      assert.match(
        ui
          .getByRole("link", { name: "Sign in with Google" })
          .getAttribute("href"),
        /returnTo=/,
      );
    cleanup();
  }
});
test("checking availability recovers from a paused service without a new sign-in", async () => {
  let paused = true;
  const job = fixture();
  const ready = providerAPI(job);
  const ui = render(
    <Portal
      api={async (path) => {
        if (paused) throw accessError(503, "Paused", true);
        return ready(path);
      }}
    />,
  );
  await ui.findByRole("button", { name: "Check availability again" });
  paused = false;
  fireEvent.click(ui.getByRole("button", { name: "Check availability again" }));
  await ui.findByRole("heading", { name: "Invite a client" });
  assert.equal(
    ui.queryByRole("heading", { name: "Client coordination is unavailable" }),
    null,
  );
  cleanup();
});
test("provider has a copyable job-specific link that contains no verification credential", async () => {
  const job = fixture();
  let copied;
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text) => {
        copied = text;
      },
    },
  });
  const ui = render(<Portal api={providerAPI(job)} />);
  await ui.findByRole("heading", { name: "Invite a client" });
  fireEvent.click(ui.getByRole("button", { name: /Office.*Brief agreed/ }));
  const link = await ui.findByLabelText("Private project link");
  assert.equal(link.value, "https://app.example/api/client-portal?job=job-a");
  fireEvent.click(ui.getByRole("button", { name: "Copy client link" }));
  await ui.findByText("Project link copied.");
  assert.equal(copied, link.value);
  assert.equal(new URL(copied).hash, "");
  cleanup();
});
test("an exhausted email allowance explains resumption and disables invites while the shared brief remains usable", async (t) => {
  t.after(cleanup);
  const job = fixture(),
    base = providerAPI(job),
    retryAt = Date.UTC(2026, 9, 9);
  const ui = render(
    <Portal
      api={async (path) => {
        const result = await base(path);
        return path === "provider/status"
          ? {
              ...result,
              delivery: { email: false, reason: "daily_limit", retryAt },
            }
          : result;
      }}
    />,
  );
  await ui.findByText(/Email send limit reached/);
  fireEvent.click(
    await ui.findByRole("button", { name: "Start another invitation" }),
  );
  fireEvent.change(ui.getByLabelText("Project name"), {
    target: { value: "New request" },
  });
  fireEvent.change(ui.getByLabelText("Client email"), {
    target: { value: "client@example.com" },
  });
  assert.equal(
    ui.getByRole("button", { name: "Create request & invite" }).disabled,
    true,
  );
  fireEvent.click(ui.getByRole("button", { name: /Office.*Brief agreed/ }));
  await ui.findByLabelText("Private project link");
  fireEvent.click(ui.getByRole("button", { name: "Progress", exact: true }));
  assert.equal(
    ui.getByRole("button", { name: "Send a fresh client sign-in link" })
      .disabled,
    true,
  );
  fireEvent.click(ui.getByRole("button", { name: "Brief", exact: true }));
  assert.equal(
    within(ui.getByRole("region", { name: "Work order" })).getByLabelText(
      /Scope of work/,
    ).disabled,
    false,
  );
});
test("public requests offer email sign-in only after the prospect verifies, preserving private invitation recovery", async (t) => {
  t.after(cleanup);
  for (const email of ["", "unverified@example.com"]) {
    const job = fixture();
    job.source = "public-form";
    job.emailVerified = false;
    job.fields.requesterEmail = email;
    job.accepted.requesterEmail = email;
    const ui = render(<Portal api={providerAPI(job)} />);
    fireEvent.click(
      await ui.findByRole("button", { name: /Office.*Brief agreed/ }),
    );
    assert.equal(ui.queryByLabelText("Private project link"), null);
    assert.ok(ui.getByText(/prospect received a private status link/));
    fireEvent.click(ui.getByRole("button", { name: "Progress", exact: true }));
    assert.equal(
      ui.queryByRole("button", { name: "Send a fresh client sign-in link" }),
      null,
    );
    cleanup();
  }
  const job = fixture();
  job.source = "public-form";
  job.emailVerified = true;
  const ui = render(<Portal api={providerAPI(job)} />);
  fireEvent.click(
    await ui.findByRole("button", { name: /Office.*Brief agreed/ }),
  );
  assert.ok(ui.getByLabelText("Private project link"));
  fireEvent.click(ui.getByRole("button", { name: "Progress", exact: true }));
  assert.equal(
    ui.getByRole("button", { name: "Send a fresh client sign-in link" })
      .disabled,
    false,
  );
});
test("client can supply all original reference and document links while provider-only fields stay private", async () => {
  const job = fixture();
  const ui = render(
    <Portal
      client
      api={async () => ({ job: clientView(job), brand: "Provider" })}
    />,
  );
  await ui.findByRole("heading", { name: "Office" });
  fireEvent.click(ui.getByRole("button", { name: "Documents" }));
  for (const key of [
    "reference2Name",
    "reference2Url",
    "document1Name",
    "document1Url",
    "document2Name",
    "document2Url",
  ])
    assert.ok(CLIENT_FIELDS.has(key));
  assert.ok(ui.getByLabelText("Reference 2 link"));
  assert.ok(ui.getByLabelText("Document 1 link"));
  assert.ok(ui.getByLabelText("Document 2 link"));
  assert.equal(ui.queryByLabelText("Amount received"), null);
  const updated = reduceClientJob(
    job,
    {
      action: "propose",
      expectedRevision: job.revision,
      fields: { document2Url: "https://example.com/reference.pdf" },
    },
    { role: "client" },
    Date.now(),
  );
  assert.equal(
    updated.proposal.fields.document2Url,
    "https://example.com/reference.pdf",
  );
  cleanup();
});
function fixture() {
  let job = newClientJob({
    id: "job-a",
    provider: "a",
    clientEmail: "client@example.com",
    title: "Office",
    now: 1,
  });
  for (const [action, role, extra] of [
    [
      "edit",
      "client",
      {
        fields: {
          address: "1 Main",
          scope: "Whole office",
          deliverables: "Tour",
          accessInstructions: "Meet owner",
        },
      },
    ],
    ["submit", "client", {}],
    ["approve", "client", {}],
    ["approve", "provider", {}],
    ["activate", "system", {}],
  ])
    job = reduceClientJob(
      job,
      { action, expectedRevision: job.revision, ...extra },
      { role },
      job.revision + 2,
    );
  return job;
}
test("client proposes changes and retains the same operation after an interrupted save", async () => {
  const job = fixture(),
    calls = [];
  const api = async (path, body) => {
    if (path === "client/job")
      return { job: clientView(job), brand: "Provider" };
    calls.push({ path, body });
    throw new Error("Synthetic interruption");
  };
  const ui = render(<Portal client api={api} />);
  await ui.findByRole("heading", { name: "Office" });
  assert.equal(ui.queryByLabelText("Amount received"), null);
  fireEvent.change(ui.getByRole("textbox", { name: /Scope of work/ }), {
    target: { value: "Only lobby" },
  });
  fireEvent.click(ui.getByRole("button", { name: "Propose these changes" }));
  await ui.findByRole("alert");
  assert.equal(
    ui.getByRole("textbox", { name: /Scope of work/ }).value,
    "Only lobby",
  );
  assert.equal(calls[0].body.command.action, "propose");
  fireEvent.click(ui.getByRole("button", { name: "Retry original request" }));
  await ui.findByRole("alert");
  assert.equal(calls[1].body.operation, calls[0].body.operation);
  cleanup();
});
test("closed client brief is read-only and payment status identifies its source", async () => {
  let job = fixture();
  job = reduceClientJob(
    job,
    { action: "progress", state: "delivered", expectedRevision: job.revision },
    { role: "provider" },
    7,
  );
  job = reduceClientJob(
    job,
    {
      action: "close",
      reason: "Approved by phone",
      expectedRevision: job.revision,
    },
    { role: "provider" },
    8,
  );
  const ui = render(
    <Portal
      client
      api={async () => ({ job: clientView(job), brand: "Provider" })}
    />,
  );
  await ui.findByRole("heading", { name: "Office" });
  assert.equal(
    ui.getByRole("textbox", { name: /Scope of work/ }).disabled,
    true,
  );
  assert.equal(
    ui.queryByRole("button", { name: "Save current information" }),
    null,
  );
  fireEvent.click(ui.getByRole("button", { name: "Progress" }));
  await ui.findByText("Payment receipt has not been confirmed.");
  assert.ok(ui.getByText(/Bank settlement is not connected/));
  cleanup();
});
test("client wording survives reopening and a newer shared revision without being silently submitted", async (t) => {
  t.after(cleanup);
  window.localStorage.clear();
  let job = fixture(),
    commands = 0;
  const api = async (path) => {
    if (path === "client/job")
      return { job: clientView(job), brand: "Provider" };
    if (path === "client/notifications") return { enabled: false, devices: [] };
    commands++;
    throw new Error("Unexpected mutation");
  };
  let ui = render(<Portal client api={api} />);
  await ui.findByRole("heading", { name: "Office" });
  fireEvent.change(ui.getByRole("textbox", { name: /Scope of work/ }), {
    target: { value: "Exact draft 6 7/16 inches" },
  });
  await ui.findByText(/Draft saved on this device/);
  cleanup();
  ui = render(<Portal client api={api} />);
  await ui.findByRole("heading", { name: "Office" });
  await ui.findByText(/Draft saved on this device/);
  assert.equal(
    ui.getByRole("textbox", { name: /Scope of work/ }).value,
    "Exact draft 6 7/16 inches",
  );
  assert.equal(ui.queryByText(/A newer brief arrived/), null);
  cleanup();
  job = {
    ...job,
    revision: job.revision + 1,
    fields: {
      ...job.fields,
      title: "Updated office",
      scope: "Latest agreed scope",
    },
  };
  ui = render(<Portal client api={api} />);
  await ui.findByRole("heading", { name: "Updated office" });
  assert.equal(
    ui.getByRole("textbox", { name: /Scope of work/ }).value,
    "Exact draft 6 7/16 inches",
  );
  await ui.findByText(/A newer brief arrived/);
  assert.equal(commands, 0);
  fireEvent.click(
    ui.getByRole("button", {
      name: "Use latest brief and discard my unsaved edit",
    }),
  );
  assert.equal(
    ui.getByRole("textbox", { name: /Scope of work/ }).value,
    "Latest agreed scope",
  );
  assert.equal(
    window.localStorage.getItem(
      coordinationDraftKey("client", "client", job.id),
    ),
    null,
  );
});
test("client sign-out waits for server acknowledgement and then clears its local drafts", async (t) => {
  t.after(cleanup);
  window.localStorage.clear();
  const job = fixture();
  let unavailable = true;
  const api = async (path) => {
    if (path === "client/job")
      return { job: clientView(job), brand: "Provider" };
    if (path === "client/notifications") return { enabled: false, devices: [] };
    if (path === "client/logout") {
      if (unavailable) throw new Error("Sign-out could not reach the server.");
      return { signedOut: true };
    }
    throw new Error("Unexpected fixture request");
  };
  const ui = render(<Portal client api={api} />);
  await ui.findByRole("heading", { name: "Office" });
  fireEvent.change(ui.getByRole("textbox", { name: /Scope of work/ }), {
    target: { value: "Private unsaved wording" },
  });
  await ui.findByText(/Draft saved on this device/);
  fireEvent.click(ui.getByRole("button", { name: "Sign out" }));
  await ui.findByRole("alert");
  assert.equal(
    ui.getByRole("textbox", { name: /Scope of work/ }).value,
    "Private unsaved wording",
  );
  assert.ok(
    window.localStorage.getItem(
      coordinationDraftKey("client", "client", job.id),
    ),
  );
  unavailable = false;
  fireEvent.click(ui.getByRole("button", { name: "Sign out" }));
  await ui.findByRole("heading", { name: "Your capture project" });
  assert.equal(ui.queryByLabelText(/Scope of work/), null);
  assert.equal(
    window.localStorage.getItem(
      coordinationDraftKey("client", "client", job.id),
    ),
    null,
  );
});
test("unavailable device storage keeps the form usable and warns before the client leaves", async (t) => {
  t.after(cleanup);
  const original = Object.getOwnPropertyDescriptor(window, "localStorage");
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    get() {
      throw new Error("Device storage denied");
    },
  });
  t.after(() => Object.defineProperty(window, "localStorage", original));
  const job = fixture();
  const ui = render(
    <Portal
      client
      api={async (path) =>
        path === "client/notifications"
          ? { enabled: false, devices: [] }
          : { job: clientView(job), brand: "Provider" }
      }
    />,
  );
  await ui.findByRole("heading", { name: "Office" });
  fireEvent.change(ui.getByRole("textbox", { name: /Scope of work/ }), {
    target: { value: "Keep my wording" },
  });
  await ui.findByText(/Device storage is unavailable/);
  assert.equal(
    ui.getByRole("textbox", { name: /Scope of work/ }).value,
    "Keep my wording",
  );
  assert.equal(
    ui.getByRole("button", { name: "Propose these changes" }).disabled,
    false,
  );
});
test("opening another project link never displays the existing client's different brief", async (t) => {
  t.after(cleanup);
  t.after(() => window.history.replaceState(null, "", "/client/?job=job-a"));
  window.history.replaceState(null, "", "/client/?job=job-b");
  const job = fixture();
  const ui = render(
    <Portal
      client
      api={async () => ({ job: clientView(job), brand: "Private provider" })}
    />,
  );
  await ui.findByRole("heading", { name: "Open your project" });
  assert.ok(ui.getByText(/session belongs to a different project/));
  assert.equal(ui.queryByRole("heading", { name: "Office" }), null);
  assert.equal(ui.queryByText("Private provider"), null);
  assert.equal(ui.queryByRole("button", { name: "Sign out" }), null);
  assert.equal(ui.queryByRole("button", { name: "Files" }), null);
});
test("an app update cannot discard a private link before verification is acknowledged", async (t) => {
  t.after(cleanup);
  t.after(() => window.history.replaceState(null, "", "/client/?job=job-a"));
  const token = "A".repeat(43),
    job = fixture(),
    calls = [];
  let updates = 0,
    releaseVerification;
  offerUpdate(() => updates++);
  window.history.replaceState(null, "", "/client/?job=job-a#verify=" + token);
  const ui = render(
    <Portal
      client
      api={async (path, body) => {
        calls.push({ path, body });
        if (path === "client/verify") {
          assert.equal(body.token, token);
          return await new Promise((resolve) => {
            releaseVerification = resolve;
          });
        }
        if (path === "client/job")
          return { job: clientView(job), brand: "Provider" };
        if (path === "client/notifications")
          return { enabled: false, devices: [] };
        throw new Error("Unexpected fixture request: " + path);
      }}
    />,
  );
  const verify = await ui.findByRole("button", {
    name: "Verify and open project",
  });
  assert.equal(window.location.hash, "");
  assert.equal(calls.length, 0);
  assert.equal(
    ui.getByRole("button", { name: "Update StreamLion" }).disabled,
    true,
  );
  fireEvent.click(ui.getByRole("button", { name: "Update StreamLion" }));
  assert.equal(updates, 0);
  fireEvent.click(verify);
  await waitFor(() => assert.equal(typeof releaseVerification, "function"));
  assert.equal(
    ui.getByRole("button", { name: "Update StreamLion" }).disabled,
    true,
  );
  releaseVerification({ verified: true });
  await ui.findByRole("heading", { name: "Office" });
  await waitFor(() =>
    assert.equal(
      ui.getByRole("button", { name: "Update StreamLion" }).disabled,
      false,
    ),
  );
  fireEvent.click(ui.getByRole("button", { name: "Update StreamLion" }));
  assert.equal(updates, 1);
});
test("verification acknowledgement unlocks updates even if initial project readback fails", async (t) => {
  t.after(cleanup);
  t.after(() => window.history.replaceState(null, "", "/client/?job=job-a"));
  window.history.replaceState(
    null,
    "",
    "/client/?job=job-a#verify=" + "B".repeat(43),
  );
  const job = fixture();
  let verifies = 0,
    readFails = true;
  offerUpdate(() => {});
  const ui = render(
    <Portal
      client
      api={async (path) => {
        if (path === "client/verify") {
          verifies++;
          return { verified: true };
        }
        if (path === "client/job") {
          if (readFails) throw accessError(500, "Temporary read failure");
          return { job: clientView(job), brand: "Provider" };
        }
        if (path === "client/notifications")
          return { enabled: false, devices: [] };
        throw new Error("Unexpected fixture request: " + path);
      }}
    />,
  );
  fireEvent.click(
    await ui.findByRole("button", { name: "Verify and open project" }),
  );
  const retry = await ui.findByRole("button", {
    name: "Check availability again",
  });
  await waitFor(() =>
    assert.equal(
      ui.getByRole("button", { name: "Update StreamLion" }).disabled,
      false,
    ),
  );
  assert.equal(
    ui.queryByRole("button", { name: "Retry original request" }),
    null,
  );
  assert.equal(
    ui.queryByRole("button", { name: "Verify and open project" }),
    null,
  );
  readFails = false;
  fireEvent.click(retry);
  await ui.findByRole("heading", { name: "Office" });
  assert.equal(verifies, 1);
});
test("an expired verification link releases the update lock and offers a new link", async (t) => {
  t.after(cleanup);
  t.after(() => window.history.replaceState(null, "", "/client/?job=job-a"));
  window.history.replaceState(
    null,
    "",
    "/client/?job=job-a#verify=" + "C".repeat(43),
  );
  offerUpdate(() => {});
  const ui = render(
    <Portal
      client
      api={async () => {
        throw accessError(401, "Invalid private link");
      }}
    />,
  );
  fireEvent.click(
    await ui.findByRole("button", { name: "Verify and open project" }),
  );
  await ui.findByRole("heading", { name: "Open your project" });
  assert.ok(ui.getByText(/expired or already used/));
  await waitFor(() =>
    assert.equal(
      ui.getByRole("button", { name: "Update StreamLion" }).disabled,
      false,
    ),
  );
  assert.equal(
    ui.queryByRole("button", { name: "Retry original request" }),
    null,
  );
  assert.ok(ui.getByRole("button", { name: "Email me a private link" }));
});
test("an unacknowledged transient verification keeps its token until authorized session recovery", async (t) => {
  t.after(cleanup);
  t.after(() => window.history.replaceState(null, "", "/client/?job=job-a"));
  window.history.replaceState(
    null,
    "",
    "/client/?job=job-a#verify=" + "D".repeat(43),
  );
  const job = fixture();
  let verifies = 0;
  offerUpdate(() => {});
  const ui = render(
    <Portal
      client
      api={async (path) => {
        if (path === "client/verify") {
          verifies++;
          throw new Error("Acknowledgement lost");
        }
        if (path === "client/job")
          return { job: clientView(job), brand: "Provider" };
        if (path === "client/notifications")
          return { enabled: false, devices: [] };
        throw new Error("Unexpected fixture request: " + path);
      }}
    />,
  );
  fireEvent.click(
    await ui.findByRole("button", { name: "Verify and open project" }),
  );
  await ui.findByText("Acknowledgement lost");
  await waitFor(() =>
    assert.equal(
      ui.getByRole("button", { name: "Retry original request" }).disabled,
      false,
    ),
  );
  assert.equal(
    ui.getByRole("button", { name: "Update StreamLion" }).disabled,
    true,
  );
  fireEvent.click(ui.getByRole("button", { name: "Review current status" }));
  await ui.findByRole("heading", { name: "Office" });
  await waitFor(() =>
    assert.equal(
      ui.getByRole("button", { name: "Update StreamLion" }).disabled,
      false,
    ),
  );
  assert.equal(verifies, 1);
  assert.equal(
    ui.queryByRole("button", { name: "Retry original request" }),
    null,
  );
});

test("share-link creation accepts unknown title/email, retains contact identity and waits for the prospect instead of opening an empty editor", async (t) => {
  t.after(cleanup);
  let jobs = [],
    links = [],
    call;
  const ui = render(
    <Portal
      api={async (path, body) => {
        if (path === "provider/status")
          return {
            connected: true,
            subject: "a",
            shareLinks: true,
            wallet: { available: 7500000 },
            projectMicros: 3000000,
            delivery: { email: false },
          };
        if (path === "provider/jobs")
          return { jobs, links, pending: [], archives: [] };
        if (path === "provider/notifications")
          return { enabled: false, devices: [] };
        if (path === "provider/create") {
          call = body;
          const job = newClientJob({
            id: "job-new-link",
            provider: "a",
            clientEmail: body.email,
            title: body.title,
            contactName: body.contactName,
            companyName: body.companyName,
            prospect: true,
            now: 1,
          });
          jobs = [job];
          links = [
            {
              jobId: job.id,
              url:
                "https://app.example/api/client-portal?job=" +
                job.id +
                "#invite=" +
                "S".repeat(43),
              openedAt: null,
              claimedAt: null,
              expiresAt: Date.now() + 86400000,
            },
          ];
          return { jobId: job.id, url: links[0].url, shareLink: true };
        }
        throw new Error("Unexpected fixture " + path);
      }}
    />,
  );
  await ui.findByRole("button", { name: "Create request link" });
  assert.equal(ui.getByLabelText("Project name").required, false);
  assert.equal(ui.getByLabelText("Client email").required, false);
  fireEvent.change(ui.getByLabelText("Contact name · optional"), {
    target: { value: "Initial contact" },
  });
  fireEvent.change(ui.getByLabelText("Company · optional"), {
    target: { value: "Initial company" },
  });
  fireEvent.click(ui.getByRole("button", { name: "Create request link" }));
  await ui.findByLabelText("Trackable intake link");
  assert.equal(call.email, "");
  assert.equal(call.title, "");
  assert.equal(call.shareLink, true);
  assert.equal(
    ui.getByLabelText("Contact name · optional").value,
    "Initial contact",
  );
  assert.ok(ui.getByText("Waiting for first form open"));
  assert.equal(
    ui.queryByRole("button", { name: "Save current information" }),
    null,
  );
  fireEvent.click(ui.getByRole("button", { name: "Show QR code" }));
  assert.ok(
    ui.getByRole("img", { name: "QR code for this client invitation" }),
  );
  const svg = ui.getByRole("img", {
    name: "QR code for this client invitation",
  });
  const moduleCount = Number(svg.getAttribute("viewBox").split(" ")[2]),
    scale = 4,
    width = moduleCount * scale;
  const pixels = new Uint8ClampedArray(width * width * 4).fill(255);
  for (const match of svg
    .querySelector("path")
    .getAttribute("d")
    .matchAll(/M(\d+) (\d+)h1v1h-1z/g)) {
    const x = Number(match[1]) * scale,
      y = Number(match[2]) * scale;
    for (let dy = 0; dy < scale; dy++)
      for (let dx = 0; dx < scale; dx++) {
        const offset = ((y + dy) * width + x + dx) * 4;
        pixels[offset] = pixels[offset + 1] = pixels[offset + 2] = 0;
      }
  }
  assert.equal(jsQR(pixels, width, width).data, links[0].url);
  const inviteCard = ui
    .getByRole("heading", { name: "Invite a client" })
    .closest("section");
  const setup = ui.getByText("How client requests work").closest("details");
  assert.ok(
    inviteCard.compareDocumentPosition(setup) &
      window.Node.DOCUMENT_POSITION_FOLLOWING,
  );
  fireEvent.click(
    await ui.findByRole("button", { name: "Start another invitation" }),
  );
  assert.equal(ui.getByLabelText("Contact name · optional").value, "");
  assert.ok(ui.getByRole("button", { name: "Create request link" }));
});
test("prospect estimator sends the original work-order wording for verification without asserting an agreement", async (t) => {
  t.after(cleanup);
  const { default: Prospect } = await import("./ProspectIntake.jsx");
  const { TM_CAPTURE_PRESET } = await import("./intake-templates.js");
  let call;
  const ui = render(
    <Prospect
      descriptor={{ brand: "Synthetic provider", intake: TM_CAPTURE_PRESET }}
      token={"S".repeat(43)}
      api={async (path, body) => {
        call = { path, body };
        return { message: "Check your synthetic inbox." };
      }}
    />,
  );
  fireEvent.change(ui.getByLabelText("Approximate square footage"), {
    target: { value: "5000" },
  });
  fireEvent.click(ui.getByLabelText("Add Creative Direction · 6 hours / $900"));
  assert.ok(ui.getByText("Estimated total: $1,650.00"));
  fireEvent.change(ui.getByLabelText(/Requested by/), {
    target: { value: "Synthetic client" },
  });
  fireEvent.change(ui.getByLabelText(/Street address/), {
    target: { value: "Synthetic site" },
  });
  fireEvent.change(ui.getByRole("textbox", { name: /Scope of work/ }), {
    target: { value: "Capture lobby. Exact 12 7/16 in." },
  });
  fireEvent.change(ui.getByLabelText("Email for confirmation"), {
    target: { value: "synthetic@example.com" },
  });
  fireEvent.click(
    ui.getByRole("button", { name: "Send request for email verification" }),
  );
  await ui.findByText("Check your synthetic inbox.");
  assert.equal(call.path, "prospect/request");
  assert.equal(call.body.fields.title, undefined);
  assert.equal(call.body.fields.scope, "Capture lobby. Exact 12 7/16 in.");
  assert.equal(call.body.fields.paidAmount, undefined);
});

test("provider defaults to a reusable public form without prospect email and persists verification preferences", async (t) => {
  t.after(cleanup);
  let forms = [],
    call;
  const ui = render(
    <Portal
      api={async (path, body) => {
        if (path === "provider/status")
          return {
            enabled: true,
            connected: true,
            subject: "a",
            wallet: { available: 7500000 },
            projectMicros: 3000000,
            delivery: { email: false },
            shareLinks: true,
            publicForms: true,
          };
        if (path === "provider/jobs")
          return {
            jobs: [],
            forms,
            links: [],
            pending: [],
            templates: [],
            activity: [],
          };
        if (path === "provider/create") {
          call = body;
          const form = {
            id: "form-public",
            active: true,
            verificationRequired: body.verificationRequired,
            url: "https://app.example/api/client-portal#form=" + "P".repeat(43),
          };
          forms = [form];
          return { form };
        }
        if (path === "provider/form") {
          forms = forms.map((f) => ({
            ...f,
            active: body.active,
            verificationRequired: body.verificationRequired,
          }));
          return { updated: true };
        }
        return { enabled: false, devices: [] };
      }}
    />,
  );
  const create = await ui.findByRole("button", {
    name: "Create public form link",
  });
  assert.equal(ui.queryByLabelText("Client email"), null);
  assert.equal(ui.queryByLabelText("Project name"), null);
  assert.equal(create.disabled, false);
  assert.equal(
    ui.getByLabelText("Require email confirmation before submission").checked,
    false,
  );
  fireEvent.click(create);
  await ui.findByText(/Public form ready/);
  assert.equal(call.email, "");
  assert.equal(call.publicForm, true);
  assert.equal(call.verificationRequired, false);
  const controls = ui.getAllByRole("textbox").filter((n) => n.readOnly);
  assert.ok(controls.some((n) => n.value.includes("#form=")));
  assert.equal(ui.queryByText(/Draft request/), null);
  fireEvent.click(ui.getByLabelText("Require email confirmation"));
  await waitFor(() =>
    assert.equal(ui.getByLabelText("Require email confirmation").checked, true),
  );
});
test("public link opens directly to the form and accepts a request without email or login, retaining a private receipt link", async (t) => {
  t.after(cleanup);
  window.history.replaceState(
    null,
    "",
    "/api/client-portal#form=" + "P".repeat(43),
  );
  let calls = [];
  const { TM_CAPTURE_PRESET } = await import("./intake-templates.js");
  const ui = render(
    <Portal
      client
      api={async (path, body) => {
        calls.push({ path, body });
        if (path === "public/open")
          return {
            brand: "Synthetic provider",
            intake: TM_CAPTURE_PRESET,
            reusable: true,
            verificationRequired: false,
            visit: "sealed-visit",
          };
        if (path === "public/submit")
          return {
            jobId: "job-public",
            url:
              "https://app.example/api/client-portal?job=job-public#access=" +
              body.accessToken,
            expiresAt: Date.now() + 30 * 86400000,
            message: "Request submitted.",
          };
        throw new Error("Unexpected email gate " + path);
      }}
    />,
  );
  await ui.findByRole("heading", { name: "Estimate & work-order request" });
  assert.equal(
    ui.getByLabelText("Email · optional for replies").required,
    false,
  );
  fireEvent.change(ui.getByLabelText("Approximate square footage"), {
    target: { value: "5000" },
  });
  assert.ok(ui.getByText("Estimated total: $750.00"));
  fireEvent.change(ui.getByLabelText(/Requested by/), {
    target: { value: "Synthetic prospect" },
  });
  fireEvent.change(ui.getByLabelText(/Street address/), {
    target: { value: "Synthetic site" },
  });
  fireEvent.change(ui.getByRole("textbox", { name: /Scope of work/ }), {
    target: { value: "Capture lobby. Exact 12 7/16 in." },
  });
  fireEvent.click(
    ui.getByRole("button", { name: "Submit work-order request" }),
  );
  await ui.findByText("Request submitted.");
  const request = calls.find((c) => c.path === "public/submit");
  assert.equal(request.body.email, "");
  assert.equal(request.body.fields.title, undefined);
  assert.equal(request.body.fields.scope, "Capture lobby. Exact 12 7/16 in.");
  assert.ok(request.body.accessToken);
  assert.ok(request.body.operation);
  assert.match(
    ui.getByRole("link", { name: "Open request status" }).href,
    /#access=/,
  );
  assert.equal(
    calls.some((c) => c.path.startsWith("client/")),
    false,
  );
});
test("public intake opt-in verification requires an email at submission while leaving the estimate and form open", async (t) => {
  t.after(cleanup);
  const { default: Prospect } = await import("./ProspectIntake.jsx");
  const ui = render(
    <Prospect
      token={"P".repeat(43)}
      descriptor={{
        brand: "Synthetic provider",
        reusable: true,
        verificationRequired: true,
      }}
      api={async () => ({ message: "Check your email." })}
    />,
  );
  assert.equal(ui.getByLabelText("Email for confirmation").required, true);
  assert.ok(ui.getByRole("heading", { name: "Estimate & work-order request" }));
  assert.ok(
    ui.getByRole("button", { name: "Send request for email verification" }),
  );
});
test("public verification receipt offers recovery for the same request and preserves the entered answers", async (t) => {
  t.after(cleanup);
  const { default: Prospect } = await import("./ProspectIntake.jsx");
  let submitted = 0;
  const ui = render(
    <Prospect
      token={"P".repeat(43)}
      descriptor={{
        brand: "Provider",
        reusable: true,
        verificationRequired: true,
      }}
      api={async () => {
        submitted++;
        return {
          verificationRequired: true,
          jobId: "job-public-saved",
          verificationUrl:
            "https://app.example/api/client-portal?job=job-public-saved",
          message: "Check your email.",
        };
      }}
    />,
  );
  for (const [label, value] of [
    [/Requested by/, "Client"],
    [/Street address/, "QA site"],
    [/Scope of work/, "Preserve exact 12 7/16 in."],
    [/Email for confirmation/, "client@example.com"],
  ])
    fireEvent.change(ui.getByLabelText(label), { target: { value } });
  fireEvent.click(
    ui.getByRole("button", { name: "Send request for email verification" }),
  );
  const link = await ui.findByRole("link", {
    name: "Recover this request / resend confirmation",
  });
  assert.equal(
    link.href,
    "https://app.example/api/client-portal?job=job-public-saved",
  );
  assert.equal(
    ui.getByLabelText(/Scope of work/).value,
    "Preserve exact 12 7/16 in.",
  );
  assert.equal(
    ui.getByRole("button", { name: "Send request for email verification" })
      .disabled,
    true,
  );
  assert.equal(submitted, 1);
  assert.equal(ui.queryByRole("link", { name: "Open request status" }), null);
});
test("declined request status shows the provider response and expiration to the client", async (t) => {
  t.after(cleanup);
  const job = newClientJob({
    id: "job-a",
    provider: "a",
    clientEmail: "",
    title: "",
    prospect: true,
    now: Date.now(),
  });
  job.source = "public-form";
  job.state = "declined";
  job.closedAt = Date.now();
  job.archiveAt = Date.now() + 30 * 86400000;
  job.declineMessage = "Unavailable on this date";
  const ui = render(
    <Portal
      client
      api={async (path) =>
        path === "client/job"
          ? { job: clientView(job), brand: "Synthetic provider", activity: [] }
          : { enabled: false, devices: [] }
      }
    />,
  );
  await ui.findByText("Request declined.");
  assert.ok(ui.getByText(/Unavailable on this date/));
  assert.ok(ui.getByText(/This page expires/));
  assert.equal(
    ui.queryByRole("button", { name: "Submit current request" }),
    null,
  );
});
test("clients see the provider's phone and service area with the business name", async (t) => {
  t.after(cleanup);
  const job = fixture();
  const ui = render(
    <Portal
      client
      api={async () => ({
        job: clientView(job),
        brand: "Harbor Spatial",
        branding: {
          name: "Harbor Spatial",
          website: "",
          logo: "",
          shape: "rounded",
          phone: "(503) 555-0100",
          area: "Portland, OR",
        },
      })}
    />,
  );
  await ui.findByRole("heading", { name: "Office" });
  const card = ui.getByText("Harbor Spatial", {
    selector: "strong",
  }).parentElement;
  assert.equal(
    within(card)
      .getByRole("link", { name: "(503) 555-0100" })
      .getAttribute("href"),
    "tel:5035550100",
  );
  assert(within(card).getByText("Portland, OR"));
});
test("pricing set per client asks on each share link whether that client may propose a budget", async (t) => {
  t.after(cleanup);
  const calls = [];
  const perClient = {
    ...blankPricing(),
    method: "area",
    allowBudget: false,
    budgetPerClient: true,
  };
  const status = (profiles) => ({
    connected: true,
    subject: "a",
    shareLinks: true,
    wallet: { available: 7500000 },
    projectMicros: 3000000,
    delivery: { email: false },
    pricingProfiles: profiles,
  });
  let profiles = [
    { id: "default", name: "Default", version: 1, config: perClient },
  ];
  const ui = render(
    <Portal
      api={async (path, body) => {
        if (path === "provider/status") return status(profiles);
        if (path === "provider/jobs")
          return { jobs: [], links: [], pending: [], archives: [] };
        if (path === "provider/notifications")
          return { enabled: false, devices: [] };
        if (path === "provider/create") {
          calls.push(body);
          throw new Error("Stop after capturing the request");
        }
        throw new Error("Unexpected fixture " + path);
      }}
    />,
  );
  const toggle = await ui.findByLabelText(
    "Let this client propose their own budget",
  );
  assert.equal(toggle.checked, false, "starts from the profile's setting");
  fireEvent.click(toggle);
  fireEvent.click(ui.getByRole("button", { name: "Create request link" }));
  await waitFor(() => assert.equal(calls.length, 1));
  assert.equal(calls[0].clientBudget, true);
  cleanup();
  profiles = [
    {
      id: "default",
      name: "Default",
      version: 1,
      config: { ...blankPricing(), allowBudget: true },
    },
  ];
  const fixed = render(
    <Portal
      api={async (path) => {
        if (path === "provider/status") return status(profiles);
        if (path === "provider/jobs")
          return { jobs: [], links: [], pending: [], archives: [] };
        if (path === "provider/notifications")
          return { enabled: false, devices: [] };
        throw new Error("Unexpected fixture " + path);
      }}
    />,
  );
  await fixed.findByRole("button", { name: "Create request link" });
  assert.equal(
    fixed.queryByLabelText("Let this client propose their own budget"),
    null,
  );
});
test("providers can allow several answers and show a question when an answer includes a choice", async (t) => {
  t.after(cleanup);
  const saved = [];
  const ui = render(
    <TemplateSettings
      templates={[]}
      busy={false}
      save={async (body) => {
        saved.push(body);
        return { complete: true };
      }}
    />,
  );
  fireEvent.click(ui.getByText("Services & intake templates"));
  fireEvent.change(ui.getByLabelText("Service name"), {
    target: { value: "Packages" },
  });
  fireEvent.click(ui.getByRole("button", { name: "Add service question" }));
  const first = ui.getByRole("group", { name: "Question 1" });
  fireEvent.change(within(first).getByLabelText("Work-order field"), {
    target: { value: "deliverables" },
  });
  const choices = within(first).getByLabelText(/Answer choices/);
  fireEvent.change(choices, { target: { value: "3D tour\nFloor plan" } });
  fireEvent.blur(choices);
  fireEvent.click(
    within(first).getByRole("checkbox", {
      name: "Clients can choose more than one",
    }),
  );
  fireEvent.click(ui.getByRole("button", { name: "Add service question" }));
  const second = ui.getByRole("group", { name: "Question 2" });
  fireEvent.change(within(second).getByLabelText("Work-order field"), {
    target: { value: "exclusions" },
  });
  fireEvent.change(within(second).getByLabelText("Show this question"), {
    target: { value: "deliverables" },
  });
  fireEvent.change(within(second).getByLabelText("Condition"), {
    target: { value: "contains" },
  });
  fireEvent.change(within(second).getByLabelText("Comparison value"), {
    target: { value: "Floor plan" },
  });
  fireEvent.click(ui.getByRole("button", { name: "Save service template" }));
  await waitFor(() => assert.equal(saved.length, 1));
  const [one, two] = saved[0].config.questions;
  assert.equal(one.multiple, true);
  assert.deepEqual(one.options, ["3D tour", "Floor plan"]);
  assert.deepEqual(two.when, {
    field: "deliverables",
    op: "contains",
    value: "Floor plan",
  });
});
