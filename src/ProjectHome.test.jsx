import React from "react";
import { JSDOM } from "jsdom";
import test from "node:test";
import assert from "node:assert/strict";
import {
  applyProjectTemplate,
  projectTemplateById,
} from "./project-templates.js";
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
const { render, fireEvent, act, cleanup } =
  await import("@testing-library/react");
const { default: ProjectHome } = await import("./ProjectHome.jsx");
const { readWorkflow, WORKFLOW_AREA } = await import("./workflow.js");
const { writeDraft } = await import("./drafts.js");

test("brief-builder viewpoints get separate visit tasks and require their own photo evidence", async (t) => {
  t.after(cleanup);
  const project = {
    ...applyProjectTemplate(
      { title: "Retail photography" },
      projectTemplateById("construction-progress-photography-v1"),
    ),
    id: "brief-builder-photography",
    deviceOnly: true,
  };
  let saved;
  const ui = render(
    <ProjectHome
      project={project}
      notes={[]}
      scope="local"
      onSave={async (plan) => {
        saved = plan;
      }}
    />,
  );
  for (let attempt = 0; attempt < 2; attempt++) {
    fireEvent.change(ui.getByLabelText("Brief wording"), {
      target: { value: "Photograph rear wall" },
    });
    fireEvent.click(ui.getByRole("button", { name: "Organize this brief" }));
    fireEvent.click(
      ui.getByLabelText(
        "I checked the selected tasks against the source, including exclusions.",
      ),
    );
    fireEvent.click(
      ui.getByRole("button", { name: "Add reviewed tasks to checklist" }),
    );
  }
  fireEvent.change(ui.getByLabelText("Status: Photograph rear wall"), {
    target: { value: "done" },
  });
  fireEvent.click(ui.getByRole("button", { name: "3. Before leaving" }));
  assert.ok(
    ui.getByText("Photo evidence needed for Baseline visit · rear wall"),
  );
  await act(async () =>
    fireEvent.click(ui.getByRole("button", { name: "Save checklist" })),
  );
  const tasks = saved.requirements.filter(
    ({ label }) => label === "Photograph rear wall",
  );
  assert.deepEqual(
    tasks.map(({ visitPhase, area, state }) => [visitPhase, area, state]),
    [
      ["baseline", "Baseline visit · rear wall", "done"],
      ["follow-up", "Follow-up visit · rear wall", "todo"],
    ],
  );
  assert.notEqual(tasks[0].id, tasks[1].id);
});

test("an oversized photography brief keeps the original outputs and allows tasks for both visits", async (t) => {
  t.after(cleanup);
  const deliverables =
    "Photograph the complete storefront. " +
    "Include all agreed details. ".repeat(22).trim();
  const project = {
    ...applyProjectTemplate(
      { title: "Retail photography", deliverables },
      projectTemplateById("construction-progress-photography-v1"),
    ),
    id: "oversized-photography",
    deviceOnly: true,
  };
  let saved;
  const ui = render(
    <ProjectHome
      project={project}
      notes={[]}
      scope="local"
      onSave={async (plan) => {
        saved = plan;
      }}
    />,
  );
  assert.ok(ui.getByText(/add concise requirements for this visit/));
  assert.equal(ui.getByText(deliverables).textContent, deliverables);
  function accountForVisit(task, notesLabel, finish) {
    fireEvent.click(ui.getByRole("button", { name: /Start site visit/ }));
    fireEvent.change(ui.getByLabelText("Add a requirement"), {
      target: { value: task },
    });
    fireEvent.click(ui.getByRole("button", { name: "Add", exact: true }));
    fireEvent.change(ui.getByLabelText(`Status: ${task}`), {
      target: { value: "done" },
    });
    fireEvent.click(ui.getByRole("button", { name: "3. Before leaving" }));
    fireEvent.change(ui.getByLabelText(notesLabel), {
      target: { value: "Storefront visit reviewed." },
    });
    const button = ui.getByRole("button", { name: finish });
    assert.equal(button.disabled, false);
    fireEvent.click(button);
  }
  accountForVisit(
    "Record baseline storefront",
    "Baseline viewpoint notes and exceptions",
    "Finish baseline and prepare follow-up",
  );
  accountForVisit(
    "Record follow-up storefront",
    "Visible changes and exceptions",
    "Finish follow-up and prepare handover",
  );
  await act(async () =>
    fireEvent.click(ui.getByRole("button", { name: "Save checklist" })),
  );
  assert.equal(saved.visit, "captured");
  assert.deepEqual(
    saved.requirements.map(({ visitPhase }) => visitPhase),
    ["baseline", "follow-up"],
  );
  assert.equal(project.deliverables, deliverables);
});

