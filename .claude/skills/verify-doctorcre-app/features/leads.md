# Leads

Leads lets a partner search the board, filter by owner, market, specialty or stage, and inspect a lead.

## Sub-features

`leads-search`, `leads-filter`, `leads-detail`, bounded stage lanes, Reach out.

## How to get to it (user POV)

Choose Leads in Primary navigation or open `/leads`. Use Search leads, Owner, Market, Specialty, Board stage, or a visible lead's detail control.

## Driving it with Playwright

Existing coverage: `tests/fixtures/staging-leads.spec.mjs` runs the staging assertions through `test/leads-browser-fixture.mjs` and its synthetic HTTP adapter. The Node suite also runs `test/leads-workspace.test.mjs` and the Leads browser tests.

- Require visible `#leadBoard .lead-card` and hidden `#leadBoardError` before starting.
- Search for a unique nonmatching string; require zero board cards. Clear Search leads and require the board restored. Scope assertions to `#leadBoard`; the board is the only ranked lead list.
- Choose Unclaimed in `#ownerFilter`, then clear it with All owners. Choose a populated Board stage in `#stageFilter`. Check `#leadCount` and open a matching card. Never assume staging has owner `joe`.
- Choose Show territory and require the default frame to cover Mobile, Tallahassee and Dothan. Filters and refresh keep the same camera and canvas.
- Choose a Specialty and require the board, market counts and map markers to narrow together. Clear it with All specialties. A refreshed snapshot with no matching specialty keeps the filter and shows zero matches.
- Select Quiet leads and confirm the board shows due leads. Only overdue follow-ups earn a badge. Combine Quiet leads with Owner, then use Reset filters.
- The Territory link beside the page title jumps to the market map and chips. Show territory loads the map on demand.
- Each stage starts with at most five cards. Choose Show all in its heading to scroll the full lane beneath the heading and Collapse control. Counts and search include every matching lead.
- Hover or focus a map marker. Require a readable preview with current count, place names, up to three lead titles and **Market area only**. Escape dismisses without moving focus. Filtering refreshes or removes the preview.
- Activate a multi-lead city group on the map, or a terminal cluster at zoom 11. Require the **Leads in this place** chooser and **Market area only** label. On a phone the chooser opens below the map and the marker stays in place. Open each member with mouse and Enter, compare the detail title and selected card, then close and require the same member focus and unchanged camera. Escape closes the chooser and returns focus to its marker. Filters remove excluded members. No city group offers address navigation.
- Use the selected card's `.lead-open` button. Compare `#detailTitle` to that lead's title and require visible `#leadDetail`. Use Close lead details and require it hidden.
- Open a saved `/leads?lead=…` link by registry reference or copied UUID. Both should open the same lead, including when a second copied UUID is absent from the board.
- With engine sign-in, choose **Reach out** on the lead's board card or in its detail drawer. Ask Doc opens for that lead. Check that **Started from** links to the same lead.
- Edit the recipients, subject and body, then choose **Approve and send**. **Confirmed sent** opens the exact filed email in the lead drawer. Pending and failed copies show their status. The synthetic cases in `test/doc-chat.browser.ts` cover desktop and phone in light and dark, including a second lead with the same name.

## Gotchas

The plain static preview does not supply the Leads workspace API. Use the existing routed fixture tests for populated local coverage. Claim, stage moves, and client links write records. The automated fixtures isolate those writes.

Engine sign-in sends Claim, stage moves, and confirmed client links to the engine using the board UUID. With CARR sign-in, the same routing requires both `leads-from-engine` and `deals-saves-from-engine`. An archive sends the partner's reason. `test/engine-switch.test.ts` checks the three routes, the old route before cutover, and the response to stale or unconfirmed saves.

With engine sign-in, a saved lead link at `/a/:ref` opens its Leads drawer. Saved reply links open the Home review, and missing or retired links show **This link is no longer available**. The local Worker browser suite in `test/partner-sign-in.browser.ts` covers these outcomes.

With CARR sign-in, one-tap draft links open `/a/:ref` directly in the React review screen. The app uses the Leads page gate and preserves the exact link through sign-in. Read the subject, body and planned date, then choose Approve draft. Approval records the displayed revision and sends nothing. A stale revision requires Reload draft. An unconfirmed write offers Retry approval with the same key. Unavailable or foreign links offer no approval. `test/action-link-route-check.test.mjs` verifies gating, `test/action-link-check.test.mjs` covers refusal and retry behavior, and `test/action-link-browser.test.mjs` drives synthetic review and approval at 390px and 1440px in both themes. Captures are under `out/test-artifacts/action-links/`. These tests do not prove signed-in staging or production persistence.
