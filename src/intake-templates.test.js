import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  reviseIntakeTemplate,
  selectedIntakeTemplate,
  validateIntakeConfig,
  INTAKE_PRESETS,
  projectIntakeRecord,
} from "./intake-templates.js";
import {
  newClientJob,
  reduceClientJob,
  readiness,
  clientView,
} from "./client-workflow.js";
import { parseIntake } from "./project-schema.js";
import { appendReviewedTasks, suggestTasks } from "./brief-tasks.js";
import {
  beforeLeaving,
  readWorkflow,
  reusableFields,
  WORKFLOW_AREA,
} from "./workflow.js";
import {
  PROJECT_TEMPLATE_OPTIONS,
  projectTemplateFromIntake,
  templateSourceNotes,
} from "./project-templates.js";
import { completionBrief } from "../server/completion-brief.js";
import { emptyProductionPlan } from "./production-plan.js";
const template = (config = INTAKE_PRESETS[0]) =>
  reviseIntakeTemplate(
    null,
    {
      id: "intake-capture",
      provider: "a",
      expectedVersion: 0,
      config,
    },
    1000,
  );
const jobFor = (record) =>
  newClientJob({
    id: "job-a",
    provider: "a",
    clientEmail: "client@example.com",
    title: "Office",
    now: 2000,
    intakeTemplate: record,
  });
const change = (job, action, fields, role = "client") =>
  reduceClientJob(
    job,
    {
      id: "op-" + job.revision,
      action,
      expectedRevision: job.revision,
      ...(fields ? { fields } : {}),
    },
    { role },
    3000 + job.revision,
  );
