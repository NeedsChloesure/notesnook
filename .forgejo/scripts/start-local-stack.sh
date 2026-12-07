#!/usr/bin/env bash
# This file is part of the Notesnook project (https://notesnook.com/)
#
# Copyright (C) 2023 Streetwriters (Private) Limited
#
# This program is free software: you can redistribute it and/or modify
# it under the terms of the GNU General Public License as published by
# the Free Software Foundation, either version 3 of the License, or
# (at your option) any later version.
#
# This program is distributed in the hope that it will be useful,
# but WITHOUT ANY WARRANTY; without even the implied warranty of
# MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
# GNU General Public License for more details.
#
# You should have received a copy of the GNU General Public License
# along with this program.  If not, see <https://www.gnu.org/licenses/>.

# Starts a throwaway self-hosted Notesnook server (streetwriters/notesnook-sync-server)
# inside a CI job, so the suites can run against it instead of an account on the
# hosted instance. Nothing here is persistent: the stack is removed with
# `docker compose down -v` at the end of the job.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
stack_dir="${STACK_DIR:-/tmp/notesnook-server}"
project="notesnook-server"
# ports the tests talk to: sync API, monograph, SSE, identity, attachments
api_port=5264
ports=(5264 6264 7264 8264 9000)
# the four services that track :latest upstream; silo and mc are pinned by the
# compose file itself and are deliberately left alone
services=(notesnook-server identity-server sse-server monograph-server)
images=(
  streetwriters/notesnook-sync:latest
  streetwriters/identity:latest
  streetwriters/sse:latest
  streetwriters/monograph:latest
)

die() {
  echo "$*" >&2
  exit 1
}

# Job containers on this runner are started by the runner's dind daemon, which
# answers on the job container's default gateway. Discover it here rather than
# in the workflow so both test jobs share one implementation, and export it for
# the steps that come after this script (the teardown needs it too).
if [ -z "${DOCKER_HOST:-}" ]; then
  DOCKER_HOST="$(node "$repo_root/.forgejo/scripts/find-docker-host.mjs")" ||
    die "no docker daemon is reachable from this job, so the local stack cannot be started"
  export DOCKER_HOST
  [ -n "${GITHUB_ENV:-}" ] && echo "DOCKER_HOST=$DOCKER_HOST" >>"$GITHUB_ENV"
  echo "using the docker daemon at $DOCKER_HOST"
fi
# The daemon's host is also where the stack's published ports land; the job
# container reaches them there, not on localhost.
gateway="${DOCKER_HOST#tcp://}"
gateway="${gateway%%:*}"

command -v docker >/dev/null 2>&1 ||
  die "docker is not available inside this job, so the local stack cannot be started"
docker info >/dev/null 2>&1 ||
  die "the docker daemon is not reachable from this job, so the local stack cannot be started"

rm -rf "$stack_dir"
git clone --depth 1 --quiet \
  https://github.com/streetwriters/notesnook-sync-server "$stack_dir" ||
  die "could not clone notesnook-sync-server"

# The upstream .env template leaves the API secret and the Silo (S3)
# credentials empty; everything else can keep its localhost defaults because
# the client tests resolve the dev hosts to localhost:* in NODE_ENV=development.
cat >"$stack_dir/.env" <<EOF
INSTANCE_NAME=notesnook-local
NOTESNOOK_API_SECRET=$(openssl rand -hex 32)
DISABLE_SIGNUPS=false
SMTP_USERNAME=
SMTP_PASSWORD=
SMTP_HOST=
SMTP_PORT=
TWILIO_ACCOUNT_SID=
TWILIO_AUTH_TOKEN=
TWILIO_SERVICE_SID=
NOTESNOOK_CORS_ORIGINS=
KNOWN_PROXIES=
NOTESNOOK_APP_PUBLIC_URL=http://localhost:3000
MONOGRAPH_PUBLIC_URL=http://localhost:6264
AUTH_SERVER_PUBLIC_URL=http://localhost:8264
ATTACHMENTS_SERVER_PUBLIC_URL=http://localhost:9000
NOTESNOOK_API_PUBLIC_URL=http://localhost:5264
MINIO_ROOT_USER=notesnook-ci
MINIO_ROOT_PASSWORD=notesnook-ci-secret
EOF

cd "$stack_dir"

# A dind image store keeps whatever tag it pulled last, so :latest has to be
# pulled explicitly or the suite quietly runs against a stale server build.
pull_failed=""
for service in "${services[@]}"; do
  echo "pulling $service ..."
  if ! docker compose pull --quiet "$service"; then
    pull_failed="$pull_failed $service"
  fi
done
if [ -n "$pull_failed" ]; then
  # Do not fail on a registry rate limit: a cached image is better than no run,
  # but say it loudly and print the digests below so the log shows what ran.
  echo "::warning::docker compose pull failed for:$pull_failed (registry rate limit or network); the cached images below are what this run uses"
fi

report_images() {
  local image digest created
  for image in "${images[@]}"; do
    digest="$(docker image inspect --format '{{if .RepoDigests}}{{index .RepoDigests 0}}{{else}}<no repo digest>{{end}}' "$image" 2>/dev/null || true)"
    created="$(docker image inspect --format '{{.Created}}' "$image" 2>/dev/null || true)"
    echo "using $image | ${digest:-<missing>} | built ${created:-<missing>}"
  done
}

docker compose up -d

echo "images in use:"
report_images

healthy() {
  local host="$1"
  curl -fsS -m 2 "http://$host:$api_port/version" >/dev/null 2>&1
}

echo "waiting for the sync API on http://localhost:$api_port ..."
for _ in $(seq 1 90); do
  if healthy localhost; then
    echo "the stack is up and reachable on localhost"
    exit 0
  fi
  sleep 2
done

# The job runs in a container of its own when the runner uses its docker
# backend, so the ports published on the host are not localhost from here.
# Forward them onto localhost instead of teaching the client about the host's
# address: packages/core hard-codes the dev hosts as localhost:<port>.
if [ -n "${gateway:-}" ] && curl -fsS -m 2 "http://$gateway:$api_port/version" >/dev/null 2>&1; then
  echo "the stack is reachable on $gateway, forwarding its ports to localhost"
  nohup node "$repo_root/.forgejo/scripts/port-forward.mjs" "$gateway" "${ports[@]}" \
    >/tmp/port-forward.log 2>&1 &
  echo $! >/tmp/port-forward.pid
  for _ in $(seq 1 30); do
    if healthy localhost; then
      echo "the stack is up (forwarded from $gateway)"
      exit 0
    fi
    sleep 1
  done
  cat /tmp/port-forward.log >&2 || true
fi

echo "the stack did not become healthy" >&2
docker compose -p "$project" ps >&2 || true
docker compose -p "$project" logs --tail=50 >&2 || true
exit 1
