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
along with this program.  If not, see <http://www.gnu.org/licenses/>.
*/

import { ILogReporter, LogLevel, LogMessage } from "../types.js";

export const consoleReporter: ILogReporter = {
  write: (log) => {
    switch (log.level) {
      case LogLevel.Fatal:
        console.error(format(log));
        // TODO
        break;
      case LogLevel.Error:
        console.error(format(log));
        break;
      case LogLevel.Warn:
        console.warn(format(log));
        break;
      case LogLevel.Info:
        console.info(format(log));
        break;
      case LogLevel.Debug:
        console.debug(format(log));
        break;
      case LogLevel.Log:
        console.log(format(log));
        break;
    }
  }
};

const MILLIS: string[] = [];
for (let i = 0; i < 1000; ++i) MILLIS.push(`.${`${i}`.padStart(3, "0")}Z`);

// Log lines arrive in order, so the ISO string of the last seen second is reused.
let lastSecond = -1;
let lastSecondText = "";
function formatTime(timestamp: number) {
  const second = Math.floor(timestamp / 1000) * 1000;
  if (second !== lastSecond) {
    lastSecond = second;
    lastSecondText = new Date(second).toISOString().slice(0, 19);
  }
  return lastSecondText + MILLIS[(timestamp - second) | 0];
}

export function format(log: LogMessage) {
  const time = formatTime(log.timestamp);
  let line = `${time} | ${LogLevel[log.level].toUpperCase()} | `;
  if (log.scope) line += `[${log.scope}]: `;
  if (log.message) line += log.message + " ";
  if (log.extras) line += JSON.stringify(log.extras) + " ";
  line += `[${log.elapsed}ms] `;
  return line;
}
