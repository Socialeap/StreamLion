import { validateFields } from "../src/project-schema.js";
import {
  VISIT_ADDRESS_FIELDS,
  completeVisitAddress,
  visitAddress,
  visitAddressError,
  visitMapsURL,
} from "../src/visit-address.js";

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

async function digest(value) {
  const bytes = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
  );
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

export async function projectCalendarEvent(input, appOrigin) {
  if (
    typeof input?.projectId !== "string" ||
    !/^[\w-]{1,100}$/.test(input.projectId)
  )
    throw Error("Invalid project ID.");
  const id = await digest("streamlion-calendar:" + input.projectId);
  const action = input.action ?? "sync";
  if (!["inspect", "sync"].includes(action))
    throw Error("Invalid Calendar action.");
  if (input.appointmentStatus === "cancelled")
    return { id, action, cancelled: true };

  const suppliedFields = [
    "title",
    "startLocal",
    "endLocal",
    "timeZone",
    "appointmentStatus",
    ...VISIT_ADDRESS_FIELDS,
    "contact1Name",
    "contact1Phone",
    "contact2Name",
    "contact2Phone",
    "accessInstructions",
  ];
  const fields = validateFields(
    Object.fromEntries(suppliedFields.map((key) => [key, input[key]])),
  );
  const { title, startLocal, endLocal, timeZone, appointmentStatus } = fields;
  if (appointmentStatus !== "confirmed" || !startLocal || !timeZone)
    throw Error(
      "Confirm the appointment and enter its start time and time zone.",
    );
  const start = localInstant(startLocal, timeZone);
  const end = endLocal ? localInstant(endLocal, timeZone) : start + 3600000;
  if (end <= start) throw Error("The visit end time must be after its start.");

  const location = visitAddress(fields);
  const siteKey = completeVisitAddress(fields) ? await digest(location) : "";
  if (input.check != null) {
    const error = visitAddressError(fields, input.check);
    if (error) throw Error(error);
  }
  const appLink = new URL("/", appOrigin);
  appLink.searchParams.set("project", input.projectId);
  const escape = (value) =>
    value
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
  const contacts = [1, 2]
    .map((n) =>
      [fields[`contact${n}Name`], fields[`contact${n}Phone`]]
        .filter(Boolean)
        .join(" · "),
    )
    .filter(Boolean);
  const details = [
    contacts.length ? "On-site contact: " + contacts.join("; ") : "",
    fields.accessInstructions ? "Arrival: " + fields.accessInstructions : "",
  ]
    .filter(Boolean)
    .map(escape);

  return {
    id,
    action,
    location,
    siteKey,
    details,
    appLink: appLink.href,
    chosenPlace: input.check == null ? null : input.check.placeId || "",
    event: {
      id,
      summary: title,
      start: { dateTime: new Date(start).toISOString(), timeZone },
      end: { dateTime: new Date(end).toISOString(), timeZone },
      visibility: "private",
      status: "confirmed",
    },
  };
}

const success = (result, extra) => ({
  status: 200,
  value: { result, ...extra },
});
const failure = (status, error) => ({ status, value: { error } });

function calendarError(response) {
  if ([409, 412].includes(response.status))
    return failure(
      409,
      "The Calendar event changed while syncing. Retry to check the current event.",
    );
  if ([401, 403].includes(response.status))
    return failure(
      403,
      "Google Calendar access is unavailable. Check Connections in StreamLion.",
    );
  return failure(
    503,
    "Google Calendar hasn’t confirmed the event. You can try again.",
  );
}

function eventLink(event) {
  return /^https:\/\/(?:www\.google\.com|calendar\.google\.com)\/calendar\//.test(
    event?.htmlLink,
  )
    ? event.htmlLink
    : "";
}

function calendarMatches(saved, event) {
  return (
    saved?.id === event.id &&
    saved.status === "confirmed" &&
    saved.summary === event.summary &&
    saved.visibility === "private" &&
    saved.location === event.location &&
    saved.description === event.description &&
    Date.parse(saved.start?.dateTime) === Date.parse(event.start.dateTime) &&
    Date.parse(saved.end?.dateTime) === Date.parse(event.end.dateTime) &&
    saved.start?.timeZone === event.start.timeZone &&
    saved.end?.timeZone === event.end.timeZone &&
    saved.extendedProperties?.private?.streamlionSite ===
      event.extendedProperties.private.streamlionSite &&
    (saved.extendedProperties?.private?.streamlionPlace || "") ===
      (event.extendedProperties.private.streamlionPlace || "")
  );
}