test("construction photography intake and practice drafts support two visits at one site", () => {
  const preset = INTAKE_PRESETS.find(
    ({ name }) => name === "Construction Progress Photography",
  );
  assert.ok(preset);
  const job = jobFor(template(preset));
  const missing = readiness(job).map((item) => item.field);
  for (const field of [
    "address",
    "contact1Name",
    "contact1Phone",
    "proposedTimes",
  ]) {
    assert.ok(missing.includes(field), `Missing required field: ${field}`);
  }

  const [baseline, followUp] = [1, 2].map((visit) => ({
    id: `practice-visit-${visit}`,
    ...parseIntake(
      readFileSync(
        new URL(
          `../fixtures/construction-progress-visit-${visit}.json`,
          import.meta.url,
        ),
        "utf8",
      ),
    ),
  }));
  for (const project of [baseline, followUp]) {
    assert.equal(project.city, "New York");
    assert.equal(project.timeZone, "America/New_York");
    for (const field of [
      "address",
      "contact1Phone",
      "startLocal",
      "appointmentStatus",
      "agreedFee",
    ]) {
      assert.equal(
        project[field],
        "",
        `Practice draft must leave ${field} blank`,
      );
    }
  }

  const viewpointTasks = (project) =>
    appendReviewedTasks([], {
      text: "",
      sourceName: "Pasted brief",
      reviewed: true,
      suggestions: suggestTasks({ project }).filter(
        ({ source }) => source.field === "deliverables",
      ),
    });
  const baselineItems = viewpointTasks(baseline);
  assert.ok(baselineItems.every(({ kind }) => kind === "capture"));
  baselineItems[0].state = "done";
  baselineItems[0].evidence = ["practice-photo"];
  const repeat = {
    ...followUp,
    ...reusableFields(baseline),
    deliverables: baselineItems.map(({ label }) => label).join("\n"),
  };
  const followUpItems = viewpointTasks(repeat);
  const labels = baselineItems.map(({ label }) => label);
  assert.equal(labels.length, 4);
  assert.deepEqual(
    followUpItems.map(({ label }) => label),
    labels,
  );
  assert.deepEqual(
    viewpointTasks(followUp).map(({ label }) => label),
    labels,
  );
  assert.ok(
    followUpItems.every(
      ({ state, evidence }) => state === "todo" && evidence.length === 0,
    ),
  );

  const plan = readWorkflow([], repeat);
  plan.requirements = followUpItems;
  plan.requirements[0].state = "blocked";
  plan.requirements[0].reason = "Original viewpoint fenced off";
  assert.ok(
    beforeLeaving(repeat, plan, []).some(
      ({ state, detail }) =>
        state === "blocked" && detail === "Original viewpoint fenced off",
    ),
  );
});
test("saved versions are immutable request defaults, including a retry after the service changes", () => {
  const first = template(),
    olderJob = jobFor(first);
  const second = reviseIntakeTemplate(
    first,
    {
      id: first.id,
      provider: "a",
      expectedVersion: 1,
      config: {
        ...first.config,
        defaults: { deliverables: "New outputs" },
        name: "Updated service",
      },
    },
    4000,
  );
  const snapshot = {
    events: new Map([
      ["one", { jobId: first.id, revision: 0, job: first }],
      ["two", { jobId: second.id, revision: 1, job: second }],
    ]),
  };
  const retried = jobFor(
    selectedIntakeTemplate(snapshot, { id: first.id, version: 1 }, "a"),
  );
  assert.deepEqual(retried, olderJob);
  assert.equal(jobFor(second).fields.deliverables, "New outputs");
  assert.equal(olderJob.intake.name, "3D capture");
  assert.equal(olderJob.intake.version, 1);
  assert.equal(olderJob.fields.offeredFee, "");
  assert.throws(
    () => selectedIntakeTemplate(snapshot, { id: first.id, version: 1 }, "b"),
    /unavailable/,
  );
  assert.throws(() => jobFor({ ...first, provider: "b" }), /another provider/);
  assert.throws(
    () =>
      reviseIntakeTemplate(
        second,
        {
          id: first.id,
          provider: "a",
          expectedVersion: 1,
          config: first.config,
        },
        5000,
      ),
    /changed/,
  );
});
test("templates reject private identities, receipts, unsupported questions, conditions and cycles", () => {
  for (const field of [
    "requesterEmail",
    "address",
    "sourceNotes",
    "paidAmount",
    "agreedFee",
  ])
    assert.throws(
      () =>
        validateIntakeConfig({
          ...INTAKE_PRESETS[0],
          defaults: { [field]: "Private" },
        }),
      /Unsupported/,
    );
  for (const field of [
    "paidAmount",
    "sourceNotes",
    "requesterEmail",
    "__proto__",
  ])
    assert.throws(
      () =>
        validateIntakeConfig({
          name: "Service",
          questions: [{ field, label: "Q", required: false }],
        }),
      /client-editable/,
    );
  assert.throws(
    () =>
      validateIntakeConfig({
        name: "Service",
        questions: [
          {
            field: "scope",
            label: "Scope",
            required: true,
            when: { field: "country", op: "equals", value: "US" },
          },
        ],
      }),
    /core required/,
  );
  assert.throws(
    () =>
      validateIntakeConfig({
        name: "Service",
        questions: [
          {
            field: "notes",
            label: "A",
            required: false,
            when: { field: "exclusions", op: "not_empty" },
          },
          {
            field: "exclusions",
            label: "B",
            required: false,
            when: { field: "notes", op: "not_empty" },
          },
        ],
      }),
    /cycle/,
  );
  assert.throws(
    () =>
      validateIntakeConfig({
        name: "Service",
        defaults: { offeredFee: "100" },
        questions: [],
      }),
    /currency/,
  );
  assert.throws(
    () =>
      validateIntakeConfig({
        name: "Service",
        questions: [
          { field: "notes", label: "Q", required: false, options: ["A", "A"] },
        ],
      }),
    /distinct/,
  );
});
test("conditional mandatory questions block agreement and preserve answers when hidden", () => {
  const record = template({
    name: "Capture",
    defaults: { deliverables: "Tour" },
    questions: [
      { field: "propertySizeSqFt", label: "Capture area", required: true },
      {
        field: "notes",
        label: "Large-site preparation",
        required: true,
        when: { field: "propertySizeSqFt", op: "greater_than", value: "10000" },
      },
    ],
  });
  let job = change(jobFor(record), "edit", {
    address: "100 Example",
    scope: "Lobby",
    accessInstructions: "Meet owner",
    propertySizeSqFt: "12000",
  });
  job = change(job, "submit");
  assert.deepEqual(readiness(job), [
    { kind: "missing", field: "notes", label: "Large-site preparation" },
  ]);
  assert.throws(
    () => change(job, "approve", null, "provider"),
    /required information/,
  );
  job = change(job, "edit", {
    notes: "Exact area 12 7/16; arrange access",
    propertySizeSqFt: "9000",
  });
  assert.equal(readiness(job).length, 0);
  assert.equal(job.fields.notes, "Exact area 12 7/16; arrange access");
  job = change(job, "approve", null, "provider");
  job = change(job, "approve");
  job = change(job, "activate", null, "system");
  assert.throws(
    () => change(job, "edit", { propertySizeSqFt: "12000" }),
    /Propose/,
  );
  const view = clientView(job);
  assert.equal(view.intake.version, 1);
  assert.equal(view.intake.defaults, undefined);
  assert.equal(view.provider, undefined);
});
test("proposals cannot remove required answers or bypass choices after agreement", () => {
  const record = template({
    name: "Capture",
    questions: [
      {
        field: "notes",
        label: "Usage",
        required: true,
        options: ["Marketing", "Documentation"],
      },
    ],
  });
  let job = jobFor(record);
  assert.throws(
    () => change(job, "edit", { notes: "Unsupported" }),
    /listed answers/,
  );
  job = change(job, "edit", {
    address: "100 Example",
    scope: "Lobby",
    accessInstructions: "Meet owner",
    deliverables: "Tour",
    notes: "Documentation",
  });
  job = change(job, "submit");
  job = change(job, "approve", null, "provider");
  job = change(job, "approve");
  job = change(job, "activate", null, "system");
  assert.throws(() => change(job, "edit", { notes: "Marketing" }), /Propose/);
  assert.throws(
    () => change(job, "propose", { notes: "Unsupported" }),
    /listed answers/,
  );
  job = change(job, "propose", { notes: "" });
  assert.throws(
    () =>
      reduceClientJob(
        job,
        {
          action: "accept_proposal",
          expectedRevision: job.revision,
          proposalId: job.proposal.id,
        },
        { role: "provider" },
        5000,
      ),
    /required information/,
  );
  assert.equal(job.accepted.notes, "Documentation");
});

