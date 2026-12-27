# Google Calendar project confirmation

With Calendar connected, saving a reviewed project whose appointment is Confirmed
creates a private event on the signed-in Google account's primary calendar.
Drafts and proposed visits stay off the calendar. The event uses the confirmed
end when supplied and a one-hour block otherwise. A visit during an ambiguous
or skipped daylight-saving time needs an unambiguous local time before it can
be added.

If Calendar cannot confirm the write, the project save still succeeds and the
project home offers a retry. A stable event ID prevents a retry from creating a
second event. An existing event at a different time is linked for manual
rescheduling. This release creates events and leaves cancellation and
rescheduling in Google Calendar. Previously saved projects can be added
individually from their project home.

## Release and acceptance

- Review the frontend confirmation and Connections changes, both privacy-page
  copies, and the Cloudflare Pages Function and Google Calendar client on the
  exact candidate. D1 schema and existing OAuth callback URL stay the same.
- After approval, use the existing StreamLion Google Cloud project. Enable the
  Google Calendar API and add
  `https://www.googleapis.com/auth/calendar.events.owned` to the OAuth consent
  configuration. Complete any Google verification required for the intended
  audience. Calendar requests its own opt-in grant in Connections, scoped to
  the current StreamLion Google session. No new client or secret is required.
- Verify the approved merged SHA before Cloudflare release. Ship the Pages
  Functions and frontend from that source. Keep `ENABLE_GOOGLE_CALENDAR` unset
  until Google setup, privacy copy and production activation are approved. Set
  it to `owner-only` for the consent demo. The live owner enrollment and verified
  Google session must match. Other users cannot start consent or create events.
  Remove the flag to disable Calendar for everyone. A separate reviewed release
  is required for broader access after Google approves the scope.
- Verify the served revision and both privacy routes. In an authorized test
  account on the deployed origin, connect Calendar, save a synthetic confirmed
  visit in a different time zone from the device, and check the exact start,
  end and time zone in Google Calendar. Save again and verify there is one
  event. Try a proposed visit, Calendar denial and disabling Calendar. Verify
  that project saves still work, and delete the synthetic event in Calendar
  when the test is complete.

[Google Calendar scope reference](https://developers.google.com/workspace/calendar/api/auth)
and [event creation reference](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert).