test("project home saves a reasoned exception, retains unfinished checklist on navigation, and separates delivery", async () => {
  const project = {
    id: "job",
    title: "Synthetic",
    deviceOnly: true,
    deliverables: "Rear room capture",
    scope: "",
    reviewState: "reviewed",
  };
  let saved;
  const props = {
    project,
    notes: [],
    scope: "local",
    connected: false,
    onEdit: () => {},
    onAsk: () => {},
    onBack: () => {},
    onNotes: () => {},
    onRepeat: () => {},
    onSave: async (plan, base) => {
      saved = { plan, base };
    },
  };
  let ui = render(<ProjectHome {...props} />);
  fireEvent.click(
    ui.getByRole("button", { name: "Build from project details" }),
  );
  fireEvent.click(
    ui.getByLabelText(
      "I checked the selected tasks against the source, including exclusions.",
    ),
  );
  fireEvent.click(
    ui.getByRole("button", { name: "Add reviewed tasks to checklist" }),
  );
  fireEvent.change(ui.getByLabelText("Status: Rear room capture"), {
    target: { value: "blocked" },
  });
  await act(async () =>
    fireEvent.click(ui.getByRole("button", { name: "Save checklist" })),
  );
  assert.ok(ui.getByRole("alert"));
  assert.equal(saved, undefined);
  fireEvent.change(ui.getByLabelText("Explain why (required)"), {
    target: { value: "Room locked; client requested a return visit" },
  });
  cleanup();
  ui = render(<ProjectHome {...props} />);
  assert.equal(ui.getByLabelText("Status: Rear room capture").value, "blocked");
  await act(async () =>
    fireEvent.click(ui.getByRole("button", { name: "Save checklist" })),
  );
  assert.equal(
    saved.plan.requirements[0].reason,
    "Room locked; client requested a return visit",
  );
  assert.equal(saved.base, "");
  fireEvent.click(ui.getByRole("button", { name: "3. Before leaving" }));
  assert.equal(
    ui.getByRole("button", { name: "Record capture finished" }).disabled,
    true,
  );
  fireEvent.click(ui.getByRole("button", { name: "4. Delivery" }));
  assert.equal(ui.getByLabelText("Delivery status").value, "not-sent");
  fireEvent.change(ui.getByLabelText("Delivery status"), {
    target: { value: "accepted" },
  });
  await act(async () =>
    fireEvent.click(ui.getByRole("button", { name: "Save checklist" })),
  );
  assert.equal(saved.plan.delivery, "accepted");
  assert.equal(saved.plan.visit, "not-started");
  assert.ok(saved.plan.acceptedAt);
  cleanup();
});
test("verified checklist retry clears only matching local edits and keeps newer edits visibly stale", async () => {
  localStorage.clear();
  const project = { id: "job", title: "Synthetic", deviceOnly: false };
  const plan = readWorkflow([], project);
  plan.requirements = [
    {
      id: "req",
      label: "Check door",
      area: "Door",
      state: "done",
      reason: "",
      evidence: [],
    },
  ];
  const props = {
    project,
    scope: "book",
    connected: true,
    onEdit: () => {},
    onBack: () => {},
    onNotes: () => {},
    onSave: async () => {},
  };
  writeDraft("book:checklist:job", { plan, base: "" });
  const ui = render(<ProjectHome {...props} notes={[]} />);
  assert.ok(ui.getByRole("button", { name: "Save checklist" }));
  const verified = {
    id: "meta",
    jobId: "job",
    area: WORKFLOW_AREA,
    text: JSON.stringify(plan),
  };
  await act(async () =>
    ui.rerender(<ProjectHome {...props} notes={[verified]} />),
  );
  assert.equal(ui.queryByRole("button", { name: "Save checklist" }), null);
  fireEvent.change(ui.getByLabelText("Status: Check door"), {
    target: { value: "todo" },
  });
  const changedElsewhere = {
    ...plan,
    siteLessons: "Changed by another editor",
  };
  await act(async () =>
    ui.rerender(
      <ProjectHome
        {...props}
        notes={[{ ...verified, text: JSON.stringify(changedElsewhere) }]}
      />,
    ),
  );
  assert.equal(ui.getByLabelText("Status: Check door").value, "todo");
  assert.equal(
    ui.getByRole("button", { name: "Save checklist" }).disabled,
    true,
  );
  assert.match(ui.getByRole("alert").textContent, /changed elsewhere/);
  cleanup();
});
test.after(() => dom.window.close());

