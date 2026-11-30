---
name: formal-board-refresh
description: Check Deals board refresh ordering when changing board reads, forced refreshes, snapshot application, or confirmed local writes in board-sync.mjs, pipeline.js, or app.js.
---

# Deals board refresh ordering

A refresh must preserve each deal's confirmed phase and an abandoned read must never repaint the board. A violation can move a card back after a partner has already seen it move.

## Run

From the repository root with Node 26, run:

```sh
node --test --test-timeout=5000 .claude/skills/formal-board-refresh/check.mts
```

[The checker](check.mts) drives the real coordinator through all 90 orders of two reads and two local confirmations. Each read captures the fixture's committed phases at issue time. A forced refresh starts after the first read starts. Each response follows its own request. The two deal IDs each receive one phase save, independently of the reads. The checker compares both rendered rows with the committed values after each accepted response.

This bound covers successful reads with both deals present. It treats notification of a confirmed save as synchronous. Queued refresh callers, response errors, session changes, the feed, drawers, and backend visibility after commit need separate coverage. Node runs the schedules against the implementation directly and requires no additional verifier. Verified with Node 26.12.1 in under a second.

## Code map

| Schedule event | Implementation |
| --- | --- |
| Start or replace a read | [`refreshBoard` and `startBoardRead`](../../../js/board-sync.mjs) |
| Confirm a phase | [`confirmLocalWrite`](../../../js/pipeline.js) and [`noteLocalWrite`](../../../js/board-sync.mjs) |
| Deliver a response | The ticket guard and `mergeBoardSnapshot` in [`board-sync.mjs`](../../../js/board-sync.mjs). [`applyBoardSnapshot`](../../../js/pipeline.js) consumes the result. |

## Read a failure

The assertion prints the event prefix leading to the break. A paint-count failure means a response reached the renderer at the wrong time. A row comparison failure means a refresh replaced a confirmed phase or applied it to the wrong deal. Check the issue-time snapshot assumption against the read path before attributing a failure to the coordinator.

In a disposable checkout, omit the ticket guard in `startBoardRead` to reproduce the paint-count failure. Change `hold.at > startedAt` in `mergeBoardSnapshot` to `hold.at < startedAt` to reproduce the row failure. Restore the source and rerun after each mutation.

## Keep it in step

Coverage confirmed at `cb4bd5ec9c7be1fe52b5c3c61f130141b239cc5a`. Read changes since that commit to the functions above and the board consumer in [`app.js`](../../../js/app.js). Update the event orders when a change adds an interleaving or changes when a read or save takes effect. Rerun the checker and one mutation before updating the sync commit. Use pstack's `maintain-formal-verification-skill` after changes that skipped this check.
