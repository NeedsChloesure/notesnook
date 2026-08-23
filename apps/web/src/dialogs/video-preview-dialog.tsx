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

import { useEffect } from "react";
import { createPortal } from "react-dom";
import { Button, Flex } from "@theme-ui/components";
import { BaseDialogProps, DialogManager } from "../common/dialog-manager";
import { Close } from "../components/icons";
import { getPlatform } from "../utils/platform";
import { strings } from "@notesnook/intl";

type VideoPreviewDialogProps = BaseDialogProps<boolean> & {
  url: string;
  filename?: string;
};

export const VideoPreviewDialog = DialogManager.register(
  function VideoPreviewDialog({
    onClose,
    url,
    filename
  }: VideoPreviewDialogProps) {

    useEffect(() => {
      const previousOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";

      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Escape") onClose(false);
      };
      window.addEventListener("keydown", onKeyDown);

      return () => {
        document.body.style.overflow = previousOverflow;
        window.removeEventListener("keydown", onKeyDown);
      };
    }, [onClose]);

    return createPortal(
      <Flex
        className="video-preview-overlay"
        title={filename}
        sx={{
          position: "fixed",
          inset: 0,
          zIndex: 50000,
          flexDirection: "column",
          // dim/grey out the content behind, like other dialogs
          bg: "var(--backdrop)"
        }}
        onClick={() => onClose(false)}
      >
        <Flex
          sx={{
            justifyContent: "flex-end",
            p: 2,
            // clear native window controls on Windows/Linux desktops
            pr:
              !hasNativeTitlebar && getPlatform() !== "darwin"
                ? "calc(env(titlebar-area-width) + 8px)"
                : 2
          }}
        >
          <Button
            aria-label={strings.close()}
            title={strings.close()}
            onClick={() => onClose(false)}
            sx={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              width: 36,
              height: 36,
              p: 0,
              borderRadius: 100,
              bg: "var(--background)",
              border: "1px solid var(--border)",
              boxShadow: "menu",
              cursor: "pointer",
              ":hover": {
                bg: "var(--background-secondary)"
              }
            }}
          >
            <Close size={18} color="var(--paragraph)" />
          </Button>
        </Flex>
        <Flex
          sx={{
            flex: 1,
            alignItems: "center",
            justifyContent: "center",
            // keep the player off the bottom edge of the screen
            p: [2, 4],
            pb: [3, 5],
            pt: 2,
            overflow: "hidden"
          }}
        >
          <video
            src={url}
            controls
            autoPlay
            playsInline
            onClick={(e) => e.stopPropagation()}
            style={{
              maxWidth: "100%",
              maxHeight: "100%",
              outline: "none",
              borderRadius: "default"
            }}
          />
        </Flex>
      </Flex>,
      document.body
    );
  }
);