test("oversized task additions preserve the reviewed brief and allow a smaller selection to save", async () => {
  localStorage.clear();
  const project = {
    id: "capacity-job",
    title: "Capacity QA",
    deviceOnly: true,
  };
  const text =
    "Capture " +
    Array.from({ length: 90 }, (_, i) => `room ${i + 1}`).join(", ") +
    ".";
  let saved;
  const props = {
    project,
    notes: [],
    scope: "local",
    onSave: async (plan) => {
      saved = plan;
    },
  };
  let ui = render(<ProjectHome {...props} />);
  fireEvent.click(ui.getByText("Paste or choose a brief"));
  fireEvent.change(ui.getByLabelText("Brief wording"), {
    target: { value: text },
  });
  fireEvent.click(ui.getByRole("button", { name: "Organize this brief" }));
  fireEvent.click(
    ui.getByLabelText(
      "I checked the selected tasks against the source, including exclusions.",
    ),
  );
  fireEvent.click(
    ui.getByRole("button", { name: "Add reviewed tasks to checklist" }),
  );
  assert.match(ui.getByRole("alert").textContent, /Select fewer tasks/);
  const key = "streamlion-draft-v1:local:checklist:capacity-job";
  const retained = JSON.parse(localStorage.getItem(key)).plan;
  assert.equal(retained.requirements.length, 0);
  assert.equal(retained.briefDraft.text, text);
  assert.equal(retained.briefDraft.reviewed, true);
  assert.equal(retained.briefDraft.suggestions.length, 90);
  cleanup();
  ui = render(<ProjectHome {...props} />);
  const selections = ui.getAllByLabelText("Include this task");
  for (const checkbox of selections.slice(1)) fireEvent.click(checkbox);
  fireEvent.click(
    ui.getByLabelText(
      "I checked the selected tasks against the source, including exclusions.",
    ),
  );
  fireEvent.click(
    ui.getByRole("button", { name: "Add reviewed tasks to checklist" }),
  );
  const accepted = JSON.parse(localStorage.getItem(key)).plan;
  assert.equal(accepted.requirements.length, 1);
  assert.equal(accepted.briefDraft, undefined);
  await act(async () =>
    fireEvent.click(ui.getByRole("button", { name: "Save checklist" })),
  );
  assert.equal(saved.requirements.length, 1);
  cleanup();
});

test("site exception retry retains its operation identity across navigation and holds the update gate", async () => {
  localStorage.clear();
  const { newFieldRecord, appendFieldRecord } =
    await import("./field-records.js");
  let records = [],
    attempts = 0,
    release;
  const gates = [];
  const props = {
    project: { id: "exception-job", title: "Exception QA", deviceOnly: true },
    notes: [],
    scope: "local",
    onEdit: () => {},
    onBack: () => {},
    onNotes: () => {},
    onAsk: () => {},
    onSave: async () => {},
    onOperationBusy: (value) => gates.push(value),
    onFieldRecord: async (context, blob, id) => {
      attempts++;
      records = appendFieldRecord(
        records,
        newFieldRecord(context, "", blob, id),
      );
      if (attempts === 1) throw new Error("Acknowledgment was lost");
      await new Promise((resolve) => {
        release = resolve;
      });
      return id;
    },
  };
  let ui = render(<ProjectHome {...props} />);
  fireEvent.click(ui.getByRole("button", { name: "2. On site" }));
  fireEvent.change(ui.getByLabelText("Exception area"), {
    target: { value: "Rear office" },
  });
  fireEvent.change(ui.getByLabelText("What happened?"), {
    target: { value: "Office locked" },
  });
  fireEvent.change(ui.getByLabelText("Next action"), {
    target: { value: "Client to arrange access" },
  });
  fireEvent.click(
    ui.getByLabelText("I checked this wording against what happened."),
  );
  await act(async () =>
    fireEvent.click(ui.getByRole("button", { name: "Save site exception" })),
  );
  assert.match(ui.getByRole("alert").textContent, /Acknowledgment/);
  const reserved = JSON.parse(
    localStorage.getItem("streamlion-draft-v1:local:checklist:exception-job"),
  ).plan.exceptionDraft.recordId;
  assert.equal(reserved, records[0].id);
  cleanup();
  ui = render(<ProjectHome {...props} />);
  fireEvent.click(ui.getByRole("button", { name: "2. On site" }));
  await act(async () =>
    fireEvent.click(ui.getByRole("button", { name: "Save site exception" })),
  );
  assert.equal(ui.getByRole("button", { name: "All projects" }).disabled, true);
  assert.equal(gates.at(-1), true);
  await act(async () => release());
  assert.equal(records.length, 1);
  assert.equal(gates.at(-1), false);
  assert.equal(
    ui.getByRole("button", { name: "All projects" }).disabled,
    false,
  );
  assert.equal(
    JSON.parse(
      localStorage.getItem("streamlion-draft-v1:local:checklist:exception-job"),
    ).plan.exceptionDraft,
    undefined,
  );
  cleanup();
});

