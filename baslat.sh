#!/bin/sh
# Agent Flow: tum projeler, hook'suz, telemetrisiz. Adres: http://127.0.0.1:3001
cd "$(dirname "$0")" || exit 1
export AGENT_FLOW_TELEMETRY=false DO_NOT_TRACK=1
exec node app/dist/app.js --no-hooks --no-open --workspace "$HOME" "$@"
