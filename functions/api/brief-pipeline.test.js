import test from "node:test";
import assert from "node:assert/strict";
import { extractBrief } from "../../server/brief-import.js";
import { filterBrief } from "../../src/brief-privacy.js";
import { intakeFor } from "../../src/project-schema.js";

const response = (value) =>
  Response.json({
    status: "completed",
    output: [
      {
        type: "message",
        content: [{ type: "output_text", text: JSON.stringify(value) }],
      },
    ],
  });
const issue = (kind, message) => ({
  kind,
  field: "deliverables",
  message,
  evidencePassage: 1,
});

test("a missing dependency only moves the affected values to review notes", async () => {
  for (const missing of ["timeZone", "currency"]) {
    const candidate = intakeFor({
      title: "Store scan",
      startLocal: "2026-12-27T08:00",
      timeZone: "America/New_York",
      offeredFee: "275",
      currency: "USD",
    });
    candidate.fields[missing] = "";
    let calls = 0;
    const result = await extractBrief(
      { OPENAI_API_KEY: "mock" },
      filterBrief(
        "Scan the store on December 27, 2026 at 8:00 AM. Quoted fee $275. " +
          (missing === "timeZone"
            ? "Currency is USD."
            : "Appointment time zone is America/New_York."),
      ),
      async () => response(++calls === 1 ? candidate : { issues: [] }),
    );
    if (missing === "timeZone") {
      assert.equal(result.fields.startLocal, "");
      assert.match(result.fields.notes, /2026-12-27T08:00/);
      assert.equal(result.fields.offeredFee, "275");
      assert.equal(result.fields.currency, "USD");
    } else {
      assert.equal(result.fields.offeredFee, "");
      assert.match(result.fields.notes, /Offered fee: 275/);
      assert.equal(result.fields.startLocal, "2026-12-27T08:00");
      assert.equal(result.fields.timeZone, "America/New_York");
    }
    assert.equal(calls, 2);
  }
});

test("property size needs a matching area stated in the brief even if review misses a guess", async () => {
  for (const [source, propertySizeSqFt, expected] of [
    [
      "Scan shop #500 on Thursday. Property size has not been shared.",
      "500",
      "",
    ],
    ["Scan the 1,250-square-foot shop.", "1250", "1250"],
    ["Property size (sq ft): 1,250", "1250", "1250"],
    ["Scan the 1,250 sq ft shop.", "500", ""],
  ]) {
    let calls = 0;
    const result = await extractBrief(
      { OPENAI_API_KEY: "mock" },
      filterBrief(source),
      async () =>
        response(
          ++calls === 1
            ? intakeFor({ title: "Capture", propertySizeSqFt })
            : { issues: [] },
        ),
    );
    assert.equal(result.fields.propertySizeSqFt, expected, source);
    if (!expected) assert.match(result.fields.unresolved, /property size/i);
  }
});

test("a conflicting text deadline cannot silently keep the generated choice after an empty recheck", async () => {
  let calls = 0;
  const input = filterBrief(
    "Photos of stage. Deliver Thursday or Friday; not agreed.",
  );
  const result = await extractBrief(
    { OPENAI_API_KEY: "mock" },
    input,
    async () =>
      response(
        ++calls % 2
          ? intakeFor({ title: "Stage", deliveryDeadline: "Thursday" })
          : {
              issues:
                calls === 2
                  ? [
                      {
                        kind: "source_conflict",
                        field: "deliveryDeadline",
                        message: "Confirm Thursday or Friday",
                        evidencePassage: 1,
                      },
                    ]
                  : [],
            },
      ),
  );
  assert.equal(calls, 4);
  assert.equal(result.fields.deliveryDeadline, "");
  assert.match(result.fields.unresolved, /Confirm Thursday or Friday/);
});

test("a conflicting delivery destination is cleared while its extracted wording remains explicitly unconfirmed", async () => {
  let calls = 0;
  const result = await extractBrief(
    { OPENAI_API_KEY: "mock" },
    filterBrief("Delivery destination: studio A or B, not agreed."),
    async () =>
      response(
        ++calls % 2
          ? intakeFor({ title: "Capture", deliveryDestination: "studio A" })
          : {
              issues:
                calls === 2
                  ? [
                      {
                        kind: "source_conflict",
                        field: "deliveryDestination",
                        message: "Confirm destination",
                        evidencePassage: 1,
                      },
                    ]
                  : [],
            },
      ),
  );
  assert.equal(result.fields.deliveryDestination, "");
  assert.match(result.fields.sourceNotes, /Unconfirmed extracted.*studio A/);
});

