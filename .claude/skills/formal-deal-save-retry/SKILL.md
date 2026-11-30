---
name: formal-deal-save-retry
description: Check that a retained deal field save keeps its exact Engine request on retry when changing command-feedback.mjs, field-write-reconciliation.mjs, the Deals retry controls, live-client.js, or the Worker's phase write mapping.
---

# Deal save retries

An unconfirmed phase save must reuse its original Engine request, including its deal, expected version and idempotency key. A fresh key after a lost reply can turn a retry into a second write.

## Run

From the repository root with Node 26, run:

```sh
node --test --test-timeout=5000 .claude/skills/formal-deal-save-retry/check.mts
```

[The checker](check.mts) runs all six combinations of a lost answer before or after the first commit and an explicit retry before, during or after a second deal's save. Each case also tries a duplicate while the first save is pending, a different value while the first answer is unknown, and an offline retry before reconnecting. The fixture receives the real Engine request from the app Worker. It records sends and simulates deduplication by idempotency key.

This bounds the check to two deals in one session, one ambiguous answer and one successful retry of an Engine phase patch. The at-most-once commit claim assumes Engine deduplication. The check observes the app's wire request and uses a synthetic Engine to count commits. Browser controls, timed-out transport, page reloads, actor changes and Engine storage are outside this bound. The app path exercised here retains an in-memory request for explicit retry. Verified with Node 26.12.1 in under a second.

## Code map

| Step | Implementation |
| --- | --- |
| Claim a cell and reuse its retained arguments | [`performFieldWrite` and `intentArgs`](../../../js/field-write-reconciliation.mjs), [`beginCommand` and `settleCommand`](../../../js/command-feedback.mjs) |
| Invoke the retained request | [`retryFieldWrite` and `sendFieldWrite`](../../../js/pipeline.js) supply the call the checker drives directly. |
| Deliver the Engine request | [`patchDealField` and `write`](../../../js/live-client.js), [`cutoverSave` and `nextDealSave`](../../../src/worker.js) |

## Read a failure

The test name identifies when the first reply was lost and when the retry occurred. Compare the two requests for the first deal. The key, phase and expected version must match even when the caller supplies a newer version. Check whether any additional dispatch began before the first outcome or while offline.

In a disposable checkout, change `beginCommand` to mint a new key when it reuses `current.request`. The checker must report a changed request or a lost replay. Restore the original key reuse and rerun.

## Keep it in step

Coverage confirmed at `cb4bd5ec9c7be1fe52b5c3c61f130141b239cc5a`. Read changes since that commit to the functions above. Revisit the bound if a path starts retrying automatically, persists the request, or changes the fields sent to the Engine. Rerun the checker and the mutation before updating the sync commit. Use pstack's `maintain-formal-verification-skill` after changes that skipped this check.
