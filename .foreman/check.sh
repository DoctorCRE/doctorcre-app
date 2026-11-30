#!/bin/sh
set -eu

mkdir -p out
export PATH="$PWD/node_modules/.bin:$PATH"
export PYTHONDONTWRITEBYTECODE=1

node scripts/check-production-workflow.ts
tsc --noEmit -p tsconfig.json
tsc --noEmit -p tsconfig.worker.json
node scripts/check-typescript.ts
node scripts/check-cdp-fixtures.ts
knip
node --test --test-reporter=spec --test-reporter-destination=stdout --test-reporter=junit --test-reporter-destination=out/junit-1.xml "**/*.test.ts"
node scripts/prepare-offline-tour.mjs
node --test --test-reporter=spec --test-reporter-destination=stdout --test-reporter=junit --test-reporter-destination=out/junit-2.xml --test-concurrency=4 "test/*-check.test.mjs"
node scripts/check-javascript.ts
node scripts/check-client-safety.ts
node scripts/check-repository.mjs
node scripts/check-fixture-servers.mjs
node scripts/check-ui-copy.mjs *.html js src/ui css data public-shell tours test/fixtures tests/fixtures