test("a tokenized candidate cannot expand beyond the recoverable response limit", async () => {
  const privateValue = "Q".repeat(400);
  const input = filterBrief(privateValue, {}, [privateValue]);
  const longValue = "SLP_1_ ".repeat(25);
  const candidate = intakeFor({
    title: "Capture",
    scope: longValue,
    deliverables: longValue,
    notes: longValue,
    sourceNotes: longValue,
    unresolved: longValue,
  });
  let calls = 0;
  await assert.rejects(
    extractBrief({ OPENAI_API_KEY: "mock" }, input, async () =>
      response(++calls === 1 ? candidate : { issues: [] }),
    ),
    /result_size/,
  );
  assert.equal(calls, 2);
});

test("generated output cannot reintroduce known private values into review or correction requests", async () => {
  for (const stage of [1, 2]) {
    let calls = 0;
    const input = filterBrief("Client: Avery Jones\nPhotos of stage");
    await assert.rejects(
      extractBrief({ OPENAI_API_KEY: "mock" }, input, async () =>
        response(
          ++calls === 1
            ? intakeFor({
                title: stage === 1 ? "Avery Jones capture" : "Capture",
              })
            : {
                issues: [
                  {
                    kind: "brief_error",
                    field: "scope",
                    message: "Ask Avery Jones",
                    evidencePassage: 1,
                  },
                ],
              },
        ),
      ),
    );
    assert.equal(calls, stage);
  }
});
test("generation and independent source review restore private references only after the provider boundary", async () => {
  const input = filterBrief(
    "Client: Jane Smith\nEmail jane@example.test\nPhotos of stage",
  );
  const name = input.privacy.entries.find(
    (e) => e.value === "Jane Smith",
  ).token;
  const email = input.privacy.entries.find(
    (e) => e.value === "jane@example.test",
  ).token;
  let calls = 0;
  const result = await extractBrief(
    { OPENAI_API_KEY: "mock" },
    input,
    async (url, init) => {
      const body = JSON.parse(init.body);
      assert.doesNotMatch(
        init.body,
        /Jane Smith|jane@example|"privacy":|"entries":/,
      );
      assert.equal(body.store, false);
      calls++;
      if (calls === 1)
        return response({
          ...intakeFor({
            title: "Stage capture",
            requesterName: name,
            deliverables: "Photos of stage",
          }),
          fields: {
            ...intakeFor({
              title: "Stage capture",
              requesterName: name,
              deliverables: "Photos of stage",
            }).fields,
            requesterEmail: email,
          },
        });
      const evidence = JSON.parse(body.input[0].content);
      assert.equal(evidence.briefPassages.join(""), input.text);
      assert.equal(evidence.candidate.fields.requesterEmail, email);
      return response({ issues: [] });
    },
  );
  assert.equal(calls, 2);
  assert.equal(result.fields.requesterName, "Jane Smith");
  assert.equal(result.fields.requesterEmail, "jane@example.test");
});

test("a finding triggers exactly one targeted correction and a final check against the original source", async () => {
  const input = filterBrief("Photos of stage\nMeasure entrance width.");
  const candidates = [
    intakeFor({ title: "Capture", deliverables: "Photos of stage" }),
    intakeFor({
      title: "Capture",
      deliverables: "Photos of stage; measure entrance width",
    }),
  ];
  const outputs = [
    candidates[0],
    { issues: [issue("brief_error", "Entrance measurement was omitted")] },
    candidates[1],
    { issues: [] },
  ];
  const requests = [];
  const result = await extractBrief(
    { OPENAI_API_KEY: "mock" },
    input,
    async (url, init) => {
      requests.push(JSON.parse(init.body));
      return response(outputs[requests.length - 1]);
    },
  );
  assert.equal(requests.length, 4);
  assert.match(
    JSON.parse(requests[2].input[0].content).findings.issues[0].message,
    /omitted/,
  );
  assert.equal(
    JSON.parse(requests[3].input[0].content).briefPassages.join(""),
    input.text,
  );
  assert.match(result.fields.deliverables, /entrance width/);
});

