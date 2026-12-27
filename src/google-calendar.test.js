import test from "node:test";
import assert from "node:assert/strict";
import { projectCalendarEvent } from "../server/google-calendar.js";

const visit = {
  projectId: "project-1",
  title: "Site visit",
  appointmentStatus: "confirmed",
  timeZone: "America/New_York",
  startLocal: "2026-07-17T09:15",
  endLocal: "2026-07-17T10:45",
};

test("Calendar keeps the visit zone and uses its summer offset and confirmed end", async () => {
  const event = await projectCalendarEvent(visit);
  assert.deepEqual(event.start, {
    dateTime: "2026-07-17T13:15:00.000Z",
    timeZone: "America/New_York",
  });
  assert.equal(event.end.dateTime, "2026-07-17T14:45:00.000Z");
  assert.equal(event.visibility, "private");
  assert.match(event.id, /^[a-v0-9]{5,1024}$/);
  const revised = await projectCalendarEvent({
    ...visit,
    startLocal: "2026-12-17T09:15",
    endLocal: "",
  });
  assert.equal(revised.id, event.id);
  assert.equal(revised.start.dateTime, "2026-12-17T14:15:00.000Z");
  assert.equal(revised.end.dateTime, "2026-12-17T15:15:00.000Z");
});

test("Calendar rejects proposed, incomplete, ambiguous and nonexistent appointments", async () => {
  await assert.rejects(
    projectCalendarEvent({ ...visit, appointmentStatus: "proposed" }),
    /Confirm the appointment/,
  );
  await assert.rejects(
    projectCalendarEvent({ ...visit, endLocal: visit.startLocal }),
    /end time must be after/,
  );
  await assert.rejects(
    projectCalendarEvent({ ...visit, timeZone: "" }),
    /explicit time zone/,
  );
  for (const startLocal of ["2026-03-08T02:15", "2026-11-01T01:15"])
    await assert.rejects(
      projectCalendarEvent({ ...visit, startLocal, endLocal: "" }),
      /ambiguous or does not exist/,
    );
});
