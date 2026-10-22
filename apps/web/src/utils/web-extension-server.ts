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

import { db } from "../common/db";
import {
  ItemReference,
  NotebookReference,
  Server,
  Clip
} from "@notesnook/web-clipper/common/bridge.js";
import { store as appstore } from "../stores/app-store";
import { h } from "./html";
import { sanitizeFilename } from "@notesnook/common";
import { getFormattedDate } from "@notesnook/common";
import { useStore as useThemeStore } from "../stores/theme-store";
import { isCipher } from "@notesnook/core";
import { attachFiles } from "../components/editor/picker";
import { BaseAttachment } from "@notesnook/editor";

export class WebExtensionServer implements Server {
  async login() {
    const { colorScheme, darkTheme, lightTheme } = useThemeStore.getState();
    const user = await db.user.getUser();
    const theme = colorScheme === "dark" ? darkTheme : lightTheme;
    if (!user) return { pro: false, theme };
    return { email: user.email, pro: true, theme };
  }

  async getNotes(): Promise<ItemReference[] | undefined> {
    const notes = await db.notes.all
      // TODO: .where((eb) => eb("notes.locked", "==", false))
      .fields(["notes.id", "notes.title"])
      .items(undefined, db.settings.getGroupOptions("notes"));
    return notes;
  }

  async getNotebooks(
    parentId?: string
  ): Promise<NotebookReference[] | undefined> {
    if (parentId)
      return await db.relations
        .from({ type: "notebook", id: parentId as string }, "notebook")
        .selector.fields(["notebooks.id", "notebooks.title"])
        .items();

    // The clipper needs the whole tree at once so its search box can match a
    // sub-notebook that is still collapsed. Fetch every notebook and, in a
    // single extra query, every notebook → sub-notebook relation, then nest
    // them. Doing it per parent would mean one query per notebook.
    const notebooks = await db.notebooks.all
      .fields(["notebooks.id", "notebooks.title"])
      .items();
    const relations = await db.relations
      .from(
        { type: "notebook", ids: notebooks.map((notebook) => notebook.id) },
        "notebook"
      )
      .get();

    const nodes = new Map<string, NotebookReference>(
      notebooks.map((notebook) => [
        notebook.id,
        { id: notebook.id, title: notebook.title }
      ])
    );
    const parentIds = new Map<string, string>();
    for (const relation of relations) {
      // A notebook cannot be its own parent; skipping self-edges keeps a
      // malformed relation from making the tree recursive.
      if (relation.fromId === relation.toId) continue;
      // Skip relations pointing at notebooks that are gone (deleted upstream of
      // this sync) so a dangling edge cannot hide a notebook from the list.
      if (!nodes.has(relation.fromId) || !nodes.has(relation.toId)) continue;
      parentIds.set(relation.toId, relation.fromId);
    }

    const roots: NotebookReference[] = [];
    for (const node of nodes.values()) {
      const parent = nodes.get(parentIds.get(node.id) ?? "");
      if (!parent) {
        roots.push(node);
        continue;
      }
      parent.topics = parent.topics ?? [];
      parent.topics.push(node);
    }
    return roots;
  }

  async getTags(): Promise<ItemReference[] | undefined> {
    const tags = await db.tags.all
      .fields(["tags.id", "tags.title"])
      .items(undefined, db.settings.getGroupOptions("tags"));
    return tags;
  }

  async saveClip(clip: Clip) {
    let clipContent = "";

    if (
      clip.mode === "simplified" ||
      clip.mode === "screenshot" ||
      clip.mode === "bookmark"
    ) {
      clipContent += clip.data;
    } else {
      const clippedFile = new File(
        [new TextEncoder().encode(clip.data).buffer],
        `${sanitizeFilename(clip.title)}.clip`,
        {
          type: "application/vnd.notesnook.web-clip"
        }
      );

      let attachment: BaseAttachment | undefined;
      await attachFiles([clippedFile], (message) => {
        switch (message.type) {
          case ("done"):
            attachment = message.attachment;
            break;
          case ("error"):
            return;
        }
      })
      if (!attachment) return;

      clipContent += h("iframe", [], {
        "data-hash": attachment.hash,
        "data-mime": attachment.mime,
        src: clip.url,
        title: clip.pageTitle || clip.title,
        width: clip.width ? `${clip.width}` : undefined,
        height: clip.height ? `${clip.height}` : undefined,
        class: "web-clip"
      }).outerHTML;
    }

    const note = clip.note?.id ? await db.notes.note(clip.note?.id) : null;

    let content =
      (!!note?.contentId && (await db.content.get(note.contentId))?.data) || "";
    if (isCipher(content)) return;

    content += clipContent;
    content +=
      clip.mode === "bookmark"
        ? h("div", [
          h("p", [`Date bookmarked: ${getFormattedDate(Date.now())}`]),
          h("hr")
        ]).innerHTML
        : h("div", [
          h("hr"),
          h("p", ["Clipped from ", h("a", [clip.title], { href: clip.url })]),
          h("p", [`Date clipped: ${getFormattedDate(Date.now())}`])
        ]).innerHTML;

    const id = await db.notes.add({
      id: note?.id,
      title: note ? note.title : clip.title,
      content: { type: "tiptap", data: content }
    });

    if (clip.refs && id && !clip.note) {
      for (const ref of clip.refs) {
        switch (ref.type) {
          case "notebook":
            if (!(await db.notebooks.exists(ref.id))) continue;
            await db.notes.addToNotebook(ref.id, id);
            break;
          case "tag":
            if (!(await db.tags.exists(ref.id))) continue;
            await db.relations.add(ref, { id, type: "note" });
        }
      }
    }
    await appstore.refresh();
  }
}