test("correction preserves unchallenged notes while restoring source attribution, rationale and delivery alternatives", async () => {
  const input = filterBrief(
    "[Document 1]\nScope template: ParentCo stores. With Pro 3, skip mirror marking because exterior scanning is required. Upload to the Studio account.\n\n" +
      "[Pasted notes]\nThis is a LocalCo site. ParentCo owns LocalCo and the template applies to this job. You may also transfer directly to the production coordinator. Confirmed December 27, 2026 at 8:00 AM. Fee: $200 + $75 travel ($275 total).",
  );
  const appointmentAndFee =
    "Confirmed December 27, 2026 at 8:00 AM. Quoted fee: $200 + $75 travel ($275 total).";
  const initial = intakeFor({
    title: "LocalCo site scan",
    scope: "LocalCo scope. With Pro 3, skip mirror marking.",
    deliverables: "Upload to the Studio account.",
    notes: appointmentAndFee,
  });
  const corrected = intakeFor({
    title: "ParentCo site scan",
    scope:
      "ParentCo store scope applies to its LocalCo site. With Pro 3, skip mirror marking because exterior scanning is required.",
    deliverables:
      "Upload to the Studio account or transfer directly to the production coordinator.",
  });
  const findings = {
    issues: [
      {
        ...issue(
          "brief_error",
          "Retain the original ParentCo scope attribution",
        ),
        field: "scope",
      },
      {
        ...issue(
          "brief_error",
          "Retain the reason for skipping mirror marking with Pro 3",
        ),
        field: "scope",
      },
      issue("brief_error", "Include the transfer alternative"),
      {
        ...issue("source_gap", "Confirm time zone for the stated appointment"),
        field: "timeZone",
        evidencePassage: 0,
      },
      {
        ...issue("source_gap", "Confirm currency for the quoted amount"),
        field: "currency",
        evidencePassage: 0,
      },
    ],
  };
  let calls = 0;
  const result = await extractBrief(
    { OPENAI_API_KEY: "mock" },
    input,
    async (_url, init) => {
      const body = JSON.parse(init.body);
      const content = JSON.parse(body.input[0].content);
      switch (++calls) {
        case 1:
          assert.match(body.instructions, /authorized alternatives/);
          return response(initial);
        case 2:
          assert.match(
            body.instructions,
            /trigger, action or exception.*reason/,
          );
          return response(findings);
        case 3:
          assert.ok(content.fieldsToCorrect.includes("scope"));
          assert.ok(content.fieldsToCorrect.includes("deliverables"));
          assert.ok(!content.fieldsToCorrect.includes("title"));
          assert.ok(!content.fieldsToCorrect.includes("notes"));
          assert.equal(content.findings.issues.length, 5);
          return response(corrected);
        default:
          assert.equal(content.briefPassages.join(""), input.text);
          assert.equal(content.candidate.fields.title, initial.fields.title);
          assert.equal(content.candidate.fields.notes, appointmentAndFee);
          assert.equal(content.candidate.fields.scope, corrected.fields.scope);
          assert.equal(
            content.candidate.fields.deliverables,
            corrected.fields.deliverables,
          );
          return response({ issues: [] });
      }
    },
  );
  assert.equal(calls, 4);
  assert.equal(result.fields.notes, appointmentAndFee);
  assert.equal(result.fields.startLocal, "");
  assert.equal(result.fields.offeredFee, "");
  assert.match(result.fields.unresolved, /Confirm time zone/);
  assert.match(result.fields.unresolved, /Confirm currency/);
});