export async function syncProjectCalendar(visit, request) {
  const url = eventsURL + "/" + visit.id;
  const response = await request(url, { method: "GET" });
  if (!response.ok && ![404, 410].includes(response.status))
    return calendarError(response);
  const saved = response.ok ? await response.json() : null;
  if (saved && saved.id !== visit.id)
    return failure(503, "Google Calendar returned a different event.");
  const active = saved && saved.status !== "cancelled";
  if (active && saved.attendees?.length)
    return failure(
      409,
      "This event has guests. Use Google Calendar to manage it.",
    );
  const condition = saved?.etag ? { "If-Match": saved.etag } : null;

  if (visit.cancelled) {
    if (!active) return success("cancelled");
    if (visit.action === "inspect") return success("pending");
    if (!condition)
      return failure(
        503,
        "Calendar could not verify the event version for cancellation.",
      );
    const deleted = await request(url + "?sendUpdates=none", {
      method: "DELETE",
      headers: condition,
    });
    return deleted.ok || [404, 410].includes(deleted.status)
      ? success("cancelled")
      : calendarError(deleted);
  }

  const properties = saved?.extendedProperties?.private || {};
  const previouslyChecked = Boolean(
    visit.siteKey && properties.streamlionSite === visit.siteKey,
  );
  const placeId =
    visit.chosenPlace ??
    (previouslyChecked ? properties.streamlionPlace || "" : "");
  if (!visit.siteKey || (!previouslyChecked && visit.chosenPlace === null)) {
    // A changed booking must never leave the old directions on the live event.
    if (
      visit.action === "sync" &&
      active &&
      (saved.location || properties.streamlionSite)
    ) {
      if (!condition)
        return failure(
          503,
          "Calendar could not verify the event version for the address change.",
        );
      const cleared = await request(url + "?sendUpdates=none", {
        method: "PATCH",
        headers: { ...condition, "Content-Type": "application/json" },
        body: JSON.stringify({
          location: "",
          description: "Address needs review in StreamLion. " + visit.appLink,
          extendedProperties: {
            private: { streamlionSite: null, streamlionPlace: null },
          },
        }),
      });
      if (!cleared.ok) return calendarError(cleared);
      const checked = await cleared.json();
      if (
        checked.id !== visit.id ||
        checked.location ||
        checked.extendedProperties?.private?.streamlionSite
      )
        return failure(
          503,
          "Calendar still shows the previous site. Retry the Calendar sync.",
        );
    }
    return success("review");
  }

  const directions = visitMapsURL(visit.location, placeId);
  const event = {
    ...visit.event,
    location: visit.location,
    description: [
      `<a href="${directions.replaceAll("&", "&amp;")}">Directions</a>`,
      ...visit.details,
      `<a href="${visit.appLink}">Open StreamLion project</a>`,
    ].join("<br>"),
    extendedProperties: {
      private: {
        streamlionSite: visit.siteKey,
        streamlionPlace: placeId || null,
      },
    },
  };
  if (calendarMatches(saved, event))
    return success("synced", { directions, link: eventLink(saved) });
  if (visit.action === "inspect")
    return active && previouslyChecked
      ? success("pending", { directions })
      : success("review");
  if (saved && !condition)
    return failure(
      503,
      "Calendar could not verify the event version for this update.",
    );

  const { id, ...changes } = event;
  const endpoint = saved ? url : eventsURL;
  const write = await request(endpoint + "?sendUpdates=none", {
    method: saved ? "PATCH" : "POST",
    headers: { ...condition, "Content-Type": "application/json" },
    body: JSON.stringify(
      saved
        ? changes
        : {
            ...event,
            extendedProperties: {
              private: Object.fromEntries(
                Object.entries(event.extendedProperties.private).filter(
                  ([, value]) => value != null,
                ),
              ),
            },
          },
    ),
  });
  if (!write.ok) return calendarError(write);
  const confirmed = await write.json();
  if (!calendarMatches(confirmed, event))
    return failure(
      503,
      "Google Calendar returned a different visit. Retry to verify its address and time.",
    );
  return success("synced", { directions, link: eventLink(confirmed) });
}
