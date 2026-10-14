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
import { Box, Button, Flex, Input, Text } from "@theme-ui/components";
import { useEffect, useRef, useState } from "react";
import { browser } from "webextension-polyfill-ts";
import { Icons } from "../components/icons";
import { Icon } from "../components/icons/icon";
import { NotePicker } from "../components/note-picker";
import { NotebookPicker } from "../components/notebook-picker";
import { TagPicker } from "../components/tag-picker";
import {
  ItemReference,
  SelectedReference,
  ClipArea,
  ClipMode,
  ClipData
} from "../common/bridge";
import { usePersistentState } from "../hooks/use-persistent-state";
import { deleteClip, getClip } from "../utils/storage";
import { useAppStore } from "../stores/app-store";
import { connectApi } from "../api";
import { FlexScrollContainer } from "../components/scroll-container";
import { DEFAULT_SETTINGS, SETTINGS_KEY } from "./settings";
import type { Config } from "@notesnook/clipper/dist/types";

const ERROR_MAP: Record<string, string> = {
  "Could not establish connection. Receiving end does not exist.":
    "Please refresh this web page and try again. If the error persists, it means you don't have the required permission."
};
const clipAreas: { name: string; id: ClipArea; icon: string }[] = [
  {
    name: "Full page",
    id: "full-page",
    icon: Icons.fullPage
  },
  {
    name: "Article",
    id: "article",
    icon: Icons.article
  },
  {
    name: "Visible area",
    id: "visible",
    icon: Icons.visible
  },
  {
    name: "Selected nodes",
    id: "selection",
    icon: Icons.selection
  }
];

const clipModes: { name: string; id: ClipMode; icon: string; pro?: boolean }[] =
  [
    {
      name: "Bookmark",
      id: "bookmark",
      icon: Icons.bookmark
    },
    {
      name: "Simplified",
      id: "simplified",
      icon: Icons.simplified
    },
    {
      name: "Screenshot",
      id: "screenshot",
      icon: Icons.screenshot,
      pro: true
    },
    {
      name: "Complete with styles",
      id: "complete",
      icon: Icons.complete,
      pro: true
    }
  ];

enum ClipperState {
  Idle = "idle",
  Working = "working",
  Selecting = "selecting",
  Error = "error"
}

const clipperButtonLabelMap: Record<ClipperState, string> = {
  [ClipperState.Working]: "Saving...",
  [ClipperState.Selecting]: "Selecting...",
  [ClipperState.Error]: "Retry save",
  [ClipperState.Idle]: "Save clip"
};