for (const [dependency, affected, retainedLabel, text] of [
  [
    "currency",
    ["currency", "offeredFee"],
    /Offered fee: 275/,
    "Confirmed December 27, 2026 at 8:00 AM, America/New_York. Quoted fee: $275.",
  ],
  [
    "timeZone",
    ["timeZone", "startLocal", "endLocal", "appointmentStatus"],
    /Start date and time: 2026-12-27T08:00/,
    "Confirmed December 27, 2026 at 8:00 AM. Quoted fee: USD 275.",
  ],
]) {
  test(`a correction that clears ${dependency} retains the original dependent values in Additional notes`, async () => {
    const initial = intakeFor({
      title: "Store capture",
      startLocal: "2026-12-27T08:00",
      timeZone: "America/New_York",
      appointmentStatus: "confirmed",
      offeredFee: "275",
      currency: "USD",
      notes: "Bring the authorization letter.",
    });
    const corrected = intakeFor({ ...initial.fields });
    for (const key of affected) corrected.fields[key] = "";
    const outputs = [
      initial,
      {
        issues: [
          {
            kind: "source_gap",
            field: dependency,
            message: `Confirm ${dependency}`,
            evidencePassage: 0,
          },
        ],
      },
      corrected,
      { issues: [] },
    ];
    let calls = 0;
    let reviewedNotes;
    const result = await extractBrief(
      { OPENAI_API_KEY: "mock" },
      filterBrief(`${text} Bring the authorization letter.`),
      async (_url, init) => {
        const body = JSON.parse(init.body);
        if (calls === 3)
          reviewedNotes = JSON.parse(body.input[0].content).candidate.fields
            .notes;
        return response(outputs[calls++]);
      },
    );
    assert.equal(calls, 4);
    for (const key of affected) assert.equal(result.fields[key], "", key);
    assert.match(reviewedNotes, retainedLabel);
    assert.match(result.fields.notes, retainedLabel);
    assert.match(result.fields.notes, /Bring the authorization letter/);
    assert.ok(!result.fields.notes.includes(initial.fields[dependency]));
    assert.match(result.fields.unresolved, new RegExp(`Confirm ${dependency}`));
    if (dependency === "timeZone") {
      assert.match(result.fields.notes, /Appointment status: confirmed/);
      assert.equal(result.fields.offeredFee, "275");
    } else assert.equal(result.fields.startLocal, "2026-12-27T08:00");
  });
}

test("a correction can move explicitly excluded work out of scope", async () => {
  const initial = intakeFor({
    title: "Store capture",
    scope: "Scan the interior and exterior.",
    notes: "Bring the authorization letter.",
  });
  const outputs = [
    initial,
    {
      issues: [
        {
          kind: "brief_error",
          field: "scope",
          message: "The source excludes exterior scanning",
          evidencePassage: 1,
        },
      ],
    },
    intakeFor({
      title: "Store capture",
      scope: "Scan the interior.",
      exclusions: "Exterior scanning is excluded.",
    }),
    { issues: [] },
  ];
  let calls = 0;
  let finalCandidate;
  const result = await extractBrief(
    { OPENAI_API_KEY: "mock" },
    filterBrief(
      "Scan the store interior. Exterior scanning is excluded. Bring the authorization letter.",
    ),
    async (_url, init) => {
      if (calls === 3) {
        const body = JSON.parse(init.body);
        finalCandidate = JSON.parse(body.input[0].content).candidate.fields;
      }
      return response(outputs[calls++]);
    },
  );
  assert.equal(calls, 4);
  for (const fields of [finalCandidate, result.fields]) {
    assert.equal(fields.scope, "Scan the interior.");
    assert.equal(fields.exclusions, "Exterior scanning is excluded.");
    assert.equal(fields.notes, initial.fields.notes);
  }
});

test("a correction can repair swapped total and on-site hour estimates together", async () => {
  for (const field of ["approxHours", "siteHours"]) {
    const outputs = [
      intakeFor({ title: "Store capture", approxHours: "3", siteHours: "5" }),
      {
        issues: [
          {
            kind: "brief_error",
            field,
            message: "The total and on-site estimates are reversed",
            evidencePassage: 1,
          },
        ],
      },
      intakeFor({ title: "Store capture", approxHours: "5", siteHours: "3" }),
      { issues: [] },
    ];
    let calls = 0;
    let finalCandidate;
    const result = await extractBrief(
      { OPENAI_API_KEY: "mock" },
      filterBrief(
        "Scan the store. Estimate 5 hours total, including 3 hours on site.",
      ),
      async (_url, init) => {
        if (calls === 3) {
          const body = JSON.parse(init.body);
          finalCandidate = JSON.parse(body.input[0].content).candidate.fields;
        }
        return response(outputs[calls++]);
      },
    );
    assert.equal(calls, 4);
    assert.equal(finalCandidate.approxHours, "5", field);
    assert.equal(finalCandidate.siteHours, "3", field);
    assert.equal(result.fields.approxHours, "5", field);
    assert.equal(result.fields.siteHours, "3", field);
  }
});

