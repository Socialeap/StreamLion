import "fake-indexeddb/auto";
import { enterWorkspace, navigateWorkspace } from "./test-workspace.js";
import React from "react";
import { JSDOM } from "jsdom";
import test from "node:test";
import assert from "node:assert/strict";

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
dom.window.scrollTo = () => {};

const { render, fireEvent, waitFor, cleanup, act, within } =
  await import("@testing-library/react");
const { default: App } = await import("./App.jsx");
const { loadWorkspace, saveWorkspace } = await import("./storage.js");
const { makeRevision, rowFor, PROJECT_HEADERS, NOTE_HEADERS } =
  await import("./workbook.js");
const { applyProjectTemplate, projectTemplateById } =
  await import("./project-templates.js");
const { offerUpdate } = await import("./updates.js");
const originalFetch = globalThis.fetch;
globalThis.fetch = async () =>
  new Response(JSON.stringify({ enabled: false, connected: false }));

test("one photography template choice creates the client brief and both visits in a single project", async (t) => {
  const originalWorkspace = await loadWorkspace();
  t.after(async () => {
    cleanup();
    const savedWorkspace = await loadWorkspace();
    if (savedWorkspace.revision !== originalWorkspace.revision)
      await saveWorkspace({
        ...originalWorkspace,
        revision: savedWorkspace.revision + 1,
      });
  });
  localStorage.clear();
  const ui = render(<App />);
  const title = "Practice NYC retail build-out";
  const storefront = "Photograph V01 storefront exterior";
  const stage = (name) => fireEvent.click(ui.getByRole("button", { name }));
  await enterWorkspace(ui);
  await ui.findByRole("heading", { name: "Projects" });
  fireEvent.click(ui.getAllByRole("button", { name: "Create project" })[0]);
  stage("Show Construction Progress Photography template");
  stage("Use Construction Progress Photography");

  const brief = within(ui.getByRole("region", { name: "Client brief" }));
  assert.match(
    brief.getByText(/exact jobsite street address/).textContent,
    /required for agreement/,
  );
  assert.equal(
    brief
      .getByRole("link", { name: /Start a client request/ })
      .getAttribute("href"),
    "/api/client-requests?projectTemplate=construction-progress-photography-v1#coord-invite",
  );
  fireEvent.change(ui.getByLabelText("Project name"), {
    target: { value: title },
  });
  stage(/Step 3: Where is the site/);
  fireEvent.change(ui.getByLabelText("City"), {
    target: { value: "New York" },
  });
  assert.equal(ui.getByLabelText("Street address").value, "");
  stage(/Step 9: Review and save/);
  fireEvent.click(ui.getByLabelText(/I checked these details/));
  stage("Save reviewed project");
  await ui.findByRole("heading", { name: "Baseline visit checklist" });
  assert.equal(ui.queryByRole("link", { name: "Directions" }), null);
  assert.equal(ui.getByLabelText(`Status: ${storefront}`).value, "todo");

  const takePhoto = async (visit) => {
    const field = ui.getByLabelText(`Status: ${storefront}`);
    const task = within(field.closest("article"));
    fireEvent.click(
      task.getByRole("button", { name: "Add evidence for this area" }),
    );
    const photo = await ui.findByLabelText(
      visit === "Baseline" ? "Take photo" : "Choose saved photo",
    );
    assert.equal(
      ui.getByLabelText("Area").value,
      `${visit} visit · V01 storefront exterior`,
    );
    const filename = `${visit.toLowerCase()}.png`;
    const bytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jcS4AAAAASUVORK5CYII=",
      "base64",
    );
    fireEvent.change(photo, {
      target: { files: [new File([bytes], filename, { type: "image/png" })] },
    });
    const note = within(
      (await ui.findByText(`Photo: ${filename}`)).closest("article"),
    );
    await waitFor(() =>
      assert.equal(
        note.getByRole("button", { name: "Mark reviewed" }).disabled,
        false,
      ),
    );
    fireEvent.click(note.getByRole("button", { name: "Mark reviewed" }));
    await note.findByRole("button", { name: "Reviewed" });
    stage("Back to project checklist");
    stage(/On site/);
    const status = ui.getByLabelText(`Status: ${storefront}`);
    const currentTask = within(status.closest("article"));
    fireEvent.click(currentTask.getByLabelText(new RegExp(filename)));
    fireEvent.change(status, { target: { value: "done" } });
  };
  const closeOtherViews = (blocked) => {
    for (const label of [
      "Photograph V02 sales floor from the entry",
      "Photograph V03 sales floor from the rear corner",
      "Photograph V04 agreed build-out detail",
    ]) {
      const status = ui.getByLabelText(`Status: ${label}`);
      const isBlocked = blocked && label.startsWith("Photograph V04");
      fireEvent.change(status, {
        target: { value: isBlocked ? "blocked" : "not-needed" },
      });
      fireEvent.change(
        within(status.closest("article")).getByLabelText(
          "Explain why (required)",
        ),
        {
          target: {
            value: isBlocked
              ? "Access fenced off at follow-up"
              : "Outside the practice shot list",
          },
        },
      );
    }
  };

  stage(/Start site visit/);
  await takePhoto("Baseline");
  closeOtherViews(false);
  stage(/Check before leaving/);
  fireEvent.change(
    ui.getByLabelText("Baseline viewpoint notes and exceptions"),
    {
      target: { value: "V01 camera at the left jamb facing the storefront." },
    },
  );
  assert.equal(
    ui.getByRole("button", { name: "Finish baseline and prepare follow-up" })
      .disabled,
    false,
  );
  stage("Finish baseline and prepare follow-up");
  assert.ok(ui.getByRole("heading", { name: "Follow-up visit checklist" }));
  assert.equal(ui.getByLabelText(`Status: ${storefront}`).value, "todo");
  assert.equal(ui.queryByLabelText(/baseline\.png/), null);

  stage(/Start site visit/);
  await takePhoto("Follow-up");
  closeOtherViews(true);
  stage(/Check before leaving/);
  assert.ok(ui.getByText("Access fenced off at follow-up"));
  fireEvent.change(ui.getByLabelText("Visible changes and exceptions"), {
    target: { value: "New storefront trim is visible. V04 was blocked." },
  });
  fireEvent.click(ui.getByLabelText(/I reviewed the outstanding items/));
  stage("Finish follow-up and prepare handover");
  stage("Save checklist");
  await ui.findByText("Checklist saved on this device.");
  stage("Preview Construction Progress Handover");
  const report = within(await ui.findByRole("dialog"));
  assert.ok(report.getByRole("heading", { name: "Visit comparison" }));
  assert.ok(report.getByText(/V01 camera at the left jamb/));
  assert.ok(report.getByText(/New storefront trim is visible/));
  assert.ok(report.getAllByText("Access fenced off at follow-up").length > 0);
  const { jobs, notes } = await loadWorkspace();
  const project = jobs.find((job) => job.title === title);
  assert.equal(jobs.filter((job) => job.title.startsWith(title)).length, 1);
  assert.equal(project.startLocal, "");
  const plan = JSON.parse(
    notes.find(
      (note) =>
        note.jobId === project.id &&
        note.area === "StreamLion project checklist",
    ).text,
  );
  assert.equal(plan.visit, "captured");
  const photos = plan.requirements.filter((item) => item.label === storefront);
  assert.equal(photos.length, 2);
  assert.notDeepEqual(photos[0].evidence, photos[1].evidence);
});

