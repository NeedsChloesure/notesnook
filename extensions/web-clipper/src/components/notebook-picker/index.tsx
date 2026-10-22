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
import { useMemo, useState } from "react";
import { Flex } from "@theme-ui/components";
import { FilteredList } from "../filtered-list";
import {
  ItemReference,
  NotebookReference,
  SelectedReference
} from "../../common/bridge";
import { Icons } from "../icons";
import { useAppStore } from "../../stores/app-store";
import { Picker } from "../picker";
import { InlineTag } from "../inline-tag";
import { CheckListItem } from "../check-list-item";

type NotebookPickerProps = {
  selectedItems: SelectedReference[];
  onSelected: (items?: SelectedReference[]) => void;
};
export const NotebookPicker = (props: NotebookPickerProps) => {
  const { onSelected } = props;

  const [modalVisible, setModalVisible] = useState(false);
  const [selectedItems, setSelectedItems] = useState<SelectedReference[]>(
    props.selectedItems
  );

  // FilteredList re-runs its refresh effect on every render (its getAll and
  // refreshItems props are inline), so the flattened list must keep the same
  // identity between renders; a fresh array each time would set state from
  // inside that effect and loop forever.
  const notebooks = useAppStore((store) => store.notebooks);
  const flattenedNotebooks = useMemo(
    () => flattenNotebooks(notebooks),
    [notebooks]
  );

  const close = () => {
    setModalVisible(false);
  };
  const open = () => {
    setSelectedItems(props.selectedItems);
    setModalVisible(true);
  };

  return (
    <>
      <Flex
        sx={{
          border: "1px solid var(--border)",
          p: 1,
          gap: 1,
          borderRadius: "default",
          flexWrap: "wrap"
        }}
      >
        {props.selectedItems && props.selectedItems.length
          ? props.selectedItems.map((item) => (
              <InlineTag
                key={item.id}
                title={item.title}
                icon={Icons.notebook}
                onClick={() =>
                  setSelectedItems((items) => {
                    const copy = items.slice();
                    const index = copy.indexOf(item);
                    if (index > -1) copy.splice(index, 1);
                    onSelected(copy);
                    return copy;
                  })
                }
              />
            ))
          : null}
        <InlineTag
          title={selectedItems.length ? "Add more" : "Add to notebook"}
          icon={Icons.plus}
          iconColor="accent"
          onClick={open}
        />
      </Flex>
      <Picker
        onClose={close}
        onDone={() => {
          onSelected(selectedItems);
          close();
        }}
        isOpen={modalVisible}
      >
        <FilteredList
          getAll={() => flattenedNotebooks}
          filter={(items, query) =>
            items.filter((item) => item.title.toLowerCase().indexOf(query) > -1)
          }
          itemName="notebook"
          placeholder={"Search for a notebook"}
          refreshItems={() => flattenedNotebooks}
          renderItem={(item) => (
            <CheckListItem
              title={item.title}
              indentLevel={item.depth}
              isSelected={
                !!selectedItems.find(
                  (n) => n.id === item.id && n.type === "notebook"
                )
              }
              onSelected={() =>
                setSelectedItems((items) => {
                  const copy = items.slice();
                  const index = copy.findIndex(
                    (n) => n.id === item.id && n.type === "notebook"
                  );
                  if (index > -1) {
                    copy.splice(index, 1);
                  } else {
                    copy.push({
                      id: item.id,
                      title: item.title,
                      type: "notebook"
                    });
                  }
                  return copy;
                })
              }
            />
          )}
        />
      </Picker>
    </>
  );
};

type FlatNotebook = ItemReference & { depth: number };

/**
 * Flattens the notebook tree into a list of rows, remembering each notebook's
 * depth so sub-notebooks can be indented. Flattening instead of rendering a
 * tree keeps the search box able to match a sub-notebook that is still nested
 * under a parent the user has not typed.
 */
function flattenNotebooks(
  notebooks: NotebookReference[],
  depth = 0,
  seen = new Set<string>()
): FlatNotebook[] {
  const flattened: FlatNotebook[] = [];
  for (const notebook of notebooks) {
    // Guards against a malformed tree (a notebook nested in itself) hanging the
    // popup in infinite recursion.
    if (seen.has(notebook.id)) continue;
    seen.add(notebook.id);

    flattened.push({ id: notebook.id, title: notebook.title, depth });
    if (notebook.topics?.length)
      flattened.push(...flattenNotebooks(notebook.topics, depth + 1, seen));
  }
  return flattened;
}