test("a correction can repair swapped requester and capture provider names and emails together", async () => {
  const input = filterBrief(
    "Requester Alice Morgan (alice@example.test). Capture provider Bob Davis (bob@example.test).",
    {},
    ["Alice Morgan", "Bob Davis"],
  );
  const reference = (text) =>
    input.privacy.entries.find(({ value }) => value === text).token;
  const requesterName = reference("Alice Morgan");
  const requesterEmail = reference("alice@example.test");
  const providerName = reference("Bob Davis");
  const providerEmail = reference("bob@example.test");
  const candidate = intakeFor({ title: "Store capture" });
  const outputs = [
    {
      ...candidate,
      fields: {
        ...candidate.fields,
        requesterName: providerName,
        requesterEmail: providerEmail,
        providerName: requesterName,
        providerEmail: requesterEmail,
      },
    },
    {
      issues: [
        {
          kind: "brief_error",
          field: "requesterName",
          message: "The requester and capture provider are swapped",
          evidencePassage: 1,
        },
      ],
    },
    {
      ...candidate,
      fields: {
        ...candidate.fields,
        requesterName,
        requesterEmail,
        providerName,
        providerEmail,
      },
    },
    { issues: [] },
  ];
  let calls = 0;
  let reviewedRoles;
  const result = await extractBrief(
    { OPENAI_API_KEY: "mock" },
    input,
    async (_url, init) => {
      if (calls === 3) {
        const body = JSON.parse(init.body);
        reviewedRoles = JSON.parse(body.input[0].content).candidate.fields;
      }
      return response(outputs[calls++]);
    },
  );
  assert.equal(calls, 4);
  assert.equal(reviewedRoles.requesterName, requesterName);
  assert.equal(reviewedRoles.requesterEmail, requesterEmail);
  assert.equal(reviewedRoles.providerName, providerName);
  assert.equal(reviewedRoles.providerEmail, providerEmail);
  assert.equal(result.fields.requesterName, "Alice Morgan");
  assert.equal(result.fields.requesterEmail, "alice@example.test");
  assert.equal(result.fields.providerName, "Bob Davis");
  assert.equal(result.fields.providerEmail, "bob@example.test");
});

test("a correction can turn an invented confirmed appointment into tentative availability", async () => {
  const initial = intakeFor({
    title: "Store capture",
    startLocal: "2026-12-27T08:00",
    timeZone: "America/New_York",
    appointmentStatus: "confirmed",
  });
  const availability = "Tentatively around 8 AM on December 27.";
  const outputs = [
    initial,
    {
      issues: [
        {
          kind: "brief_error",
          field: "startLocal",
          message: "The source only gives a tentative arrival",
          evidencePassage: 1,
        },
      ],
    },
    intakeFor({
      title: "Store capture",
      appointmentStatus: "proposed",
      proposedTimes: availability,
    }),
    { issues: [] },
  ];
  let calls = 0;
  let finalCandidate;
  const result = await extractBrief(
    { OPENAI_API_KEY: "mock" },
    filterBrief(`Capture the store. ${availability}`),
    async (_url, init) => {
      if (calls === 3) {
        const body = JSON.parse(init.body);
        finalCandidate = JSON.parse(body.input[0].content).candidate.fields;
      }
      return response(outputs[calls++]);
    },
  );
  assert.equal(calls, 4);
  for (const fields of [finalCandidate, result.fields]) {
    assert.equal(fields.startLocal, "");
    assert.equal(fields.timeZone, "");
    assert.equal(fields.appointmentStatus, "proposed");
    assert.equal(fields.proposedTimes, availability);
  }
});

test("a correction can move an explicitly offered fee from the agreed field to the offered field", async () => {
  const initial = intakeFor({
    title: "Store capture",
    agreedFee: "275",
    currency: "USD",
    notes: "Bring the authorization letter.",
  });
  const outputs = [
    initial,
    {
      issues: [
        {
          kind: "brief_error",
          field: "agreedFee",
          message: "USD 275 was offered but not agreed",
          evidencePassage: 1,
        },
      ],
    },
    intakeFor({ title: "Store capture", offeredFee: "275", currency: "USD" }),
    { issues: [] },
  ];
  let calls = 0;
  let finalCandidate;
  const result = await extractBrief(
    { OPENAI_API_KEY: "mock" },
    filterBrief(
      "Scan the store. Offered fee: USD 275. Bring the authorization letter.",
    ),
    async (_url, init) => {
      if (calls === 3) {
        const body = JSON.parse(init.body);
        finalCandidate = JSON.parse(body.input[0].content).candidate.fields;
      }
      return response(outputs[calls++]);
    },
  );
  assert.equal(calls, 4);
  for (const fields of [finalCandidate, result.fields]) {
    assert.equal(fields.agreedFee, "");
    assert.equal(fields.offeredFee, "275");
    assert.equal(fields.currency, "USD");
    assert.equal(fields.notes, initial.fields.notes);
  }
});

