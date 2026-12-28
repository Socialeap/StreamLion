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

const { render, fireEvent, waitFor, cleanup, act } =
  await import("@testing-library/react");
const { default: App } = await import("./App.jsx");
const { loadWorkspace, saveWorkspace } = await import("./storage.js");
const { offerUpdate } = await import("./updates.js");
const originalFetch = globalThis.fetch;
globalThis.fetch = async () =>
  new Response(JSON.stringify({ enabled: false, connected: false }));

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
test("reviewed project blocks wrong-branch directions and syncs after a matching map check", async (t) => {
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
    address: "42 Main Street",
    city: "Fixtureville",
    region: "NY",
    postal: "10001",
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
      const fields = JSON.parse(options.body);
      assert.equal(fields.address, project.address);
      assert.equal(fields.postal, project.postal);
      attempts++;
      if (!fields.check) return Response.json({ result: "review" });
      assert.deepEqual(fields.check, {
        street: "42 Main Street",
        postal: "10001",
        placeId: "",
      });
      if (attempts === 2)
        return Response.json(
          { error: "Calendar fixture temporarily unavailable." },
          { status: 503 },
        );
      return Response.json({
        result: "synced",
        directions:
          "https://www.google.com/maps/dir/?api=1&destination=42+Main+Street",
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
  const preview = await ui.findByRole("link", {
    name: "Check address in Google Maps",
  });
  assert.equal(
    ui.queryByRole("link", { name: "Directions", exact: true }),
    null,
  );
  const submit = ui.getByRole("button", {
    name: "Confirm visit and sync to Calendar",
  });
  assert.equal(submit.disabled, true);
  fireEvent.click(preview);
  const street = ui.getByLabelText("Street address shown on the map");
  fireEvent.change(street, { target: { value: "420 Main Street" } });
  fireEvent.change(ui.getByLabelText("Postal code shown on the map"), {
    target: { value: "10001" },
  });
  fireEvent.click(submit);
  await ui.findByText(/differs from the booking/);
  assert.equal(attempts, 1);
  fireEvent.change(street, { target: { value: "42 Main Street" } });
  fireEvent.click(submit);
  await ui.findByText("Calendar fixture temporarily unavailable.");
  fireEvent.click(
    ui.getByRole("button", { name: "Confirm visit and sync to Calendar" }),
  );
  await ui.findByText("Synced to Google Calendar.");
  assert.equal(
    ui.getByRole("link", { name: "Open Google Calendar event" }).href,
    "https://calendar.google.com/calendar/event?eid=fixture",
  );
  assert.match(
    ui.getByRole("link", { name: "Directions", exact: true }).href,
    /42\+Main/,
  );
  assert.equal(attempts, 3);
});
test.after(() => {
  globalThis.fetch = originalFetch;
  dom.window.close();
});