test("a client brief survives Google reconnection and opens the intended project", async (t) => {
  t.after(cleanup);
  t.after(() => window.history.replaceState(null, "", "/"));
  t.after(() => window.sessionStorage.clear());
  window.sessionStorage.clear();
  localStorage.clear();
  localStorage.setItem("streamlion-last-project:book-pilot", "job-previous");
  window.history.replaceState(null, "", "/?page=Projects&project=job-linked");
  const revisions = [
    makeRevision(
      { title: "Previous project" },
      null,
      "job-previous",
      "reviewed",
    ),
    makeRevision(
      applyProjectTemplate(
        { title: "Agreed retail build-out" },
        projectTemplateById("construction-progress-photography-v1"),
      ),
      null,
      "job-linked",
      "reviewed",
    ),
  ];
  let connected = false;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url === "/api/purchase/status")
      return Response.json({
        enabled: true,
        required: false,
        purchased: false,
      });
    if (url === "/api/google/session")
      return Response.json({
        enabled: true,
        connected,
        subject: "pilot-provider",
        account: "provider@example.com",
        bookId: "book-pilot",
      });
    if (url.startsWith("/api/google/sheets?")) {
      const path = new URL(url, "https://app.example").searchParams.get("path");
      return Response.json(
        path.includes("batchGet")
          ? {
              valueRanges: [
                {
                  values: [
                    PROJECT_HEADERS,
                    ...revisions.map((record) =>
                      rowFor(record, PROJECT_HEADERS),
                    ),
                  ],
                },
                { values: [NOTE_HEADERS] },
              ],
            }
          : {
              sheets: ["Projects", "Observations"].map((title) => ({
                properties: { title, gridProperties: { rowCount: 20 } },
              })),
            },
      );
    }
    return Response.json({ managed: false });
  });
  const disconnected = render(<App />);
  await disconnected.findByText(
    "Connect Google to open the linked project in its workbook.",
  );
  disconnected.unmount();
  connected = true;
  window.history.replaceState(null, "", "/?google=connected");
  const ui = render(<App />);
  await ui.findByRole("heading", { name: "Agreed retail build-out" });
  assert.ok(ui.getByRole("heading", { name: "Baseline visit checklist" }));
  assert.equal(
    window.sessionStorage.getItem("streamlion-pending-project"),
    null,
  );
  assert.equal(ui.queryByRole("heading", { name: "Previous project" }), null);
});