test("a fee rejected by review is never restored as the missing-currency fallback", async () => {
  const project = intakeFor({ title: "Store capture" });
  const wrongFee = {
    kind: "brief_error",
    field: "offeredFee",
    message: "The quoted fee is 275",
    evidencePassage: 1,
  };
  const outputs = [
    intakeFor({ ...project.fields, offeredFee: "725", currency: "USD" }),
    {
      issues: [
        {
          kind: "source_gap",
          field: "currency",
          message: "Confirm currency",
          evidencePassage: 0,
        },
        wrongFee,
      ],
    },
    project,
    { issues: [wrongFee] },
  ];
  let calls = 0;
  let reviewedNotes;
  const run = extractBrief(
    { OPENAI_API_KEY: "mock" },
    filterBrief("Capture the store. Quoted fee: $275."),
    async (_url, init) => {
      if (calls === 3) {
        const body = JSON.parse(init.body);
        reviewedNotes = JSON.parse(body.input[0].content).candidate.fields
          .notes;
      }
      return response(outputs[calls++]);
    },
  );
  await assert.rejects(run, /review_failed/);
  assert.equal(calls, 4);
  assert.doesNotMatch(reviewedNotes, /725|USD/);
});

test("source conflicts remain confirmation items; uncorrected generation defects cannot create endless paid loops", async () => {
  for (const kind of ["source_conflict", "source_gap", "brief_error"]) {
    let calls = 0;
    const input = filterBrief(
      "Photos of stage\nDelivery Thursday or Friday, not agreed.",
    );
    const run = extractBrief({ OPENAI_API_KEY: "mock" }, input, async () =>
      response(
        ++calls % 2
          ? intakeFor({ title: "Capture" })
          : { issues: [issue(kind, "Confirm Thursday or Friday")] },
      ),
    );
    if (kind === "brief_error") await assert.rejects(run, /review_failed/);
    else
      assert.match(
        (await run).fields.unresolved,
        /Needs confirmation.*Confirm Thursday or Friday/,
      );
    assert.equal(calls, 4);
  }
});

test("review rejection, malformed findings and unknown references fail without a new inference retry", async () => {
  for (const second of [
    { issues: "okay" },
    { issues: [issue("brief_error", "SLP_999_ was missing")] },
    {
      issues: [
        {
          ...issue("source_conflict", "Conflict"),
          evidencePassage: 99,
        },
      ],
    },
  ]) {
    let calls = 0;
    await assert.rejects(
      extractBrief(
        { OPENAI_API_KEY: "mock" },
        filterBrief("Photos of stage"),
        async () =>
          response(++calls === 1 ? intakeFor({ title: "Capture" }) : second),
      ),
    );
    assert.equal(calls, 2);
  }
});

test("a review cites exact wrapped source through a passage number", async () => {
  const excerpt = "Please confirm the site\n   check-in contact.";
  const text = `Capture the lobby.\n${excerpt}`;
  const input = filterBrief(text);
  const requests = [];
  let calls = 0;
  const result = await extractBrief(
    { OPENAI_API_KEY: "mock" },
    input,
    async (_url, init) => {
      const body = JSON.parse(init.body);
      const data = JSON.parse(body.input[0].content);
      calls++;
      if (calls === 1 || calls === 3)
        return response(intakeFor({ title: "Lobby scan" }));
      requests.push({ data, schema: body.text.format.schema });
      return response({
        issues:
          calls === 2
            ? [
                {
                  kind: "source_gap",
                  field: "accessInstructions",
                  message: "Confirm the check-in contact",
                  evidencePassage: 1,
                },
              ]
            : [],
      });
    },
  );
  assert.equal(calls, 4);
  for (const { data, schema } of requests) {
    assert.deepEqual(data.briefPassages, [input.text]);
    assert.equal(schema.properties.issues.maxItems, 12);
    assert.equal(
      schema.properties.issues.items.properties.evidencePassage.maximum,
      1,
    );
  }
  assert.ok(result.fields.unresolved.includes(input.text));
});

