import { validateFields } from "../src/project-schema.js";

export const CALENDAR_SCOPE =
  "https://www.googleapis.com/auth/calendar.events.owned";
const eventsURL =
  "https://www.googleapis.com/calendar/v3/calendars/primary/events";

function localInstant(local, timeZone) {
  const asUTC = Date.parse(local + ":00Z");
  const format = new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const wallTime = (instant) => format.format(instant).replace(" ", "T");
  // Sample both sides of offset changes. Only an exact, unique wall time can
  // be put on the calendar without guessing at a daylight-saving transition.
  const day = 86400000;
  const candidates = new Set();
  for (const sample of [asUTC - day, asUTC, asUTC + day]) {
    const offset = Date.parse(wallTime(sample) + ":00Z") - sample;
    const instant = asUTC - offset;
    if (wallTime(instant) === local) candidates.add(instant);
  }
  if (candidates.size !== 1)
    throw Error(
      "This visit time is ambiguous or does not exist in its time zone. Check the daylight saving change and enter an unambiguous time.",
    );
  return [...candidates][0];
}

export async function projectCalendarEvent(input) {
  if (
    !input ||
    typeof input.projectId !== "string" ||
    !/^[\w-]{1,100}$/.test(input.projectId)
  )
    throw Error("Invalid project ID.");
  const { title, startLocal, endLocal, timeZone, appointmentStatus } =
    validateFields({
      title: input.title,
      startLocal: input.startLocal,
      endLocal: input.endLocal,
      timeZone: input.timeZone,
      appointmentStatus: input.appointmentStatus,
    });
  if (appointmentStatus !== "confirmed" || !startLocal || !timeZone)
    throw Error(
      "Confirm the appointment and enter its start time and time zone.",
    );
  const start = localInstant(startLocal, timeZone);
  const end = endLocal ? localInstant(endLocal, timeZone) : start + 3600000;
  if (end <= start) throw Error("The visit end time must be after its start.");
  const bytes = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode("streamlion-calendar:" + input.projectId),
    ),
  );
  const id = Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return {
    id,
    summary: title,
    start: { dateTime: new Date(start).toISOString(), timeZone },
    end: { dateTime: new Date(end).toISOString(), timeZone },
    visibility: "private",
  };
}

export async function insertProjectCalendarEvent(event, request) {
  let response = await request(eventsURL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(event),
  });
  const existing = response.status === 409;
  if (existing)
    response = await request(eventsURL + "/" + event.id, { method: "GET" });
  if (!response.ok) {
    return {
      status: response.status === 403 ? 403 : 503,
      value: {
        error:
          response.status === 403
            ? "Google Calendar access is unavailable. Check the connection in StreamLion."
            : "Google Calendar hasn’t confirmed the event. You can try again.",
      },
    };
  }
  const saved = await response.json();
  if (saved.id !== event.id || saved.status === "cancelled")
    return {
      status: 409,
      value: {
        error:
          "Google Calendar could not confirm an active event for this project.",
      },
    };
  const matches =
    Date.parse(saved.start?.dateTime) === Date.parse(event.start.dateTime) &&
    Date.parse(saved.end?.dateTime) === Date.parse(event.end.dateTime) &&
    saved.start?.timeZone === event.start.timeZone &&
    saved.end?.timeZone === event.end.timeZone;
  if (!existing && !matches)
    return {
      status: 503,
      value: {
        error:
          "Google Calendar returned a different visit time. Check the calendar before retrying.",
      },
    };
  const link =
    typeof saved.htmlLink === "string" &&
    /^https:\/\/(?:www\.google\.com|calendar\.google\.com)\/calendar\//.test(
      saved.htmlLink,
    )
      ? saved.htmlLink
      : "";
  return {
    status: 200,
    value: {
      result: existing ? (matches ? "existing" : "different") : "created",
      link,
    },
  };
}
