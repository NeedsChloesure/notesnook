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

import Dialog from "../components/dialog";
import { Profile } from "@notesnook/core";
import AvatarEditor from "react-avatar-editor";
import { Button, Flex, Slider, Text } from "@theme-ui/components";
import { User } from "../components/icons";
import { useRef, useState } from "react";
import { showFilePicker } from "../utils/file-picker";
import { db } from "../common/db";
import { showToast } from "../utils/toast";
import { useStore as useSettingStore } from "../stores/setting-store";
import { BaseDialogProps, DialogManager } from "../common/dialog-manager";
import { strings } from "@notesnook/intl";
// npm i wasm-webp
// https://github.com/nieyuyao/webp-wasm
import {
  decodeAnimation,
  encodeAnimation,
  type WebPAnimationFrame
} from "wasm-webp";

export type EditProfilePictureDialogProps = BaseDialogProps & {
  profile?: Profile;
};

const OUTPUT_SIZE = 256;

// ---------------------------------------------------------------------
// Animated WebP helpers (decode -> crop every frame -> re-encode)
// ---------------------------------------------------------------------

type CropRect = { x: number; y: number; width: number; height: number };

type DecodedFrame = {
  width: number;
  height: number;
  duration: number;
  data: Uint8Array; // raw RGBA pixels
};

// Byte offset 20 of a WEBP file holds the VP8X flags byte once a VP8X
// chunk is present. Bit 1 (0x02) of that byte is the "has animation" flag.
// See https://developers.google.com/speed/webp/docs/riff_container
const WEBP_ANIMATION_FLAG = 0x02;

/**
 * Cheaply determines whether a buffer is an animated WebP by inspecting
 * its RIFF/WEBP header instead of fully decoding it. Animated WebPs are
 * required to begin with a VP8X chunk whose flags byte has the animation
 * bit set, so we only need the first ~21 bytes.
 */
function isAnimatedWebp(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 21) return false;
  const view = new DataView(buffer);

  const isRiff = view.getUint32(0, false) === 0x52494646; // "RIFF"
  const isWebp = view.getUint32(8, false) === 0x57454250; // "WEBP"
  const hasVp8x = view.getUint32(12, false) === 0x56503858; // "VP8X"
  if (!isRiff || !isWebp || !hasVp8x) return false;

  const flags = view.getUint8(20);
  return (flags & WEBP_ANIMATION_FLAG) !== 0;
}

/**
 * Decodes every frame of an animated WebP into raw RGBA buffers using
 * wasm-webp (libwebp compiled to WebAssembly).
 */
async function decodeAnimatedWebp(
  bytes: Uint8Array
): Promise<{ width: number; height: number; frames: DecodedFrame[] }> {
  const frames = await decodeAnimation(bytes, /* hasAlpha */ true);
  if (!frames || !frames.length)
    throw new Error("Could not decode animated WebP — no frames returned.");
  return { width: frames[0].width, height: frames[0].height, frames };
}

function toImageData(frame: DecodedFrame): ImageData {
  return new ImageData(
    new Uint8ClampedArray(
      frame.data.buffer,
      frame.data.byteOffset,
      frame.data.length
    ),
    frame.width,
    frame.height
  );
}

/**
 * Renders the first frame onto a canvas and returns it as a data URL so
 * it can be handed to react-avatar-editor as a normal static "image"
 * prop for interactive cropping/zooming.
 */