export function Main() {
  const [error, setError] = useState<string>();
  // const [colorMode, setColorMode] = useColorMode();

  const isPremium = useAppStore((s) => s.user?.pro);
  const navigate = useAppStore((s) => s.navigate);

  const [settings] = usePersistentState<Config>(SETTINGS_KEY, DEFAULT_SETTINGS);
  const [title, setTitle] = useState<string>();
  const [hasPermission, setHasPermission] = useState<boolean>(false);
  const [url, setUrl] = useState<string>();
  const [clipMode, setClipMode] = usePersistentState<ClipMode>(
    "clipMode",
    "simplified"
  );
  const [clipArea, setClipArea] = usePersistentState<ClipArea>(
    "clipArea",
    "article"
  );
  const [note, setNote] = usePersistentState<ItemReference>("note");
  const [refs, setRefs] = usePersistentState<SelectedReference[]>("refs", []);
  const [storedSelection, setStoredSelection] = useState<string>();
  const [clipperState, setClipperState] = useState<ClipperState>(
    ClipperState.Idle
  );
  const pageTitle = useRef<string>();
  const requestRef = useRef(0);

  useEffect(() => {
    (async () => {
      const [tab] = await browser.tabs.query({
        active: true,
        currentWindow: true,
        windowType: "normal"
      });

      setTitle(tab?.title ? tab.title : "Untitled");
      setUrl(tab?.url);
      pageTitle.current = tab.title;

      const stored = await getClip();
      if (typeof stored === "string" && stored) {
        setStoredSelection(stored);
      }
    })();
  }, []);

  useEffect(() => {
    (async () => {
      if (
        !isPremium &&
        (clipMode === "complete" || clipMode === "screenshot")
      ) {
        setClipMode("simplified");
        return;
      }
    })();
  }, [isPremium, clipArea, clipMode]);

  useEffect(() => {
    (async () => {
      if (!settings || !settings.corsProxy) return;
      setHasPermission(
        await browser.permissions.contains({
          origins: [`${settings.corsProxy}/*`]
        })
      );
    })();
  }, [settings]);

  function discardInFlight() {
    requestRef.current++;
  }

  function selectArea(id: ClipArea) {
    const wasSelecting = clipperState === ClipperState.Selecting;
    discardInFlight();
    setError(undefined);
    setClipperState(ClipperState.Idle);
    setClipArea(id);
    if (wasSelecting) {
      cancelSelectionMode();
    }
  }

  function selectMode(id: ClipMode) {
    const wasSelecting = clipperState === ClipperState.Selecting;
    discardInFlight();
    setError(undefined);
    setClipperState(ClipperState.Idle);
    setClipMode(id);
    if (wasSelecting) {
      cancelSelectionMode();
    }
  }

  async function cancelSelection() {
    discardInFlight();
    setError(undefined);
    setClipperState(ClipperState.Idle);
    await cancelSelectionMode();
  }

  async function discardStoredSelection() {
    discardInFlight();
    await deleteClip();
    setStoredSelection(undefined);
    setError(undefined);
    setClipperState(ClipperState.Idle);
  }

  async function save() {
    const requestId = ++requestRef.current;
    const isStale = () => requestId !== requestRef.current;

    try {
      setError(undefined);
      if (!title || !clipArea || !clipMode || !url) return;

      const config = {
        ...DEFAULT_SETTINGS,
        ...settings,
        images: isPremium,
        inlineImages: isPremium
      };

      if (clipMode === "bookmark") {
        setClipperState(ClipperState.Working);
        const data = createBookmark(url, title);
        const notesnook = await connectApi(false);
        if (isStale()) return;
        if (!notesnook) {
          setError("You are not connected to Notesnook.");
          setClipperState(ClipperState.Error);
          return;
        }
        await notesnook.saveClip({
          url,
          title,
          area: clipArea,
          mode: clipMode,
          note,
          refs,
          pageTitle: pageTitle.current,
          data
        });
        if (isStale()) return;
        await notifySaved();
        return;
      }

      if (clipArea === "selection") {
        const stored = storedSelection ?? (await getClip());
        if (typeof stored === "string" && stored) {
          setClipperState(ClipperState.Working);
          const notesnook = await connectApi(false);
          if (isStale()) return;
          if (!notesnook) {
            setError("You are not connected to Notesnook.");
            setClipperState(ClipperState.Error);
            return;
          }
          await notesnook.saveClip({
            url,
            title,
            area: clipArea,
            mode: clipMode,
            note,
            refs,
            pageTitle: pageTitle.current,
            data: stored
          });
          if (isStale()) return;
          await deleteClip();
          setStoredSelection(undefined);
          await notifySaved();
          return;
        }

        setClipperState(ClipperState.Selecting);
        await enterSelectionMode(config);
        if (isStale()) return;
        return;
      }

      setClipperState(ClipperState.Working);
      const clipData = await clip(clipArea, clipMode, config);
      if (isStale()) return;
      if (!clipData || !clipData.data) {
        throw new Error("Could not clip this page. Please try again.");
      }

      const notesnook = await connectApi(false);
      if (isStale()) return;
      if (!notesnook) {
        setError("You are not connected to Notesnook.");
        setClipperState(ClipperState.Error);
        return;
      }
      await notesnook.saveClip({
        url,
        title,
        area: clipArea,
        mode: clipMode,
        note,
        refs,
        pageTitle: pageTitle.current,
        ...clipData
      });
      if (isStale()) return;
      await notifySaved();
    } catch (e) {
      console.error(e);
      if (isStale()) return;
      if (e instanceof Error) {
        setError(e.message);
      } else if (typeof e === "string") {
        setError(e);
      } else {
        setError("Could not clip this page. Please try again.");
      }
      setClipperState(ClipperState.Error);
    }
  }

  const isWorking = clipperState === ClipperState.Working;
  const isSelecting = clipperState === ClipperState.Selecting;

  if (!hasPermission && !!settings?.corsProxy) {
    return (
      <FlexScrollContainer style={{ maxHeight: 560 }}>
        <Flex
          sx={{
            flexDirection: "column",
            p: 2,
            width: 320,
            backgroundColor: "background"
          }}
        >
          <Text
            variant="subtitle"
            sx={{ mt: 2, mb: 1, color: "icon", fontSize: "body" }}
          >
            Permission required
          </Text>
          <Text
            variant="body"
            sx={{ mt: 2, mb: 1, color: "icon", fontSize: "body" }}
          >
            Permission is required to use the CORS proxy: {settings.corsProxy}
          </Text>
          <Button
            variant="accent"
            onClick={async () => {
              if (!settings.corsProxy) return;
              setHasPermission(
                await browser.permissions.request({
                  origins: [`${settings.corsProxy}/*`]
                })
              );
            }}
          >
            Grant permission
          </Button>
        </Flex>
      </FlexScrollContainer>
    );
  }

  return (
    <FlexScrollContainer style={{ maxHeight: 560 }}>
      <Flex
        sx={{
          flexDirection: "column",
          p: 2,
          width: 320,
          backgroundColor: "background"
        }}
      >
        <Input
          sx={{
            p: "small",
            fontStyle: "italic"
          }}
          onChange={(e) => setTitle(e.target.value)}
          value={title || ""}
          placeholder="Untitled"
        />

        <Text
          variant="subtitle"
          sx={{ mt: 2, mb: 1, color: "icon", fontSize: "body" }}
        >
          Clipping area
        </Text>

        {clipAreas.map((item) => (
          <Button
            key={item.id}
            variant="icon"
            onClick={() => selectArea(item.id)}
            sx={{
              display: "flex",
              borderRadius: "default",
              textAlign: "left",
              justifyContent: "space-between",
              alignItems: "center",
              px: 1
            }}
          >
            <Flex>
              <Icon path={item.icon} color="icon" size={16} />
              <Text variant="body" sx={{ ml: 1 }}>
                {item.name}
              </Text>
            </Flex>

            {clipArea === item.id && (
              <Icon
                path={isWorking || isSelecting ? Icons.loading : Icons.check}
                size={16}
                rotate={isWorking || isSelecting}
              />
            )}
          </Button>
        ))}

        <Text
          variant="subtitle"
          sx={{ mt: 1, mb: 2, color: "icon", fontSize: "body" }}
        >
          Clipping mode
        </Text>

        {clipModes.map((item) => (
          <Button
            key={item.id}
            variant="icon"
            onClick={() => selectMode(item.id)}
            disabled={item.pro && !isPremium}
            sx={{
              display: "flex",
              borderRadius: "default",
              textAlign: "left",
              justifyContent: "space-between",
              alignItems: "center",
              px: 1
            }}
          >
            <Flex>
              <Icon path={item.icon} color="icon" size={16} />
              <Text variant="body" sx={{ ml: 1 }}>
                {item.name}
              </Text>
            </Flex>

            {clipMode === item.id && (
              <Icon
                path={isWorking || isSelecting ? Icons.loading : Icons.check}
                size={16}
                rotate={isWorking || isSelecting}
              />
            )}
          </Button>
        ))}

        {isSelecting && (
          <Flex sx={{ gap: 1, justifyContent: "space-between" }}>
            <Text
              variant="body"
              sx={{
                flex: 1,
                mt: 1,
                bg: "shade",
                color: "accent",
                p: 1,
                border: "1px solid var(--accent)",
                borderRadius: "default"
              }}
            >
              Click any element on the page to select it, then press Clip on the
              page. Reopen the clipper to save.
            </Text>
            <Text
              variant="body"
              sx={{
                mt: 1,
                bg: "background-secondary",
                p: 1,
                borderRadius: "default",
                cursor: "pointer",
                ":hover": {
                  filter: "brightness(80%)"
                }
              }}
              onClick={cancelSelection}
            >
              Cancel
            </Text>
          </Flex>
        )}

        {clipArea === "selection" &&
          storedSelection &&
          !isSelecting &&
          !isWorking && (
            <Flex sx={{ gap: 1, justifyContent: "space-between" }}>
              <Text
                variant="body"
                sx={{
                  flex: 1,
                  mt: 1,
                  bg: "shade",
                  color: "accent",
                  p: 1,
                  border: "1px solid var(--accent)",
                  borderRadius: "default",
                  cursor: "pointer",
                  ":hover": {
                    filter: "brightness(80%)"
                  }
                }}
                onClick={async () => {
                  const winUrl = URL.createObjectURL(
                    new Blob(["﻿", storedSelection], { type: "text/html" })
                  );
                  await browser.windows.create({
                    url: winUrl
                  });
                }}
              >
                Selection ready. Click here to preview.
              </Text>
              <Text
                variant="body"
                sx={{
                  mt: 1,
                  bg: "background-secondary",
                  p: 1,
                  borderRadius: "default",
                  cursor: "pointer",
                  ":hover": {
                    filter: "brightness(80%)"
                  }
                }}
                onClick={discardStoredSelection}
              >
                Discard
              </Text>
            </Flex>
          )}

        {error && (
          <Text
            variant="body"
            sx={{
              mt: 1,
              bg: "var(--background-error)",
              color: "var(--paragraph-error)",
              p: 1,
              border: "1px solid var(--border-error)",
              borderRadius: "default",
              cursor: "pointer",
              ":hover": {
                filter: "brightness(80%)"
              }
            }}
            onClick={save}
          >
            {ERROR_MAP[error] || error}
            <br />
            Click here to retry.
          </Text>
        )}

        <Text
          variant="subtitle"
          sx={{ mt: 1, mb: 2, color: "icon", fontSize: "body" }}
        >
          Organization
        </Text>

        {refs?.length ? null : (
          <NotePicker
            selectedNote={note}
            onSelected={(note) => setNote(note)}
          />
        )}
        {note ? null : (
          <>
            {refs?.length ? null : (
              <Text variant="subBody" sx={{ my: 1, textAlign: "center" }}>
                — or —
              </Text>
            )}
            <NotebookPicker
              selectedItems={refs?.filter((r) => r.type === "notebook") || []}
              onSelected={(items) =>
                setRefs((refs) => [
                  ...(refs?.filter((r) => r.type === "tag") ?? []),
                  ...(items ?? [])
                ])
              }
            />
            <Box sx={{ mt: 1 }} />
            <TagPicker
              selectedTags={refs?.filter((r) => r.type === "tag") || []}
              onSelected={(tags) =>
                setRefs((refs) => [
                  ...(refs?.filter((r) => r.type !== "tag") ?? []),
                  ...tags
                ])
              }
            />
          </>
        )}
        <Button
          variant="accent"
          sx={{ mt: 1 }}
          disabled={isWorking || isSelecting}
          onClick={save}
        >
          {clipMode === "bookmark"
            ? isWorking
              ? "Saving..."
              : "Save bookmark"
            : clipperButtonLabelMap[clipperState]}
        </Button>

        <Flex
          sx={{
            mt: 2,
            pt: 1,
            borderTop: "1px solid var(--border)",
            justifyContent: "flex-end"
          }}
        >
          <Button
            variant="icon"
            sx={{ p: 1 }}
            onClick={() => {
              navigate("/settings");
            }}
          >
            <Icon path={Icons.settings} size={16} />
          </Button>
        </Flex>
      </Flex>
    </FlexScrollContainer>
  );
}

