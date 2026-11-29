---
name: formal-phase-move
description: Check manual Engine-backed Deals board phase confirmation, delayed save replies, and versioned toast Undo when changing those paths in pipeline.js, pipeline-model.js, or the Worker.
---

# Deals board phase move

Cancel must leave the phase untouched. Undo must send the confirmed move's returned version and reverse its phase change. If a newer phase is already visible, an older save reply must leave it visible. Breaking these rules can save an unconfirmed move, undo at the wrong version, or briefly show the wrong phase.

## Run

From the repository root with Node 26, installed locked dependencies and the repo's Chromium, run:

```sh
node --test --test-timeout=35000 .claude/skills/formal-phase-move/check.mts
```

Use [the app verification skill](../verify-doctorcre-app/SKILL.md#launch) for browser setup. [The checker](check.mts) uses the app's existing synthetic fixture server, the real browser UI and the app Worker. It enumerates four schedules for one deal: cancel, confirm and undo at the saved version, confirm and undo after a newer change, and deliver the first save reply after a newer board refresh. Promises in the Engine fixture control the reply and refresh order. Verified with Node 26.12.1 and Playwright 1.64.1 Chromium in about five seconds.

A phase-only move leaves the deal-row version unchanged in this fixture, as in the Engine. The fixture rejects a phase patch whose starting phase no longer matches. The check covers the ordinary Engine-backed board move between open phases. Closed and Lost, legacy revert, the deal detail popover, automatic phase Undo, and the Engine's storage transaction are outside this bound.

## Code map

| Step | Implementation |
| --- | --- |
| Choose, cancel or confirm | [`beginMove`, `openCompletion`, `closeCompletion` and the `completionForm` handler](../../../js/pipeline.js), plus [`moveIntent` and `completionPlan`](../../../js/pipeline-model.js) |
| Apply a read or acknowledge a write | [`applyBoardSnapshot`, `sendFieldWrite` and `runMove`](../../../js/pipeline.js) |
| Undo | [`moveBack` and `runMoveBack`](../../../js/pipeline.js) send a reverse phase patch. [`nextDealSave`](../../../src/worker.js) forwards the version and phases. |

## Known failure

At the sync commit, the delayed-reply schedule fails. The fixture commits Legal and holds the response. A later move to Closing appears on the board. Both moves use the same deal-row version. When the first reply arrives, the card returns to Legal while the next refresh is still pending. The save completion only checks the legacy per-field event base, which the new-schema board does not supply. Keep the failing assertion until the board preserves Closing. [DoctorCRE issue #1817](https://github.com/DoctorCRE/doctorcre-app/issues/1817)

The other three schedules pass. In a disposable checkout, run these mutations individually. Put the name filter before the file argument. Restore the source and rerun after each mutation.

- Route the Cancel click to `completionForm.requestSubmit()`. The `--test-name-pattern=Cancel` run detects the write.
- Change `moveBack` to use `changeId - 1` in place of `changeId`. The `--test-name-pattern=Undo` run detects version 6 in the reverse patch, where it expects version 7.

## Keep it in step

Coverage confirmed at `cb4bd5ec9c7be1fe52b5c3c61f130141b239cc5a`. Read changes since that commit to the functions above, [board sync](../../../js/board-sync.mjs), and [field write reconciliation](../../../js/field-write-reconciliation.mjs). Reproduce a failure in the UI to distinguish an app regression from a fixture assumption. Update the schedule when a change adds a new point at which the app can read, paint or write. Rerun the checker and the mutation before updating the sync commit. Use pstack's `maintain-formal-verification-skill` after changes that skipped this check.