test("templates can offer several answers and show questions when an answer includes a choice", async () => {
  const { questionApplies, validateIntakeAnswers, pinIntakeTemplate } =
    await import("./intake-templates.js");
  const config = {
    name: "Package",
    questions: [
      {
        field: "deliverables",
        label: "Which results?",
        required: true,
        options: ["3D tour", "Floor plan", "Photos"],
        multiple: true,
      },
      {
        field: "exclusions",
        label: "Rooms needing exact dimensions?",
        required: false,
        when: { field: "deliverables", op: "contains", value: "floor plan" },
      },
    ],
  };
  const checked = validateIntakeConfig(config);
  assert.equal(checked.questions[0].multiple, true);
  assert.deepEqual(checked.questions[1].when, {
    field: "deliverables",
    op: "contains",
    value: "floor plan",
  });
  // A template without the option keeps its saved shape.
  assert.equal(
    Object.hasOwn(
      validateIntakeConfig(INTAKE_PRESETS[0]).questions[0],
      "multiple",
    ),
    false,
  );
  assert.equal(
    Object.hasOwn(
      validateIntakeConfig({
        ...config,
        questions: [{ ...config.questions[0], multiple: false }],
      }).questions[0],
      "multiple",
    ),
    false,
  );
  assert.equal(pinIntakeTemplate(template(config)).questions[0].multiple, true);
  const when = checked.questions[1];
  assert.equal(
    questionApplies(when, { deliverables: "3D tour\nFloor plan" }),
    true,
  );
  assert.equal(questionApplies(when, { deliverables: "3D tour" }), false);
  const job = { intake: checked };
  validateIntakeAnswers(job, { deliverables: "3D tour\nPhotos" });
  assert.throws(
    () => validateIntakeAnswers(job, { deliverables: "3D tour\nDrone" }),
    /listed answers/,
  );
  assert.throws(
    () =>
      validateIntakeConfig({
        name: "Bad",
        questions: [
          { field: "scope", label: "Scope", required: true, multiple: true },
        ],
      }),
    /List the answer choices/,
  );
  assert.throws(
    () =>
      validateIntakeConfig({
        ...config,
        questions: [{ ...config.questions[0], multiple: "yes" }],
      }),
    /several answers/,
  );
});