function firstFrameToDataURL(frame: DecodedFrame): string {
  const canvas = document.createElement("canvas");
  canvas.width = frame.width;
  canvas.height = frame.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not create a 2d canvas context.");
  ctx.putImageData(toImageData(frame), 0, 0);
  return canvas.toDataURL("image/png");
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Crops and scales a single decoded frame using a crop rectangle whose
 * coordinates are relative (0-1) to the frame's own dimensions — exactly
 * the shape react-avatar-editor's `getCroppingRect()` returns. Applying
 * the same relative rect to every frame reproduces the crop/zoom the
 * user chose while looking at frame 1, across the whole animation
 * (assumes all frames share the same canvas dimensions, which holds for
 * standard animated WebPs).
 */
function cropFrame(
  frame: DecodedFrame,
  crop: CropRect,
  outputSize: number
): Uint8Array {
  const source = document.createElement("canvas");
  source.width = frame.width;
  source.height = frame.height;
  const sctx = source.getContext("2d");
  if (!sctx) throw new Error("Could not create a 2d canvas context.");
  sctx.putImageData(toImageData(frame), 0, 0);

  const sx = clamp(crop.x, 0, 1) * frame.width;
  const sy = clamp(crop.y, 0, 1) * frame.height;
  const sw = clamp(crop.width, 0, 1) * frame.width;
  const sh = clamp(crop.height, 0, 1) * frame.height;

  const target = document.createElement("canvas");
  target.width = outputSize;
  target.height = outputSize;
  const tctx = target.getContext("2d");
  if (!tctx) throw new Error("Could not create a 2d canvas context.");
  tctx.drawImage(source, sx, sy, sw, sh, 0, 0, outputSize, outputSize);

  return new Uint8Array(
    tctx.getImageData(0, 0, outputSize, outputSize).data.buffer
  );
}

/**
 * Applies a single crop/zoom rectangle (relative, 0-1) to every frame of
 * a decoded animated WebP and re-encodes the result as a new, square
 * animated WebP of `outputSize` x `outputSize` pixels.
 */
async function cropAndEncodeAnimatedWebp(
  frames: DecodedFrame[],
  crop: CropRect,
  outputSize = OUTPUT_SIZE
): Promise<Uint8Array> {
  const encodedFrames: WebPAnimationFrame[] = frames.map((frame) => ({
    data: cropFrame(frame, crop, outputSize),
    duration: frame.duration
  }));

  const result = await encodeAnimation(
    outputSize,
    outputSize,
    /* hasAlpha */ true,
    encodedFrames
  );
  if (!result) throw new Error("Failed to encode animated WebP.");
  return result;
}

/**
 * Converts a byte array into a base64 data URL without blowing the call
 * stack on large buffers (String.fromCharCode(...bytes) fails for big
 * arrays because of argument-count limits).
 */
function bytesToDataURL(bytes: Uint8Array, mime: string): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

// ---------------------------------------------------------------------
// Dialog
// ---------------------------------------------------------------------

export const EditProfilePictureDialog = DialogManager.register(
  function EditProfilePictureDialog(props: EditProfilePictureDialogProps) {
    const { profile } = props;
    const [profilePicture, setProfilePicture] = useState<
      File | string | undefined
    >(profile?.profilePicture);
    const profileRef = useRef<AvatarEditor>(null);
    const [scale, setScale] = useState(1);
    const [isLoading, setIsLoading] = useState(false);
    const [isProcessingFile, setIsProcessingFile] = useState(false);
    const [clearProfilePicture, setClearProfilePicture] = useState(false);

    // When the selected file is an animated WebP, we keep the decoded
    // frames around so we can re-apply the crop/zoom the user picks (on
    // the still preview) to every frame when saving.
    const [animatedFrames, setAnimatedFrames] = useState<
      DecodedFrame[] | null
    >(null);

    const resetToOriginal = () => {
      setAnimatedFrames(null);
      setScale(1);
    };

    return (
      <Dialog
        isOpen={true}
        title={strings.editProfilePicture()}
        description={strings.editProfilePictureDesc()}
        onClose={() => props.onClose(false)}
        positiveButton={{
          loading: isLoading,
          disabled: isLoading || isProcessingFile,
          text: strings.save(),
          onClick: async () => {
            setIsLoading(true);
            try {
              let pic: string | undefined;

              if (animatedFrames && profileRef.current) {
                // Grab the relative (0-1) crop rectangle the user picked
                // while looking at frame 1, and apply it identically to
                // every decoded frame before re-encoding as WebP.
                const crop = profileRef.current.getCroppingRect();
                const encoded = await cropAndEncodeAnimatedWebp(
                  animatedFrames,
                  crop,
                  OUTPUT_SIZE
                );
                pic = bytesToDataURL(encoded, "image/webp");
              } else {
                pic = profileRef.current
                  ? profileRef.current
                      .getImageScaledToCanvas()
                      .toDataURL("image/jpeg", 0.8)
                  : clearProfilePicture
                  ? undefined
                  : profile?.profilePicture;
              }

              await db.settings.setProfile({
                profilePicture: pic
              });
              await useSettingStore.getState().refresh();
              showToast("success", strings.profileUpdated());
              props.onClose(true);
            } catch (e) {
              console.error(e);
              showToast("error", (e as Error).message);
            } finally {
              setIsLoading(false);
            }
          }
        }}
        negativeButton={{
          text: strings.cancel(),
          onClick: () => props.onClose(false)
        }}
      >
        <Flex
          sx={{
            flexDirection: "column"
          }}
        >
          {profilePicture ? (
            <AvatarEditor
              ref={profileRef}
              image={profilePicture}
              width={256}
              height={256}
              border={1}
              color={[255, 255, 255]}
              borderRadius={256}
              scale={scale}
              style={{
                width: 150,
                height: 150,
                alignSelf: "center"
              }}
            />
          ) : (
            <Flex
              variant="columnCenter"
              sx={{
                bg: "shade",
                mr: 2,
                size: 150,
                borderRadius: 200,
                alignSelf: "center"
              }}
            >
              <User size={60} />
            </Flex>
          )}

          {animatedFrames ? (
            <Text
              variant="subBody"
              sx={{ textAlign: "center", mt: 1, color: "accent" }}
            >
              {strings.animatedProfilePictureHint?.() ??
                "Animated WebP detected — showing frame 1. Your crop & zoom will apply to all frames."}
            </Text>
          ) : null}

          <Flex sx={{ gap: 1, alignItems: "center", mt: 2 }}>
            <Button
              sx={{ flex: 1 }}
              variant="secondary"
              disabled={isProcessingFile}
              onClick={async () => {
                const [file] = await showFilePicker({
                  acceptedFileTypes: "image/*"
                });
                if (!file) return;

                setIsProcessingFile(true);
                try {
                  const buffer = await file.arrayBuffer();

                  if (isAnimatedWebp(buffer)) {
                    const { frames } = await decodeAnimatedWebp(
                      new Uint8Array(buffer)
                    );
                    setAnimatedFrames(frames);
                    // Show the first frame as the interactive preview —
                    // AvatarEditor can only ever render a single static
                    // frame, so cropping/zooming happens against this.
                    setProfilePicture(firstFrameToDataURL(frames[0]));
                  } else {
                    setAnimatedFrames(null);
                    setProfilePicture(file);
                  }
                  setScale(1);
                } catch (e) {
                  console.error(e);
                  showToast(
                    "error",
                    e instanceof Error
                      ? e.message
                      : "Could not read the selected image."
                  );
                } finally {
                  setIsProcessingFile(false);
                }
              }}
            >
              {isProcessingFile
                ? strings.loading?.() ?? "Loading…"
                : profilePicture
                ? strings.changeProfilePicture()
                : strings.selectProfilePicture()}
            </Button>
            {profilePicture ? (
              <Button
                sx={{ flex: 1 }}
                variant="secondary"
                onClick={async () => {
                  if (typeof profilePicture === "string") {
                    setClearProfilePicture(true);
                    setProfilePicture(undefined);
                  } else setProfilePicture(profile?.profilePicture);
                  resetToOriginal();
                }}
              >
                {typeof profilePicture === "string"
                  ? strings.clear()
                  : strings.reset()}
              </Button>
            ) : null}
          </Flex>
          {profilePicture ? (
            <Slider
              max={5}
              min={1}
              step={0.1}
              value={scale}
              sx={{ color: "accent" }}
              onChange={(e) => setScale(e.target.valueAsNumber)}
            />
          ) : null}
        </Flex>
      </Dialog>
    );
  }
);