test("saving a draft keeps its editor and updates the same project on later saves", async () => {
  localStorage.clear();
  const ui = render(<App />);
  await enterWorkspace(ui);
  await ui.findByRole("heading", { name: "Projects" });
  fireEvent.click(ui.getAllByRole("button", { name: "Create project" })[0]);
  fireEvent.click(ui.getByRole("button", { name: "Enter details myself" }));
  fireEvent.change(ui.getByLabelText("Project name"), {
    target: { value: " Nassau Street " },
  });
  fireEvent.click(
    ui.getByRole("button", { name: /Step 3: Where is the site/ }),
  );
  fireEvent.change(ui.getByLabelText("City"), {
    target: { value: "Brooklyn" },
  });
  fireEvent.click(ui.getByRole("button", { name: "Save draft on device" }));
  await ui.findByText(/Draft saved on this device/);
  assert.ok(ui.getByLabelText("City"));
  await waitFor(async () => {
    const saved = await loadWorkspace();
    assert.equal(saved.jobs.length, 1);
  });
  fireEvent.change(ui.getByLabelText("City"), {
    target: { value: "Queens" },
  });
  fireEvent.click(ui.getByRole("button", { name: "Back to projects" }));
  fireEvent.click(
    ui
      .getByRole("row", { name: /Nassau Street/ })
      .querySelector('button[title^="Edit"]'),
  );
  fireEvent.click(
    ui.getByRole("button", { name: /Step 3: Where is the site/ }),
  );
  assert.equal(ui.getByLabelText("City").value, "Queens");
  fireEvent.change(ui.getByLabelText("City"), {
    target: { value: " Queens " },
  });
  fireEvent.click(ui.getByRole("button", { name: "Save draft on device" }));
  await ui.findByText(/Draft saved on this device/);
  await waitFor(async () => {
    const saved = await loadWorkspace();
    assert.equal(saved.jobs.length, 1);
    assert.equal(saved.jobs[0].city, "Queens");
  });
  assert.ok(ui.getByLabelText("City"));
  fireEvent.change(ui.getByLabelText("City"), {
    target: { value: "Bronx" },
  });
  fireEvent.click(ui.getByRole("button", { name: "Back to projects" }));
  fireEvent.click(
    ui
      .getByRole("row", { name: /Nassau Street/ })
      .querySelector('button[title^="Edit"]'),
  );
  fireEvent.click(
    ui.getByRole("button", { name: /Step 3: Where is the site/ }),
  );
  assert.equal(ui.getByLabelText("City").value, "Bronx");
  fireEvent.click(ui.getByRole("button", { name: "Save draft on device" }));
  await waitFor(async () => {
    const saved = await loadWorkspace();
    assert.equal(saved.jobs.length, 1);
    assert.equal(saved.jobs[0].city, "Bronx");
  });
  fireEvent.click(ui.getByRole("button", { name: "Back to projects" }));
  assert.equal(
    ui
      .getByRole("row", { name: /Nassau Street/ })
      .textContent.includes("Bronx"),
    true,
  );
  cleanup();
});
test("an app update cannot reload an editor or unfinished field capture", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ enabled: false, connected: false }));
  try {
    const ui = render(<App />);
    await enterWorkspace(ui);
    await ui.findByRole("heading", { name: "Projects" });
    let applied = 0;
    await act(() =>
      offerUpdate(() => {
        applied++;
      }),
    );
    assert.equal(
      ui.getByRole("button", { name: "Update StreamLion" }).disabled,
      false,
    );
    fireEvent.click(ui.getAllByRole("button", { name: "Create project" })[0]);
    assert.equal(
      ui.getByRole("button", { name: "Update StreamLion" }).disabled,
      true,
    );
    fireEvent.click(ui.getByRole("button", { name: "Back to projects" }));
    fireEvent.click(
      ui.getByRole("button", { name: "Field notes", exact: true }),
    );
    assert.equal(
      ui.getByRole("button", { name: "Update StreamLion" }).disabled,
      true,
    );
    fireEvent.click(ui.getByRole("button", { name: "Projects", exact: true }));
    fireEvent.click(ui.getByRole("button", { name: "Update StreamLion" }));
    assert.equal(applied, 1);
    cleanup();
  } finally {
    globalThis.fetch = original;
  }
});
test("the header manual preserves an unfinished project and remains available from Ask", async (t) => {
  t.after(cleanup);
  dom.window.HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  dom.window.HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
  const ui = render(<App />);
  await enterWorkspace(ui);
  await ui.findByRole("heading", { name: "Projects" });
  fireEvent.click(ui.getAllByRole("button", { name: "Create project" })[0]);
  fireEvent.click(ui.getByRole("button", { name: "Enter details myself" }));
  fireEvent.change(ui.getByLabelText("Project name"), {
    target: { value: "Manual continuity test" },
  });
  fireEvent.click(ui.getByRole("button", { name: "Open provider manual" }));
  assert.ok(ui.getByRole("dialog"));
  fireEvent.click(ui.getByRole("button", { name: "Close provider manual" }));
  assert.equal(
    ui.getByLabelText("Project name").value,
    "Manual continuity test",
  );
  fireEvent.click(ui.getByRole("button", { name: "Back to projects" }));
  fireEvent.click(ui.getByRole("button", { name: "Ask", exact: true }));
  fireEvent.click(ui.getByRole("button", { name: "Open provider manual" }));
  assert.ok(ui.getByRole("dialog"));
  fireEvent.click(ui.getByRole("button", { name: "Close provider manual" }));
});
test("reviewed confirmed project creates a Calendar event after the project save, with an independent retry", async (t) => {
  t.after(cleanup);
  localStorage.clear();
  const project = {
    id: "calendar-fixture",
    title: "Calendar confirmation fixture",
    reviewState: "draft",
    startLocal: "2026-07-17T09:15",
    endLocal: "2026-07-17T10:45",
    timeZone: "America/New_York",
    appointmentStatus: "proposed",
  };
  const workspace = await loadWorkspace();
  await saveWorkspace({
    ...workspace,
    revision: (workspace.revision || 0) + 1,
    jobs: [...workspace.jobs.filter((job) => job.id !== project.id), project],
  });
  let attempts = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === "/api/google/session")
      return Response.json({
        enabled: true,
        connected: true,
        bookId: "",
        subject: "account",
        account: "calendar@example.com",
        calendarAvailable: true,
        calendarConnected: true,
      });
    if (url === "/api/google/calendar/event") {
      const saved = (await loadWorkspace()).jobs.find(
        (job) => job.id === project.id,
      );
      assert.equal(saved.reviewState, "reviewed");
      assert.equal(saved.appointmentStatus, "confirmed");
      assert.deepEqual(JSON.parse(options.body), {
        projectId: project.id,
        title: project.title,
        startLocal: project.startLocal,
        endLocal: project.endLocal,
        timeZone: project.timeZone,
        appointmentStatus: "confirmed",
      });
      return ++attempts === 1
        ? Response.json(
            { error: "Calendar fixture temporarily unavailable." },
            { status: 503 },
          )
        : Response.json({
            result: "created",
            link: "https://calendar.google.com/calendar/event?eid=fixture",
          });
    }
    return new Response(null, { status: 404 });
  });
  const ui = render(<App />);
  await enterWorkspace(ui);
  await navigateWorkspace(ui, "Projects");
  const edit = async () => {
    const row = await ui.findByRole("row", {
      name: /Calendar confirmation fixture/,
    });
    fireEvent.click(row.querySelector('button[title^="Edit"]'));
  };
  const confirm = () => {
    fireEvent.click(
      ui.getByRole("button", { name: /Step 9: Review and save/ }),
    );
    fireEvent.click(ui.getByLabelText(/I checked these details/));
    fireEvent.click(ui.getByRole("button", { name: "Save reviewed project" }));
  };
  await edit();
  confirm();
  await ui.findByRole("heading", { name: project.title });
  assert.equal(attempts, 0, "A proposed visit stays off the calendar");
  await navigateWorkspace(ui, "Projects");
  await edit();
  fireEvent.click(
    ui.getByRole("button", { name: /Step 5: When is the visit/ }),
  );
  fireEvent.change(ui.getByLabelText("Appointment status"), {
    target: { value: "confirmed" },
  });
  confirm();
  await ui.findByText("Calendar fixture temporarily unavailable.");
  fireEvent.click(ui.getByRole("button", { name: "Retry Google Calendar" }));
  await ui.findByText("Added to Google Calendar.");
  assert.equal(
    ui.getByRole("link", { name: "Open Google Calendar event" }).href,
    "https://calendar.google.com/calendar/event?eid=fixture",
  );
  assert.equal(attempts, 2);
});
test.after(() => {
  globalThis.fetch = originalFetch;
  dom.window.close();
});
