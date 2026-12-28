# Owner-only Calendar visit pilot

The reviewed project is saved first. In Project home, open the Maps preview and
enter the pin's street address and postal code. Compare its city and region with
the assignment and confirm any unit or entrance details with the booking. A
missing or different street or postal code blocks the Calendar write. The pilot
uses a manual review in Google Maps and does not need a Places API key. A reviewer
may supply a known Google Maps place ID, or use the full booked street address.

StreamLion saves a private event to the connected account's primary calendar.
Its Location field and the Directions links use the checked address. The event
includes the scheduled local time and time zone, a link to the project, and any
saved on-site phone, contact and arrival details. A blank end time reserves one
hour. Ambiguous or skipped daylight-saving times require correction.

Calendar stores the site confirmation with the matching event. StreamLion reads
it back when the project opens on another device. Saving a revised appointment
at the same address updates the existing event. An address change requires a
new check and clears the previous Calendar directions when Calendar is reachable.
To cancel, select Cancelled in the Visit step and save the reviewed project.
Proposed visits and drafts do not create events. When Calendar cannot confirm
a change, the project save succeeds and Project home shows the retry.

## Release and acceptance

- Review and merge the exact candidate first. Then release Cloudflare Pages
  Functions and frontend through their respective gates. There are no new
  environment variables, API keys, scope changes or D1 migrations.
- Confirm the deployed Calendar flag is `owner-only`, the existing Google Cloud
  project has Calendar API and `calendar.events.owned` configured, and both
  privacy routes explain exactly what StreamLion stores in Calendar. The
  enrolled owner and current Google account must match. Deactivating the flag
  disables consent and Calendar writes for everyone.
- On the owner's Pixel, use a synthetic project with a confirmed future time
  and two same-town branches. Check that entering the other branch displays an
  address mismatch, that only the matching address is written, and that both
  project and Calendar Directions open the matching Maps destination. Verify
  the Calendar event's Location, time zone, contact and project link.
- Reschedule and check there is one event. Change the street and check the
  original directions are removed until re-confirmed. Cancel the visit and
  verify the event is gone. Verify a proposed visit creates no event, and
  Calendar denial leaves the project available for retry.

[Calendar authorization scopes](https://developers.google.com/workspace/calendar/api/auth)
and [Maps URLs](https://developers.google.com/maps/documentation/urls/get-started).
