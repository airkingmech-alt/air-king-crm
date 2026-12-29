# Air King Front Desk

## Owner review

Sign in as the Air King CRM owner and open [Front Desk preview](https://air-king-crm.onrender.com/#/front-desk-preview). The preview receives only available Central dates and times. All sample names and addresses remain in the preview and no booking, customer, text or email is created. A microphone requires a compatible browser. Browser recognition may use the browser vendor’s speech service. Use fictional details for the review.

Try heating repair, enter “The furnace is rattling”, select an opening, then choose **Use sample details**. Review the visit, change the time, and simulate confirmation. Check weekdays, holidays, staff absences and other calendars before deciding which dates to offer. The page reads CRM work orders only. A blank day is not proof that someone is on duty.

## Integration

- The CRM owner page asks the read-only endpoint for available times. It posts those slots to the same-origin scheduler iframe, never credentials. The preview branch cannot submit a public booking.
- The public entry point is [the booking page](https://air-king-crm.onrender.com/book/). While booking is disabled, Luci can answer common scheduling questions and draft a symptom note. This browser-only mode can only direct visitors to a phone call or Air King's existing callback form. It never loads the owner calendar.
- The simple website link in `docs/air-king-service-link.html` opens this same page. As the preferred option, embed `docs/AirKingLuci.tsx` on the existing contact page as described below. Keep existing call, emergency and manual callback links in place. No CRM staff session, customer data or static secret belongs on the marketing website.
- Availability is a rolling three-week window, weekdays 8 AM–5 PM Central excluding observed federal holidays. Starts are every half hour up to 4 PM. Each visit is 60 minutes with 30 minutes of travel between jobs. Require 24 elapsed hours’ notice. An unassigned or unrecognized technician blocks both schedules. Missing times on dated visits block their whole day. Existing staff dispatch remains authoritative and can change later.
- A visitor chooses time and contact details, reviews the readback and explicitly confirms. The server retains a random single-review ticket for ten minutes. A restart or switching instances can require another review. This implementation assumes one web instance. Use a shared expiring store before scaling out. Rate limits are per instance.
- The disabled write migration rechecks availability under the same company lock as dispatch. It chooses the lighter schedule when both are free. It tries an exact customer match and never overwrites existing contact information. Booking does not imply SMS consent. Existing CRM triggers can enqueue communication events on actual booking. Recheck enabled automations before opening.
- Launch requires separate approval, installation of the gated booking migration, activation of the private database gate and a matching server opt-in. GPT-Live requires its own opt-in and a server-only credential. Never place keys in source, links, client JavaScript or logs.

## Verification

Run the project’s normal CRM checks plus the front-desk tests. Verify the private preview while signed in, and verify that the public URL returns the callback option while booking is off. Test true writes in an isolated staging database with outbound deliveries disabled before enabling production. Check duplicate confirms, same-phone retries, conflicting staff moves, skipped holidays, address matching, cancellation and voice interruptions. No production test appointments are needed.

## Contact page

Copy `docs/AirKingLuci.tsx` to the current website's `components/AirKingLuci.tsx`. In `app/contact/page.tsx`, import `{ AirKingLuci }` from `@/components/AirKingLuci` and render `<AirKingLuci />` above the existing `.form-layout` container. Leave the service form and urgent phone links in place. Verify the current site still uses `#service-request textarea[name=message]`. A note enters an empty form only after an explicit click. No form submit or notification is triggered. Cross-origin microphone use requires a browser that honors iframe microphone delegation. Test with a sample note on mobile and desktop without sending the request.

The key-free preview and callback assistant use supported English female voices on each device. “Hear Luci” works without opening the microphone. A voice choice lasts for the page session. When there is no matching voice, captions remain available. The separately gated GPT-Live session is configured for Gleam. No phone receptionist or call forwarding settings are changed.
