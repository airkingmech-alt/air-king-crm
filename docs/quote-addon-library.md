# Quotes: editable add-on library

- From **Quotes**, owners/admins with quote access can open **Add-on Library** and create, edit, or delete reusable services. The service name is required, description optional, and a blank default price means staff enter it on the quote. Enter 0 explicitly for a no-charge offer.
- In **New Quote**, staff can pick any saved service or add a one-time service. Names, descriptions and installed prices are editable on each quote without changing the library. The options are not preselected or included in the base equipment price.
- An existing draft's **Edit Quote** dialog starts from its own saved add-ons and can add, edit or remove them. Changing the library never changes that copy. Sent or accepted quotes cannot change their offered add-on list. Use the existing revision process for approved work. New-house and fixed-service initial builders are unchanged; the saved draft proposal has the editor.
- The two RedLINK templates remain separate and have no default installed price. The library does not choose a thermostat model for an existing job or change any draft on deployment.

## Release checklist

For review only until approved for production. Apply the additive editable quote add-on library migration before enabling the app code (the existing app ignores the new table). Migration adds a service-only table and a draft-only snapshot guard, and expands the existing version-checked editor by one field. It aborts rather than overwriting an unexpectedly changed database function. No backfill or historical quote update. Follow the existing deployment pipeline; verify the actual deployed commit and the signed-in Quotes screen. Do not save a synthetic record in production. A missing or unreachable library produces a visible error; staff can still add a one-time item to a new draft. Do not turn off security guards to work around deployment issues.

Tests: `npm run release:check` and `CHROMIUM_PATH=/path/to/chromium node tests/manual-options-browser.mjs` (synthetic data only).
