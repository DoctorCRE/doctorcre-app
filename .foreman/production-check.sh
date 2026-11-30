#!/bin/sh
exec node .foreman/production-check.ts "$1" 3000
