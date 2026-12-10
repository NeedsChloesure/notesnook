/*
This file is part of the Notesnook project (https://notesnook.com)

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

export type SyncStatusKey =
  | "synced"
  | "syncing"
  | "conflicts"
  | "failed"
  | "completed"
  | "offline"
  | "disabled";

export type SyncCompletedMessage = {
  type: "sync-completed";
  lastSynced: number;
};

const CHANNEL_NAME = "notesnook-sync-status";

type Channel = {
  postMessage(message: unknown): void;
  addEventListener(
    type: "message",
    listener: (event: MessageEvent) => void
  ): void;
  close(): void;
};

/**
 * Tabs of the same browser share one database and one device id, so the sync
 * server never sends a `triggerSync` for work that another tab uploaded. This
 * channel tells the other tabs that a sync finished. Without it a tab that
 * showed "Sync failed" keeps showing it, and is never asked to sync again.
 */
export function createSyncStatusChannel(channel?: Channel | null) {
  const target =
    channel !== undefined
      ? channel
      : typeof BroadcastChannel !== "undefined"
      ? new BroadcastChannel(CHANNEL_NAME)
      : null;

  return {
    announce(lastSynced: number) {
      const message: SyncCompletedMessage = { type: "sync-completed", lastSynced };
      target?.postMessage(message);
    },
    subscribe(listener: (message: SyncCompletedMessage) => void) {
      target?.addEventListener("message", (event: MessageEvent) => {
        const data = event.data as Partial<SyncCompletedMessage> | undefined;
        if (data?.type === "sync-completed" && typeof data.lastSynced === "number")
          listener(data as SyncCompletedMessage);
      });
    },
    close() {
      target?.close();
    }
  };
}

/**
 * Applies a sync that finished in another tab. A failed status is cleared only
 * when the shared database really has nothing left to send, so the indicator
 * keeps telling the truth.
 */
export async function applySyncCompletedFromAnotherTab(
  message: SyncCompletedMessage,
  state: {
    status: SyncStatusKey;
    setLastSynced: (lastSynced: number) => void;
    hasUnsyncedChanges: () => Promise<boolean>;
    setStatus: (status: SyncStatusKey) => void;
  }
) {
  state.setLastSynced(message.lastSynced);
  if (state.status !== "failed") return;
  if (await state.hasUnsyncedChanges()) return;
  state.setStatus("synced");
}