test("project folder work holds the parent update gate until the Drive request settles", async () => {
  const { restoreGoogleSession, disconnectGoogle } =
    await import("./google.js");
  const originalFetch = globalThis.fetch;
  const originalOpen = window.open;
  let settle;
  const pending = new Promise((resolve) => {
    settle = resolve;
  });
  const json = (value) => new Response(JSON.stringify(value));
  globalThis.fetch = async (url) =>
    url === "/api/google/session"
      ? json({
          enabled: true,
          connected: true,
          subject: "account",
          bookId: "book",
          folderId: "root",
        })
      : pending;
  window.open = () => null;
  function Host() {
    const [busy, setBusy] = React.useState(false);
    return (
      <>
        <button disabled={busy}>Update app</button>
        <ProjectHome
          project={{ id: "job", title: "Synthetic", reviewState: "draft" }}
          notes={[]}
          scope="book"
          connected={true}
          onFolderBusy={setBusy}
        />
      </>
    );
  }
  try {
    localStorage.clear();
    await restoreGoogleSession();
    const ui = render(<Host />);
    fireEvent.click(ui.getByRole("button", { name: "Open project folder" }));
    assert.equal(ui.getByRole("button", { name: "Update app" }).disabled, true);
    assert.equal(
      ui.getByRole("button", { name: "Opening folder…" }).disabled,
      true,
    );
    await act(async () => {
      settle(new Response("", { status: 403 }));
    });
    assert.equal(
      ui.getByRole("button", { name: "Update app" }).disabled,
      false,
    );
    assert.equal(
      ui.getByRole("button", { name: "Open project folder" }).disabled,
      false,
    );
    assert.match(ui.getByRole("alert").textContent, /folder is unavailable/);
  } finally {
    cleanup();
    disconnectGoogle();
    globalThis.fetch = originalFetch;
    window.open = originalOpen;
    localStorage.clear();
  }
});

for (const count of [40, 119, 120]) {
  test(`manual requirement addition at ${count} tasks respects shared capacity`, async () => {
    localStorage.clear();
    const project = {
      id: `manual-${count}`,
      title: "Large checklist",
      deviceOnly: true,
    };
    const plan = readWorkflow([], project);
    plan.requirements = Array.from({ length: count }, (_, i) => ({
      id: `task-${i}`,
      label: `Capture room ${i}`,
      area: "Room",
      state: "todo",
      reason: "",
      evidence: [],
    }));
    let saved;
    const ui = render(
      <ProjectHome
        project={project}
        notes={[
          {
            id: "metadata",
            jobId: project.id,
            area: WORKFLOW_AREA,
            text: JSON.stringify(plan),
          },
        ]}
        scope="local"
        onSave={async (value) => {
          saved = value;
        }}
      />,
    );
    try {
      fireEvent.change(ui.getByLabelText("Add a requirement"), {
        target: { value: "Confirm new access request" },
      });
      const add = ui.getByRole("button", { name: "Add", exact: true });
      assert.equal(add.disabled, count === 120);
      if (count < 120) {
        fireEvent.click(add);
        assert.ok(ui.getByText("Confirm new access request", { exact: true }));
        await act(async () =>
          fireEvent.click(ui.getByRole("button", { name: "Save checklist" })),
        );
        assert.equal(saved.requirements.length, count + 1);
        assert.equal(
          saved.requirements.at(-1).label,
          "Confirm new access request",
        );
        assert.deepEqual(saved.requirements.slice(0, count), plan.requirements);
      }
    } finally {
      cleanup();
    }
  });
}