test("review preserves private reference and Unicode boundaries in source passages", async () => {
  const secret = "Private Contact";
  const input = filterBrief(`X${"x".repeat(293)} ${secret} 🌐`, {}, [secret]);
  const token = input.privacy.entries[0].token;
  let reviewInput;
  await extractBrief({ OPENAI_API_KEY: "mock" }, input, async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.text.format.name !== "streamlion_brief_review")
      return response(intakeFor({ title: "Verified capture" }));
    reviewInput = JSON.parse(body.input[0].content);
    return response({ issues: [] });
  });
  const { briefPassages } = reviewInput;
  assert.equal(briefPassages.join(""), input.text);
  assert.ok(briefPassages.every((passage) => passage.length <= 300));
  assert.equal(
    briefPassages.filter((passage) => passage.includes(token)).length,
    1,
  );
  assert.ok(briefPassages.some((passage) => passage.includes("🌐")));
  assert.doesNotMatch(JSON.stringify(reviewInput), /Private Contact/);
});

test("a rejected final review logs only the stage and bounded reason", async (t) => {
  const { briefFailure } = await import("../../server/brief-failure.js");
  const log = t.mock.method(console, "warn", () => {});
  let calls = 0;
  await assert.rejects(
    extractBrief(
      { OPENAI_API_KEY: "mock" },
      filterBrief("Capture lobby."),
      async () => {
        calls++;
        if (calls % 2) return response(intakeFor({ title: "Capture" }));
        return response({
          issues: [
            {
              kind: "source_gap",
              field: "accessInstructions",
              message: "Private reviewer text",
              evidencePassage: calls === 2 ? 0 : 99,
            },
          ],
        });
      },
    ),
    (error) => {
      const failure = briefFailure(error);
      assert.equal(failure.errorCode, "invalid_review");
      assert.equal(failure.reviewReason, undefined);
      const diagnostic = JSON.parse(log.mock.calls[0].arguments[0]);
      assert.equal(diagnostic.reviewStage, "final");
      assert.equal(diagnostic.reviewReason, "evidence_passage");
      assert.doesNotMatch(
        JSON.stringify(diagnostic),
        /Private reviewer text|Capture lobby/,
      );
      return true;
    },
  );
  assert.equal(calls, 4);
});

test("a proposed visit and missing site contact reach final review without unconfirmed guesses", async () => {
  const source =
    "Field scan Thursday, December 3, arriving around 10 AM. Please tell us who the team should check in with.";
  const input = filterBrief(source);
  const candidate = intakeFor({
    title: "Store scan",
    scope: "Scan the store",
    proposedTimes: "Thursday, December 3, around 10 AM",
    startLocal: "2026-12-03T10:00",
    endLocal: "2026-12-03T12:00",
    timeZone: "America/New_York",
    appointmentStatus: "confirmed",
    contact1Name: "Store manager",
  });
  const gaps = [
    {
      kind: "source_gap",
      field: "timeZone",
      message: "No time zone was given",
      evidencePassage: 0,
    },
    {
      kind: "source_gap",
      field: "appointmentStatus",
      message: "Arrival was described as approximate",
      evidencePassage: 1,
    },
    {
      kind: "source_gap",
      field: "contact1Name",
      message: "The check-in contact was requested",
      evidencePassage: 1,
    },
  ];
  const requests = [];
  const result = await extractBrief(
    { OPENAI_API_KEY: "mock" },
    input,
    async (_url, init) => {
      const request = JSON.parse(JSON.parse(init.body).input[0].content);
      requests.push(request);
      if (requests.length % 2) return response(candidate);
      if (requests.length === 2) return response({ issues: gaps });
      const filled = [
        "timeZone",
        "startLocal",
        "endLocal",
        "appointmentStatus",
        "contact1Name",
      ].find((field) => request.candidate.fields[field]);
      return response({
        issues: filled
          ? [
              {
                kind: "brief_error",
                field: filled,
                message:
                  "The corrected draft still asserts an unconfirmed detail",
                evidencePassage: 1,
              },
            ]
          : [],
      });
    },
  );
  assert.equal(requests.length, 4);
  const finalCandidate = requests[3].candidate.fields;
  for (const field of [
    "timeZone",
    "startLocal",
    "endLocal",
    "appointmentStatus",
    "contact1Name",
  ]) {
    assert.equal(finalCandidate[field], "", field);
    assert.equal(result.fields[field], "", field);
  }
  assert.equal(result.fields.proposedTimes, candidate.fields.proposedTimes);
  assert.match(result.fields.unresolved, /check-in contact was requested/);
});