async function notifySaved() {
  await browser.notifications?.create({
    title: "Clip saved!",
    message: "Open the Notesnook app to view the result.",
    type: "basic",
    iconUrl: browser.runtime.getURL("256x256.png"),
    isClickable: false
  });

  window.close();
}

async function getActiveTab() {
  const [tab] = await browser.tabs.query({
    active: true,
    currentWindow: true,
    windowType: "normal"
  });
  return tab;
}

async function ensureContentScript(tabId: number) {
  if (browser.scripting) {
    await browser.scripting.executeScript({
      files: ["contentScript.bundle.js"],
      target: { tabId }
    });
  } else {
    await browser.tabs.executeScript(tabId, {
      file: "contentScript.bundle.js"
    });
  }
}

async function enterSelectionMode(settings: Config) {
  const tab = await getActiveTab();
  if (!tab || !tab.id) throw new Error("No active tab found.");
  await ensureContentScript(tab.id);
  await browser.tabs.sendMessage(tab.id, {
    type: "clip",
    area: "selection",
    settings
  });
}

async function cancelSelectionMode() {
  try {
    const tab = await getActiveTab();
    if (!tab || !tab.id) return;
    await browser.tabs.sendMessage(tab.id, {
      type: "cancel-selection"
    });
  } catch {
    // tab may be gone or content script not injected; nothing to cancel
  }
}

export async function clip(
  area: ClipArea,
  mode: ClipMode,
  settings: Config = DEFAULT_SETTINGS
): Promise<ClipData | undefined> {
  const tab = await getActiveTab();
  if (!tab || !tab.id) return;

  await ensureContentScript(tab.id);

  if (area === "visible" && mode === "screenshot") {
    if (!tab.height || !tab.width) return;

    const result = await browser.tabs.captureVisibleTab(undefined, {
      format: "jpeg",
      quality: 100
    });

    return {
      data: `<img src="${result}" width="${tab.width}px" height="${tab.height}px"/>`
    };
  }

  return await browser.tabs.sendMessage(tab.id, {
    type: "clip",
    mode,
    area,
    settings
  });
}

function createBookmark(url: string, title: string) {
  const a = document.createElement("a");
  a.setAttribute("href", url);
  a.setAttribute("title", title);
  a.innerText = title;
  return a.outerHTML;
}
