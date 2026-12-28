import test from "node:test";
import assert from "node:assert/strict";
import {
  projectCalendarEvent,
  syncProjectCalendar,
} from "../server/google-calendar.js";

const visit = {
  projectId: "project-1",
  title: "Site visit",
  appointmentStatus: "confirmed",
  timeZone: "America/New_York",
  startLocal: "2026-07-17T09:15",
  endLocal: "2026-07-17T10:45",
  address: "42 Main Street",
  city: "Fixtureville",
  region: "NY",
  postal: "10001",
  address2: "Unit B",
  contact1Name: "On-site contact",
  contact1Phone: "555-0100",
  accessInstructions: "Door B <north>",
};
const check = {
  street: "42 MAIN STREET",
  postal: "10001",
  placeId: "fixture-place",
};
const prepare = (overrides) =>
  projectCalendarEvent({ ...visit, ...overrides }, "https://app.example");

test("Calendar preserves the visit zone, summer offset and confirmed end", async () => {
  const { event } = await prepare();
  assert.deepEqual(event.start, {
    dateTime: "2026-07-17T13:15:00.000Z",
    timeZone: "America/New_York",
  });
  assert.equal(event.end.dateTime, "2026-07-17T14:45:00.000Z");
  assert.equal(event.visibility, "private");
  assert.match(event.id, /^[a-v0-9]{5,1024}$/);
  const revised = (
    await prepare({ startLocal: "2026-12-17T09:15", endLocal: "" })
  ).event;
  assert.equal(revised.id, event.id);
  assert.equal(revised.start.dateTime, "2026-12-17T14:15:00.000Z");
  assert.equal(revised.end.dateTime, "2026-12-17T15:15:00.000Z");
});

test("Calendar rejects incomplete visits and a different branch in the same town", async () => {
  await assert.rejects(
    prepare({ appointmentStatus: "proposed" }),
    /Confirm the appointment/,
  );
  await assert.rejects(
    prepare({ endLocal: visit.startLocal }),
    /end time must be after/,
  );
  await assert.rejects(prepare({ timeZone: "" }), /explicit time zone/);
  await assert.rejects(
    prepare({ check: { ...check, street: "420 Main Street" } }),
    /differs from the booking/,
  );
  await assert.rejects(prepare({ postal: "", check }), /postal code/);
  await assert.doesNotReject(
    prepare({
      postal: "10001-4321",
      check: { ...check, street: "42 Main St." },
    }),
  );
  await assert.rejects(
    prepare({
      postal: "10001-4321",
      check: { ...check, postal: "10001-9999" },
    }),
    /differs from the booking/,
  );

  for (const startLocal of ["2026-03-08T02:15", "2026-11-01T01:15"])
    await assert.rejects(
      prepare({ startLocal, endLocal: "" }),
      /ambiguous or does not exist/,
    );
});

test("Calendar attaches the checked site, updates one event, clears old directions and cancels", async () => {
  const methods = [];
  let existing;
  const request = async (url, { method, headers, body }) => {
    methods.push(method);
    if (method === "GET")
      return existing
        ? Response.json(existing)
        : new Response(null, { status: 404 });
    if (method !== "POST") {
      assert.match(url, new RegExp(existing.id));
      assert.equal(headers["If-Match"], existing.etag);
    }
    if (method === "DELETE") {
      existing = { id: existing.id, status: "cancelled", etag: "deleted" };
      return new Response(null, { status: 204 });
    }
    existing = {
      ...existing,
      ...JSON.parse(body),
      etag: String(methods.length),
      htmlLink: "https://calendar.google.com/calendar/event?eid=fixture",
    };
    return Response.json(existing);
  };
  const sync = async (overrides) =>
    (await syncProjectCalendar(await prepare(overrides), request)).value;
  assert.equal((await sync()).result, "review");
  assert.deepEqual(methods, ["GET"]);
  const added = await sync({ check });
  assert.equal(added.result, "synced");
  const id = existing.id;
  const destination = "42 Main Street, Unit B, Fixtureville, NY, 10001";
  assert.equal(existing.location, destination);
  assert.equal(existing.attendees, undefined);
  assert.equal(
    new URL(added.directions).searchParams.get("destination"),
    destination,
  );
  assert.equal(
    new URL(added.directions).searchParams.get("destination_place_id"),
    "fixture-place",
  );
  assert.ok(
    existing.description.includes(added.directions.replaceAll("&", "&amp;")),
  );
  assert.match(existing.description, /On-site contact · 555-0100/);
  assert.match(existing.description, /Door B &lt;north&gt;/);
  assert.match(
    existing.description,
    /https:\/\/app.example\/\?project=project-1/,
  );
  assert.deepEqual(await sync({ action: "inspect" }), added);
  assert.equal(
    (await sync({ startLocal: "2026-07-17T10:00" })).result,
    "synced",
  );
  assert.equal(existing.id, id);
  assert.equal(existing.start.dateTime, "2026-07-17T14:00:00.000Z");
  assert.equal((await sync({ address: "420 Main Street" })).result, "review");
  assert.equal(existing.location, "");
  assert.doesNotMatch(existing.description, /maps\/dir/);
  assert.equal(
    (await sync({ appointmentStatus: "cancelled" })).result,
    "cancelled",
  );
  assert.equal(
    (await sync({ appointmentStatus: "cancelled" })).result,
    "cancelled",
  );
  assert.equal(methods.filter((method) => method === "POST").length, 1);
  assert.equal(methods.filter((method) => method === "DELETE").length, 1);
});

test("A competing Calendar edit and a wrong-location readback cannot report sync", async () => {
  const checked = await prepare({ check });
  const existing = {
    ...checked.event,
    location: "420 Main Street",
    htmlLink: "https://calendar.google.com/calendar/event?eid=fixture",
    etag: '"fixture"',
  };
  let rejected = true;
  const request = async (_url, { method, headers, body }) => {
    if (method === "GET") return Response.json(existing);
    assert.equal(method, "PATCH");
    assert.equal(headers["If-Match"], existing.etag);
    return rejected
      ? new Response(null, { status: 412 })
      : Response.json({
          ...existing,
          ...JSON.parse(body),
          location: existing.location,
        });
  };
  assert.equal((await syncProjectCalendar(checked, request)).status, 409);
  rejected = false;
  const mismatch = await syncProjectCalendar(checked, request);
  assert.equal(mismatch.status, 503);
  assert.match(mismatch.value.error, /returned a different visit/);
});
