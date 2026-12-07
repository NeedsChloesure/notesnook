/*
This file is part of the Notesnook project (https://notesnook.com/)

Copyright (C) 2023 Streetwriters (Private) Limited

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU General Public License for more details.

You should have received a copy of the GNU General Public License
along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/
import { readFileSync } from "node:fs";
import net from "node:net";

// Prints the docker daemon to hand to the job, as tcp://<default-gateway>:2375.
//
// On a runner whose job containers are started by a docker-in-docker daemon,
// that daemon listens on 0.0.0.0:2375 inside its own network namespace, so from
// here it is the gateway of the job container's default route. Deriving it at
// runtime keeps the daemon out of the runner's global config: only a workflow
// that asks for it (like this one) uses it.
//
// Exit status is 1 when nothing answers, so the caller can fall back to a run
// without docker.
//
// Usage: node find-docker-host.mjs [--gateway]
//   --gateway  print only the address, without probing the daemon

const DOCKER_PORT = 2375;

const routes = readFileSync("/proc/net/route", "utf8")
  .trim()
  .split("\n")
  .slice(1)
  .map((line) => line.trim().split(/\s+/))
  .filter((fields) => fields.length > 2);

// destination 00000000 is the default route; its gateway is a little-endian hex
// address, so the bytes come back in reverse order.
const defaultRoute = routes.find((fields) => fields[1] === "00000000");
if (!defaultRoute) {
  console.error("no default route");
  process.exit(1);
}

const gateway = defaultRoute[2]
  .match(/../g)
  .reverse()
  .map((byte) => parseInt(byte, 16))
  .join(".");

if (process.argv.includes("--gateway")) {
  console.log(gateway);
  process.exit(0);
}

const socket = net.connect({ host: gateway, port: DOCKER_PORT });
socket.setTimeout(5000);
socket.on("connect", () => {
  socket.end();
  console.log(`tcp://${gateway}:${DOCKER_PORT}`);
});
socket.on("timeout", () => {
  console.error(`no docker daemon at ${gateway}:${DOCKER_PORT} (timed out)`);
  process.exit(1);
});
socket.on("error", (error) => {
  console.error(
    `no docker daemon at ${gateway}:${DOCKER_PORT} (${error.code})`
  );
  process.exit(1);
});
