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
import net from "node:net";

// Forwards 127.0.0.1:<port> to <target>:<port>, so the e2e suite's hard-coded
// localhost dev hosts reach a docker stack whose ports are published on the
// CI host instead of inside the job container.
//
// Usage: node port-forward.mjs <target-host> <port> [port ...]

const [target, ...portArgs] = process.argv.slice(2);
if (!target || portArgs.length === 0) {
  console.error("usage: node port-forward.mjs <target-host> <port> [port ...]");
  process.exit(2);
}

for (const port of portArgs.map(Number)) {
  const server = net.createServer((client) => {
    const upstream = net.connect(port, target);
    client.pipe(upstream).pipe(client);
    client.on("error", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
  });
  server.on("error", (error) => {
    console.error(`port ${port}: ${error.message}`);
    process.exit(1);
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(`forwarding 127.0.0.1:${port} -> ${target}:${port}`);
  });
}