test("each single-visit preset can prepare its client handover from a reviewed checklist", async () => {
  for (const preset of PROJECT_TEMPLATE_OPTIONS.filter(({ visits, production }) => !visits && !production)) {
    const job = jobFor(projectIntakeRecord(preset, "a", 1000));
    assert.equal(job.intake.id, "intake-builtin-" + preset.id);
    const accepted = { ...job.fields, deliverables: "Agreed client output" };
    const confirmed = { ...job, accepted, state: "confirmed" };
    const project = { ...accepted, id: job.id, sourceNotes: templateSourceNotes(preset) };
    const plan = readWorkflow([], project);
    const snapshot = { notes: { heads: [] } };
    await assert.rejects(
      () => completionBrief(confirmed, snapshot, "Provider"),
      /save the finished checklist/,
    );
    plan.visit = "captured";
    for (const item of plan.requirements)
      if (item.kind !== "delivery") item.state = "done";
    snapshot.notes.heads.push({
      recordId: "saved-plan",
      projectId: job.id,
      area: WORKFLOW_AREA,
      reviewState: "reviewed",
      text: JSON.stringify(plan),
      updatedAt: new Date(job.updatedAt).toISOString(),
    });
    const result = await completionBrief(confirmed, snapshot, "Provider");
    assert.ok(result.document.includes(preset.handoverTitle));
    assert.ok(result.document.includes("Agreed client output"));
    assert.doesNotMatch(result.document, /Visit comparison/);
  }
});

test("production forms and handovers retain the agreed ground and aerial workflow", async () => {
  for (const preset of PROJECT_TEMPLATE_OPTIONS.filter(({ production }) => production)) {
    const job = jobFor(projectIntakeRecord(preset, "a", 1000));
    assert.equal(projectTemplateFromIntake(job.intake), preset);
    assert.ok(job.intake.questions.some(({ field }) => field === "scope"));
    assert.ok(job.intake.questions.some(({ field }) => field === "notes"));
    const accepted = { ...job.fields };
    const confirmed = { ...job, accepted, state: "confirmed" };
    const project = { ...accepted, id: job.id, sourceNotes: templateSourceNotes(preset) };
    const plan = readWorkflow([], project);
    assert.equal(plan.requirements.some(({ label, kind }) => kind === "capture" && label.startsWith("Ground:")), Boolean(preset.production.ground));
    assert.equal(plan.requirements.some(({ label, kind }) => kind === "capture" && label.startsWith("Aerial:")), Boolean(preset.production.aerial));
    plan.visit = "captured";
    for (const item of plan.requirements)
      if (item.kind !== "delivery") item.state = "done";
    const head = {
      recordId: "checklist",
      projectId: job.id,
      area: WORKFLOW_AREA,
      reviewState: "reviewed",
      text: JSON.stringify(plan),
      updatedAt: new Date(job.updatedAt).toISOString(),
    };
    const snapshot = { notes: { heads: [head] } };
    await assert.rejects(
      () => completionBrief(confirmed, snapshot, "Provider"),
      /save the finished checklist/,
    );
    plan.production = {
      ...emptyProductionPlan,
      crew: "Private test roster",
      gear: "Private test kit",
      pilot: preset.production.aerial ? "Private Test Pilot" : "",
      flightDecision: preset.production.aerial ? "no-go" : "pending",
      flightNote: preset.production.aerial ? "Weather hold. Aerial reshoot due." : "",
    };
    head.text = JSON.stringify(plan);
    if (preset.production.aerial) {
      await assert.rejects(() => completionBrief(confirmed, snapshot, "Provider"));
      for (const item of plan.requirements.filter(({ label }) => label.startsWith("Aerial:"))) {
        item.state = "blocked";
        item.reason = "Weather hold";
      }
    }
    head.text = JSON.stringify(plan);
    const { document } = await completionBrief(confirmed, snapshot, "Provider");
    assert.ok(document.includes(preset.handoverTitle.replaceAll("&", "&amp;")));
    assert.match(document, /Shot list and delivery record/);
    if (preset.production.aerial)
      assert.match(document, /Pilot recorded no-go[\s\S]*Aerial reshoot due/);
    assert.doesNotMatch(document, /Private test roster|Private test kit|Private Test Pilot/);
  }
});
