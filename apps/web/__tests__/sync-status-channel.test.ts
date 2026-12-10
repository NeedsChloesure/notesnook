import { describe, expect, test, vi } from "vitest";
import {
  applySyncCompletedFromAnotherTab,
  createSyncStatusChannel,
  SyncCompletedMessage
} from "../src/utils/sync-status-channel";

class FakeChannel {
  peer?: FakeChannel;
  postMessage(message: unknown) {
    const event = new MessageEvent("message", { data: message });
    queueMicrotask(() => this.peer?.dispatchEvent(event));
  }
  addEventListener(type: string, listener: (event: MessageEvent) => void) {
    this.events.addEventListener(type, listener as EventListener);
  }
  close() {}
  private events = new EventTarget();
  dispatchEvent(event: Event) {
    this.events.dispatchEvent(event);
    return true;
  }
}

function channelPair() {
  const a = new FakeChannel();
  const b = new FakeChannel();
  a.peer = b;
  b.peer = a;
  return { a, b };
}

const message: SyncCompletedMessage = {
  type: "sync-completed",
  lastSynced: 1234
};

describe("sync status channel", () => {
  test("a sync completed in one tab reaches the other tab", async () => {
    const { a, b } = channelPair();
    const received: SyncCompletedMessage[] = [];
    createSyncStatusChannel(b).subscribe((m) => received.push(m));
    createSyncStatusChannel(a).announce(1234);
    await new Promise((r) => setTimeout(r, 0));
    expect(received).toEqual([message]);
  });

  test("ignores messages that are not sync completions", async () => {
    const { a, b } = channelPair();
    const received: SyncCompletedMessage[] = [];
    createSyncStatusChannel(b).subscribe((m) => received.push(m));
    a.postMessage({ type: "something-else" });
    a.postMessage({ type: "sync-completed" });
    createSyncStatusChannel(a).announce(1);
    await new Promise((r) => setTimeout(r, 0));
    expect(received).toEqual([{ type: "sync-completed", lastSynced: 1 }]);
  });

  test("clears a failed status when the shared database has nothing to send", async () => {
    const setStatus = vi.fn();
    const setLastSynced = vi.fn();
    await applySyncCompletedFromAnotherTab(message, {
      status: "failed",
      setLastSynced,
      hasUnsyncedChanges: async () => false,
      setStatus
    });
    expect(setLastSynced).toHaveBeenCalledWith(1234);
    expect(setStatus).toHaveBeenCalledWith("synced");
  });

  test("keeps a failed status while the shared database still has work", async () => {
    const setStatus = vi.fn();
    await applySyncCompletedFromAnotherTab(message, {
      status: "failed",
      setLastSynced: vi.fn(),
      hasUnsyncedChanges: async () => true,
      setStatus
    });
    expect(setStatus).not.toHaveBeenCalled();
  });

  test("does not touch other statuses", async () => {
    for (const status of ["syncing", "synced", "offline"] as const) {
      const setStatus = vi.fn();
      await applySyncCompletedFromAnotherTab(message, {
        status,
        setLastSynced: vi.fn(),
        hasUnsyncedChanges: async () => false,
        setStatus
      });
      expect(setStatus).not.toHaveBeenCalled();
    }
  });
});
