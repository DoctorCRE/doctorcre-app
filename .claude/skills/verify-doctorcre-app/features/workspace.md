# Workspace

## Sub-features

Partner desktop stage, group zoom, keyboard return, live panel retention and phone restoration.

## How to get to it (user POV)

Open `/invoices?actor=joe&ui=react` or `/invoices?actor=dell&ui=react` in the synthetic preview on a desktop viewport. Double-click a visible panel tab bar, or choose a Zoom group button. Choose Return to workspace or press Escape to restore the stage.

## Driving it with Playwright

Run `node --test test/workspace-zoom.test.mjs test/ui-host.test.mjs test/workspace-shell.test.mjs`. The zoom tests verify expanded geometry, original proportions after return, retained drafts, focus, listeners, layout updates and teardown. They also drive Joe and Dell through the actual flagged app and retain synthetic screenshots under `out/test-artifacts/workspace-zoom/`.

Open a Clients tile, then change a client’s deal state in a synthetic fixture. On the list’s next refresh, both the row status and the tile’s status chips update for the selected owner. A focused status chip keeps keyboard focus when its count arrives after the rows. `test/client-tiles.browser.ts` drives this at 390 and 1440 pixels.

## Gotchas

The flag requires a recognized partner and a desktop viewport. The phone keeps its original touch layout. Zoom changes only presentation, without saving a layout or changing split ratios. Docking, nested zoom, overview and remote persistence remain later slices.
