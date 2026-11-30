# Home

Home at `/` shows **Reminders**, **In motion and waiting**, and **Today's meetings** in a responsive grid. Open a card by its title. Each tile previews five cards. **See all** expands the tile's remaining work. Empty tiles and finished work stay off Home.

In **Settings → Open on**, choose Home, Deals, or Calendar for this browser on this device. Home is the default. A fresh visit to the bare app URL uses the saved choice. Links, reloads, and Back and Forward keep their destinations. Run `node --test test/settings-navigation.browser.ts` to check the setting and launch at 1440px and 390px.

Run `node --test test/home-sections-browser.test.mjs` against synthetic data at 390px and 1440px in both themes. Check that a 90-character action title appears in full on the first card view, with no type label above it. Check that a scheduled refresh adds and removes cards while retaining the scroll position, active control, and unsaved review text. Set `HOME_GRID_SCREENSHOTS` to retain the four captures.

Open a suggestion or reply-draft link at `/inbox/card/:item_id` without loading Home. Check that all the card's decisions are actionable and the email thread appears once. Reopen a dropped or replaced draft and check its saved disposition and reason. Open the same link as the other partner and require an unavailable message with no review text. The Home browser suite covers both widths and the existing `/?card=` link.

On a filing review with DoctorCRE sign-in, **Ask Doc** opens a draft question about the exact message under review. The partner still chooses where to file the email or dismisses the review. The browser test in `test/doc-chat.browser.ts` uses an email between two other messages and checks the request Doc receives.

Open a meeting to check its time, attendees, deal link, and any outcome review. Verify that earlier outcomes appear in Reminders and that a calendar failure keeps the last successful calendar and the other tiles visible. Set `HOME_MEETING_SCREENSHOTS` to retain the four meeting captures.

The Home routing cases in `test/partner-sign-in.browser.ts` exercise the app Worker in CARR sign-in mode. Home and the Deals frame load from the engine even when the former Home and Frame switch values are invalid or their lookups would hang. If the dashboard read fails, use **Retry** in its error message. A failed refresh keeps the previously loaded cards visible.

## Inline reviews and reply recovery

Open a Home card with an inline review by its title. Check that the review shows the selected record and offers only the actions available for that version. For a task, complete it and verify that **Undo** restores it. For a reply, check the recipients, subject, and message. **Save draft** keeps the reply as a draft. Sending requires explicit submission. Check that Fact review cards offer no inline review and that cards without a review reference keep their existing links. Verify that a version conflict keeps the edits and requires a fresh review, and that retrying an uncertain write keeps the original request. `test/home-inline-review-browser.test.mjs` covers these checks.

On engine-backed Home, edit the subject and message of a pending reply. Use **Close review** on desktop or **Back** on phones, reopen the card, and reload the tab. Both edits should return for the same draft during the verified session. If a newer saved revision arrives, check that Home shows it alongside **Your unsaved edit**. Verify that saving, sending, dropping, signing out, and switching partners clear the recovered edits. `test/home-sections-browser.test.mjs` exercises recovery with synthetic mailbox data.

## Walkthrough

The shared walkthrough runs in `test/w1-shell-browser.test.mjs`. Open the account avatar, then How DoctorCRE works. Next and Back explain the highlighted real Home, Deals, Leads, and available Call Mode controls. The Call Mode step is omitted when its local companion is unavailable. Done, Skip walkthrough, or Escape closes the guide and returns focus to the avatar. Reopening starts at Home. Run at 390px and 1440px, require visible highlighted targets without overlap, then repeat with reduced motion. The guide must not build or load Call Mode. The reduced-motion case also resizes the guide to a phone and checks session invalidation. Screenshots stay under `out/test-artifacts/walkthrough/`. After verified sign-in, the guide also opens on the first Home visit for each partner in this browser. A bounded presentation preference remembers that it was shown, including when skipped, and survives theme changes and sign-out. Deep links wait until Home, and fixture pages remain on demand. The browser tests cover both partners, Help replay, storage denial and revocation during the lazy load. First-use state is local to this browser; clearing site data or using another browser starts it again. Joe’s content review and Dell’s subsequent review remain separate work.

## Review workflows

At desktop width and 390px, open an old `/review-workflows` bookmark with a query and fragment. The guidance should link to Home, Deals and Calendar. Follow Home and check that the dashboard loads. The browser cases in `test/partner-sign-in.browser.ts` also exercise the old bookmark under synthetic CARR sign-in.

Home’s Deals heading reads the open local count from `review.open_deals.count`. In `test/home-columns.browser.ts`, verify that an unplaced deal still contributes to Monday review progress but not to the published revision 2 open count. If the engine cannot supply the count, the heading says it is unavailable and review progress still shows.
