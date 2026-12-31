import { createRequire as __zcodeCreateRequire } from 'node:module'; const require = __zcodeCreateRequire(import.meta.url);

// src/extension/main.ts
import { join as join14 } from "node:path";
import { Worker as Worker3 } from "node:worker_threads";

// src/admin/service.ts
import { readdirSync, statSync as statSync4 } from "node:fs";
import { basename as basename2, isAbsolute as isAbsolute4, join as join12 } from "node:path";
import { Worker as Worker2 } from "node:worker_threads";

// src/config/project-settings.ts
import { readFileSync } from "node:fs";
import { join as join2 } from "node:path";

// src/util/atomic.ts
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const until = Date.now() + ms;
    while (Date.now() < until) {
    }
  }
}
function writeFileAtomicSync(filePath, content, attempts = 5) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, content, "utf8");
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(tmp, filePath);
      return;
    } catch (error) {
      const code = error.code;
      const transient = code === "EPERM" || code === "EBUSY" || code === "EACCES";
      if (!transient || attempt >= attempts) {
        try {
          rmSync(tmp, { force: true });
        } catch {
        }
        throw error;
      }
      sleepSync(10 * attempt);
    }
  }
}

// src/util/paths.ts
import { createHash } from "node:crypto";
import { dirname as dirname2, isAbsolute, join, relative, resolve, sep } from "node:path";
function normalizeRoot(root) {
  return resolve(root);
}
function toPosix(path) {
  return sep === "\\" ? path.split(sep).join("/") : path;
}
function toProjectPath(root, target) {
  const absolute = isAbsolute(target) ? target : join(root, target);
  const relativePath = relative(root, absolute);
  return toPosix(relativePath);
}
function projectKey(root) {
  const canonical = toPosix(normalizeRoot(root));
  return createHash("sha256").update(process.platform === "win32" ? canonical.toLowerCase() : canonical).digest("hex").slice(0, 16);
}
function projectLabel(root) {
  const name2 = toPosix(normalizeRoot(root)).split("/").filter(Boolean).at(-1) ?? "project";
  return `${name2}-${projectKey(root).slice(0, 6)}`;
}

// src/config/project-settings.ts
var SETTINGS_FILE = "settings.json";
function settingsPath(dataDir) {
  return join2(dataDir, SETTINGS_FILE);
}
function emptySettings() {
  return { version: 1, projects: {}, zcodeProjects: {} };
}
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function readToggleMap(value) {
  const result = {};
  if (!isRecord(value)) return result;
  for (const [key, entry] of Object.entries(value)) {
    if (!isRecord(entry) || typeof entry.enabled !== "boolean") continue;
    result[key] = {
      enabled: entry.enabled,
      ...typeof entry.updatedAt === "string" ? { updatedAt: entry.updatedAt } : {}
    };
  }
  return result;
}
function readSettings(dataDir) {
  try {
    const raw = JSON.parse(readFileSync(settingsPath(dataDir), "utf8").replace(/^\uFEFF/, ""));
    if (!isRecord(raw)) return emptySettings();
    return {
      version: 1,
      projects: readToggleMap(raw.projects),
      zcodeProjects: readToggleMap(raw.zcodeProjects)
    };
  } catch {
    return emptySettings();
  }
}
function writeSettings(dataDir, settings2) {
  writeFileAtomicSync(settingsPath(dataDir), `${JSON.stringify(settings2, null, 2)}
`);
}
function projectEnabledFromSettings(settings2, projectId, rootKeys) {
  if (projectId) {
    const direct = settings2.zcodeProjects[projectId];
    if (direct) return direct.enabled !== false;
  }
  const entries = rootKeys.map((key) => settings2.projects[key]).filter((entry) => Boolean(entry));
  if (entries.length > 0) return entries.every((entry) => entry.enabled !== false);
  return true;
}
function isProjectEnabledFor(dataDir, projectId, rootKeys) {
  if (!dataDir) return true;
  return projectEnabledFromSettings(readSettings(dataDir), projectId, rootKeys);
}
function setProjectEnabledFor(dataDir, target, enabled) {
  const settings2 = readSettings(dataDir);
  const updatedAt = (/* @__PURE__ */ new Date()).toISOString();
  if (target.projectId) {
    settings2.zcodeProjects[target.projectId] = { enabled, updatedAt };
  }
  for (const root of target.roots) {
    if (!root) continue;
    settings2.projects[projectKey(normalizeRoot(root))] = { enabled, updatedAt };
  }
  writeSettings(dataDir, settings2);
  return settings2;
}

// src/index/control.ts
import { randomUUID } from "node:crypto";
import { readFileSync as readFileSync2, rmSync as rmSync2 } from "node:fs";
import { join as join3 } from "node:path";
var CONTROL_FILE = "control.json";
var INDEX_FILES = ["index.sqlite", "index.sqlite-wal", "index.sqlite-shm", "index.lock"];
function controlPath(projectDir) {
  return join3(projectDir, CONTROL_FILE);
}
function readControlCommand(projectDir) {
  try {
    const raw = JSON.parse(readFileSync2(controlPath(projectDir), "utf8").replace(/^\uFEFF/, ""));
    if (typeof raw !== "object" || raw === null) return void 0;
    const value = raw;
    if (typeof value.id !== "string" || !value.id || value.action !== "delete") return void 0;
    return { id: value.id, action: "delete", ts: typeof value.ts === "number" ? value.ts : 0 };
  } catch {
    return void 0;
  }
}
function writeControlCommand(projectDir, action) {
  const command = { id: randomUUID(), action, ts: Date.now() };
  writeFileAtomicSync(controlPath(projectDir), `${JSON.stringify(command)}
`);
  return command;
}
function clearControlCommand(projectDir, id) {
  if (id !== void 0) {
    const current = readControlCommand(projectDir);
    if (current && current.id !== id) return;
  }
  try {
    rmSync2(controlPath(projectDir), { force: true });
  } catch {
  }
}
function deleteIndexFiles(projectDir) {
  let firstError;
  for (const name2 of INDEX_FILES) {
    try {
      rmSync2(join3(projectDir, name2), { force: true });
    } catch (error) {
      if (!firstError) {
        const code = error.code;
        firstError = `${name2}: ${code ?? (error instanceof Error ? error.message : String(error))}`;
      }
    }
  }
  return firstError ? { ok: false, error: firstError } : { ok: true };
}

// src/index/pipeline.ts
import { closeSync, openSync, readFileSync as readFileSync4, rmSync as rmSync3, statSync as statSync2, unlinkSync, writeSync } from "node:fs";
import { mkdir as mkdir2 } from "node:fs/promises";
import { basename, dirname as dirname6, isAbsolute as isAbsolute3, join as join9 } from "node:path";

// src/extract/runtime.ts
import { existsSync } from "node:fs";
import { dirname as dirname3, join as join4, resolve as resolve2 } from "node:path";
import { fileURLToPath } from "node:url";

// node_modules/web-tree-sitter/tree-sitter.js
var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });
var SIZE_OF_SHORT = 2;
var SIZE_OF_INT = 4;
var SIZE_OF_CURSOR = 4 * SIZE_OF_INT;
var SIZE_OF_NODE = 5 * SIZE_OF_INT;
var SIZE_OF_POINT = 2 * SIZE_OF_INT;
var SIZE_OF_RANGE = 2 * SIZE_OF_INT + 2 * SIZE_OF_POINT;
var ZERO_POINT = { row: 0, column: 0 };
var INTERNAL = /* @__PURE__ */ Symbol("INTERNAL");
function assertInternal(x) {
  if (x !== INTERNAL) throw new Error("Illegal constructor");
}
__name(assertInternal, "assertInternal");
function isPoint(point) {
  return !!point && typeof point.row === "number" && typeof point.column === "number";
}
__name(isPoint, "isPoint");
function setModule(module2) {
  C = module2;
}
__name(setModule, "setModule");
var C;
var LookaheadIterator = class {
  static {
    __name(this, "LookaheadIterator");
  }
  /** @internal */
  [0] = 0;
  // Internal handle for WASM
  /** @internal */
  language;
  /** @internal */
  constructor(internal, address, language) {
    assertInternal(internal);
    this[0] = address;
    this.language = language;
  }
  /** Get the current symbol of the lookahead iterator. */
  get currentTypeId() {
    return C._ts_lookahead_iterator_current_symbol(this[0]);
  }
  /** Get the current symbol name of the lookahead iterator. */
  get currentType() {
    return this.language.types[this.currentTypeId] || "ERROR";
  }
  /** Delete the lookahead iterator, freeing its resources. */
  delete() {
    C._ts_lookahead_iterator_delete(this[0]);
    this[0] = 0;
  }
  /**
   * Reset the lookahead iterator.
   *
   * This returns `true` if the language was set successfully and `false`
   * otherwise.
   */
  reset(language, stateId) {
    if (C._ts_lookahead_iterator_reset(this[0], language[0], stateId)) {
      this.language = language;
      return true;
    }
    return false;
  }
  /**
   * Reset the lookahead iterator to another state.
   *
   * This returns `true` if the iterator was reset to the given state and
   * `false` otherwise.
   */
  resetState(stateId) {
    return Boolean(C._ts_lookahead_iterator_reset_state(this[0], stateId));
  }
  /**
   * Returns an iterator that iterates over the symbols of the lookahead iterator.
   *
   * The iterator will yield the current symbol name as a string for each step
   * until there are no more symbols to iterate over.
   */
  [Symbol.iterator]() {
    return {
      next: /* @__PURE__ */ __name(() => {
        if (C._ts_lookahead_iterator_next(this[0])) {
          return { done: false, value: this.currentType };
        }
        return { done: true, value: "" };
      }, "next")
    };
  }
};
function getText(tree, startIndex, endIndex, startPosition) {
  const length = endIndex - startIndex;
  let result = tree.textCallback(startIndex, startPosition);
  if (result) {
    startIndex += result.length;
    while (startIndex < endIndex) {
      const string = tree.textCallback(startIndex, startPosition);
      if (string && string.length > 0) {
        startIndex += string.length;
        result += string;
      } else {
        break;
      }
    }
    if (startIndex > endIndex) {
      result = result.slice(0, length);
    }
  }
  return result ?? "";
}
__name(getText, "getText");
var Tree = class _Tree {
  static {
    __name(this, "Tree");
  }
  /** @internal */
  [0] = 0;
  // Internal handle for WASM
  /** @internal */
  textCallback;
  /** The language that was used to parse the syntax tree. */
  language;
  /** @internal */
  constructor(internal, address, language, textCallback) {
    assertInternal(internal);
    this[0] = address;
    this.language = language;
    this.textCallback = textCallback;
  }
  /** Create a shallow copy of the syntax tree. This is very fast. */
  copy() {
    const address = C._ts_tree_copy(this[0]);
    return new _Tree(INTERNAL, address, this.language, this.textCallback);
  }
  /** Delete the syntax tree, freeing its resources. */
  delete() {
    C._ts_tree_delete(this[0]);
    this[0] = 0;
  }
  /** Get the root node of the syntax tree. */
  get rootNode() {
    C._ts_tree_root_node_wasm(this[0]);
    return unmarshalNode(this);
  }
  /**
   * Get the root node of the syntax tree, but with its position shifted
   * forward by the given offset.
   */
  rootNodeWithOffset(offsetBytes, offsetExtent) {
    const address = TRANSFER_BUFFER + SIZE_OF_NODE;
    C.setValue(address, offsetBytes, "i32");
    marshalPoint(address + SIZE_OF_INT, offsetExtent);
    C._ts_tree_root_node_with_offset_wasm(this[0]);
    return unmarshalNode(this);
  }
  /**
   * Edit the syntax tree to keep it in sync with source code that has been
   * edited.
   *
   * You must describe the edit both in terms of byte offsets and in terms of
   * row/column coordinates.
   */
  edit(edit) {
    marshalEdit(edit);
    C._ts_tree_edit_wasm(this[0]);
  }
  /** Create a new {@link TreeCursor} starting from the root of the tree. */
  walk() {
    return this.rootNode.walk();
  }
  /**
   * Compare this old edited syntax tree to a new syntax tree representing
   * the same document, returning a sequence of ranges whose syntactic
   * structure has changed.
   *
   * For this to work correctly, this syntax tree must have been edited such
   * that its ranges match up to the new tree. Generally, you'll want to
   * call this method right after calling one of the [`Parser::parse`]
   * functions. Call it on the old tree that was passed to parse, and
   * pass the new tree that was returned from `parse`.
   */
  getChangedRanges(other) {
    if (!(other instanceof _Tree)) {
      throw new TypeError("Argument must be a Tree");
    }
    C._ts_tree_get_changed_ranges_wasm(this[0], other[0]);
    const count = C.getValue(TRANSFER_BUFFER, "i32");
    const buffer = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
    const result = new Array(count);
    if (count > 0) {
      let address = buffer;
      for (let i2 = 0; i2 < count; i2++) {
        result[i2] = unmarshalRange(address);
        address += SIZE_OF_RANGE;
      }
      C._free(buffer);
    }
    return result;
  }
  /** Get the included ranges that were used to parse the syntax tree. */
  getIncludedRanges() {
    C._ts_tree_included_ranges_wasm(this[0]);
    const count = C.getValue(TRANSFER_BUFFER, "i32");
    const buffer = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
    const result = new Array(count);
    if (count > 0) {
      let address = buffer;
      for (let i2 = 0; i2 < count; i2++) {
        result[i2] = unmarshalRange(address);
        address += SIZE_OF_RANGE;
      }
      C._free(buffer);
    }
    return result;
  }
};
var TreeCursor = class _TreeCursor {
  static {
    __name(this, "TreeCursor");
  }
  /** @internal */
  // @ts-expect-error: never read
  [0] = 0;
  // Internal handle for Wasm
  /** @internal */
  // @ts-expect-error: never read
  [1] = 0;
  // Internal handle for Wasm
  /** @internal */
  // @ts-expect-error: never read
  [2] = 0;
  // Internal handle for Wasm
  /** @internal */
  // @ts-expect-error: never read
  [3] = 0;
  // Internal handle for Wasm
  /** @internal */
  tree;
  /** @internal */
  constructor(internal, tree) {
    assertInternal(internal);
    this.tree = tree;
    unmarshalTreeCursor(this);
  }
  /** Creates a deep copy of the tree cursor. This allocates new memory. */
  copy() {
    const copy = new _TreeCursor(INTERNAL, this.tree);
    C._ts_tree_cursor_copy_wasm(this.tree[0]);
    unmarshalTreeCursor(copy);
    return copy;
  }
  /** Delete the tree cursor, freeing its resources. */
  delete() {
    marshalTreeCursor(this);
    C._ts_tree_cursor_delete_wasm(this.tree[0]);
    this[0] = this[1] = this[2] = 0;
  }
  /** Get the tree cursor's current {@link Node}. */
  get currentNode() {
    marshalTreeCursor(this);
    C._ts_tree_cursor_current_node_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /**
   * Get the numerical field id of this tree cursor's current node.
   *
   * See also {@link TreeCursor#currentFieldName}.
   */
  get currentFieldId() {
    marshalTreeCursor(this);
    return C._ts_tree_cursor_current_field_id_wasm(this.tree[0]);
  }
  /** Get the field name of this tree cursor's current node. */
  get currentFieldName() {
    return this.tree.language.fields[this.currentFieldId];
  }
  /**
   * Get the depth of the cursor's current node relative to the original
   * node that the cursor was constructed with.
   */
  get currentDepth() {
    marshalTreeCursor(this);
    return C._ts_tree_cursor_current_depth_wasm(this.tree[0]);
  }
  /**
   * Get the index of the cursor's current node out of all of the
   * descendants of the original node that the cursor was constructed with.
   */
  get currentDescendantIndex() {
    marshalTreeCursor(this);
    return C._ts_tree_cursor_current_descendant_index_wasm(this.tree[0]);
  }
  /** Get the type of the cursor's current node. */
  get nodeType() {
    return this.tree.language.types[this.nodeTypeId] || "ERROR";
  }
  /** Get the type id of the cursor's current node. */
  get nodeTypeId() {
    marshalTreeCursor(this);
    return C._ts_tree_cursor_current_node_type_id_wasm(this.tree[0]);
  }
  /** Get the state id of the cursor's current node. */
  get nodeStateId() {
    marshalTreeCursor(this);
    return C._ts_tree_cursor_current_node_state_id_wasm(this.tree[0]);
  }
  /** Get the id of the cursor's current node. */
  get nodeId() {
    marshalTreeCursor(this);
    return C._ts_tree_cursor_current_node_id_wasm(this.tree[0]);
  }
  /**
   * Check if the cursor's current node is *named*.
   *
   * Named nodes correspond to named rules in the grammar, whereas
   * *anonymous* nodes correspond to string literals in the grammar.
   */
  get nodeIsNamed() {
    marshalTreeCursor(this);
    return C._ts_tree_cursor_current_node_is_named_wasm(this.tree[0]) === 1;
  }
  /**
   * Check if the cursor's current node is *missing*.
   *
   * Missing nodes are inserted by the parser in order to recover from
   * certain kinds of syntax errors.
   */
  get nodeIsMissing() {
    marshalTreeCursor(this);
    return C._ts_tree_cursor_current_node_is_missing_wasm(this.tree[0]) === 1;
  }
  /** Get the string content of the cursor's current node. */
  get nodeText() {
    marshalTreeCursor(this);
    const startIndex = C._ts_tree_cursor_start_index_wasm(this.tree[0]);
    const endIndex = C._ts_tree_cursor_end_index_wasm(this.tree[0]);
    C._ts_tree_cursor_start_position_wasm(this.tree[0]);
    const startPosition = unmarshalPoint(TRANSFER_BUFFER);
    return getText(this.tree, startIndex, endIndex, startPosition);
  }
  /** Get the start position of the cursor's current node. */
  get startPosition() {
    marshalTreeCursor(this);
    C._ts_tree_cursor_start_position_wasm(this.tree[0]);
    return unmarshalPoint(TRANSFER_BUFFER);
  }
  /** Get the end position of the cursor's current node. */
  get endPosition() {
    marshalTreeCursor(this);
    C._ts_tree_cursor_end_position_wasm(this.tree[0]);
    return unmarshalPoint(TRANSFER_BUFFER);
  }
  /** Get the start index of the cursor's current node. */
  get startIndex() {
    marshalTreeCursor(this);
    return C._ts_tree_cursor_start_index_wasm(this.tree[0]);
  }
  /** Get the end index of the cursor's current node. */
  get endIndex() {
    marshalTreeCursor(this);
    return C._ts_tree_cursor_end_index_wasm(this.tree[0]);
  }
  /**
   * Move this cursor to the first child of its current node.
   *
   * This returns `true` if the cursor successfully moved, and returns
   * `false` if there were no children.
   */
  gotoFirstChild() {
    marshalTreeCursor(this);
    const result = C._ts_tree_cursor_goto_first_child_wasm(this.tree[0]);
    unmarshalTreeCursor(this);
    return result === 1;
  }
  /**
   * Move this cursor to the last child of its current node.
   *
   * This returns `true` if the cursor successfully moved, and returns
   * `false` if there were no children.
   *
   * Note that this function may be slower than
   * {@link TreeCursor#gotoFirstChild} because it needs to
   * iterate through all the children to compute the child's position.
   */
  gotoLastChild() {
    marshalTreeCursor(this);
    const result = C._ts_tree_cursor_goto_last_child_wasm(this.tree[0]);
    unmarshalTreeCursor(this);
    return result === 1;
  }
  /**
   * Move this cursor to the parent of its current node.
   *
   * This returns `true` if the cursor successfully moved, and returns
   * `false` if there was no parent node (the cursor was already on the
   * root node).
   *
   * Note that the node the cursor was constructed with is considered the root
   * of the cursor, and the cursor cannot walk outside this node.
   */
  gotoParent() {
    marshalTreeCursor(this);
    const result = C._ts_tree_cursor_goto_parent_wasm(this.tree[0]);
    unmarshalTreeCursor(this);
    return result === 1;
  }
  /**
   * Move this cursor to the next sibling of its current node.
   *
   * This returns `true` if the cursor successfully moved, and returns
   * `false` if there was no next sibling node.
   *
   * Note that the node the cursor was constructed with is considered the root
   * of the cursor, and the cursor cannot walk outside this node.
   */
  gotoNextSibling() {
    marshalTreeCursor(this);
    const result = C._ts_tree_cursor_goto_next_sibling_wasm(this.tree[0]);
    unmarshalTreeCursor(this);
    return result === 1;
  }
  /**
   * Move this cursor to the previous sibling of its current node.
   *
   * This returns `true` if the cursor successfully moved, and returns
   * `false` if there was no previous sibling node.
   *
   * Note that this function may be slower than
   * {@link TreeCursor#gotoNextSibling} due to how node
   * positions are stored. In the worst case, this will need to iterate
   * through all the children up to the previous sibling node to recalculate
   * its position. Also note that the node the cursor was constructed with is
   * considered the root of the cursor, and the cursor cannot walk outside this node.
   */
  gotoPreviousSibling() {
    marshalTreeCursor(this);
    const result = C._ts_tree_cursor_goto_previous_sibling_wasm(this.tree[0]);
    unmarshalTreeCursor(this);
    return result === 1;
  }
  /**
   * Move the cursor to the node that is the nth descendant of
   * the original node that the cursor was constructed with, where
   * zero represents the original node itself.
   */
  gotoDescendant(goalDescendantIndex) {
    marshalTreeCursor(this);
    C._ts_tree_cursor_goto_descendant_wasm(this.tree[0], goalDescendantIndex);
    unmarshalTreeCursor(this);
  }
  /**
   * Move this cursor to the first child of its current node that contains or
   * starts after the given byte offset.
   *
   * This returns `true` if the cursor successfully moved to a child node, and returns
   * `false` if no such child was found.
   */
  gotoFirstChildForIndex(goalIndex) {
    marshalTreeCursor(this);
    C.setValue(TRANSFER_BUFFER + SIZE_OF_CURSOR, goalIndex, "i32");
    const result = C._ts_tree_cursor_goto_first_child_for_index_wasm(this.tree[0]);
    unmarshalTreeCursor(this);
    return result === 1;
  }
  /**
   * Move this cursor to the first child of its current node that contains or
   * starts after the given byte offset.
   *
   * This returns the index of the child node if one was found, and returns
   * `null` if no such child was found.
   */
  gotoFirstChildForPosition(goalPosition) {
    marshalTreeCursor(this);
    marshalPoint(TRANSFER_BUFFER + SIZE_OF_CURSOR, goalPosition);
    const result = C._ts_tree_cursor_goto_first_child_for_position_wasm(this.tree[0]);
    unmarshalTreeCursor(this);
    return result === 1;
  }
  /**
   * Re-initialize this tree cursor to start at the original node that the
   * cursor was constructed with.
   */
  reset(node) {
    marshalNode(node);
    marshalTreeCursor(this, TRANSFER_BUFFER + SIZE_OF_NODE);
    C._ts_tree_cursor_reset_wasm(this.tree[0]);
    unmarshalTreeCursor(this);
  }
  /**
   * Re-initialize a tree cursor to the same position as another cursor.
   *
   * Unlike {@link TreeCursor#reset}, this will not lose parent
   * information and allows reusing already created cursors.
   */
  resetTo(cursor) {
    marshalTreeCursor(this, TRANSFER_BUFFER);
    marshalTreeCursor(cursor, TRANSFER_BUFFER + SIZE_OF_CURSOR);
    C._ts_tree_cursor_reset_to_wasm(this.tree[0], cursor.tree[0]);
    unmarshalTreeCursor(this);
  }
};
var Node = class {
  static {
    __name(this, "Node");
  }
  /** @internal */
  // @ts-expect-error: never read
  [0] = 0;
  // Internal handle for Wasm
  /** @internal */
  _children;
  /** @internal */
  _namedChildren;
  /** @internal */
  constructor(internal, {
    id,
    tree,
    startIndex,
    startPosition,
    other
  }) {
    assertInternal(internal);
    this[0] = other;
    this.id = id;
    this.tree = tree;
    this.startIndex = startIndex;
    this.startPosition = startPosition;
  }
  /**
   * The numeric id for this node that is unique.
   *
   * Within a given syntax tree, no two nodes have the same id. However:
   *
   * * If a new tree is created based on an older tree, and a node from the old tree is reused in
   *   the process, then that node will have the same id in both trees.
   *
   * * A node not marked as having changes does not guarantee it was reused.
   *
   * * If a node is marked as having changed in the old tree, it will not be reused.
   */
  id;
  /** The byte index where this node starts. */
  startIndex;
  /** The position where this node starts. */
  startPosition;
  /** The tree that this node belongs to. */
  tree;
  /** Get this node's type as a numerical id. */
  get typeId() {
    marshalNode(this);
    return C._ts_node_symbol_wasm(this.tree[0]);
  }
  /**
   * Get the node's type as a numerical id as it appears in the grammar,
   * ignoring aliases.
   */
  get grammarId() {
    marshalNode(this);
    return C._ts_node_grammar_symbol_wasm(this.tree[0]);
  }
  /** Get this node's type as a string. */
  get type() {
    return this.tree.language.types[this.typeId] || "ERROR";
  }
  /**
   * Get this node's symbol name as it appears in the grammar, ignoring
   * aliases as a string.
   */
  get grammarType() {
    return this.tree.language.types[this.grammarId] || "ERROR";
  }
  /**
   * Check if this node is *named*.
   *
   * Named nodes correspond to named rules in the grammar, whereas
   * *anonymous* nodes correspond to string literals in the grammar.
   */
  get isNamed() {
    marshalNode(this);
    return C._ts_node_is_named_wasm(this.tree[0]) === 1;
  }
  /**
   * Check if this node is *extra*.
   *
   * Extra nodes represent things like comments, which are not required
   * by the grammar, but can appear anywhere.
   */
  get isExtra() {
    marshalNode(this);
    return C._ts_node_is_extra_wasm(this.tree[0]) === 1;
  }
  /**
   * Check if this node represents a syntax error.
   *
   * Syntax errors represent parts of the code that could not be incorporated
   * into a valid syntax tree.
   */
  get isError() {
    marshalNode(this);
    return C._ts_node_is_error_wasm(this.tree[0]) === 1;
  }
  /**
   * Check if this node is *missing*.
   *
   * Missing nodes are inserted by the parser in order to recover from
   * certain kinds of syntax errors.
   */
  get isMissing() {
    marshalNode(this);
    return C._ts_node_is_missing_wasm(this.tree[0]) === 1;
  }
  /** Check if this node has been edited. */
  get hasChanges() {
    marshalNode(this);
    return C._ts_node_has_changes_wasm(this.tree[0]) === 1;
  }
  /**
   * Check if this node represents a syntax error or contains any syntax
   * errors anywhere within it.
   */
  get hasError() {
    marshalNode(this);
    return C._ts_node_has_error_wasm(this.tree[0]) === 1;
  }
  /** Get the byte index where this node ends. */
  get endIndex() {
    marshalNode(this);
    return C._ts_node_end_index_wasm(this.tree[0]);
  }
  /** Get the position where this node ends. */
  get endPosition() {
    marshalNode(this);
    C._ts_node_end_point_wasm(this.tree[0]);
    return unmarshalPoint(TRANSFER_BUFFER);
  }
  /** Get the string content of this node. */
  get text() {
    return getText(this.tree, this.startIndex, this.endIndex, this.startPosition);
  }
  /** Get this node's parse state. */
  get parseState() {
    marshalNode(this);
    return C._ts_node_parse_state_wasm(this.tree[0]);
  }
  /** Get the parse state after this node. */
  get nextParseState() {
    marshalNode(this);
    return C._ts_node_next_parse_state_wasm(this.tree[0]);
  }
  /** Check if this node is equal to another node. */
  equals(other) {
    return this.tree === other.tree && this.id === other.id;
  }
  /**
   * Get the node's child at the given index, where zero represents the first child.
   *
   * This method is fairly fast, but its cost is technically log(n), so if
   * you might be iterating over a long list of children, you should use
   * {@link Node#children} instead.
   */
  child(index) {
    marshalNode(this);
    C._ts_node_child_wasm(this.tree[0], index);
    return unmarshalNode(this.tree);
  }
  /**
   * Get this node's *named* child at the given index.
   *
   * See also {@link Node#isNamed}.
   * This method is fairly fast, but its cost is technically log(n), so if
   * you might be iterating over a long list of children, you should use
   * {@link Node#namedChildren} instead.
   */
  namedChild(index) {
    marshalNode(this);
    C._ts_node_named_child_wasm(this.tree[0], index);
    return unmarshalNode(this.tree);
  }
  /**
   * Get this node's child with the given numerical field id.
   *
   * See also {@link Node#childForFieldName}. You can
   * convert a field name to an id using {@link Language#fieldIdForName}.
   */
  childForFieldId(fieldId) {
    marshalNode(this);
    C._ts_node_child_by_field_id_wasm(this.tree[0], fieldId);
    return unmarshalNode(this.tree);
  }
  /**
   * Get the first child with the given field name.
   *
   * If multiple children may have the same field name, access them using
   * {@link Node#childrenForFieldName}.
   */
  childForFieldName(fieldName) {
    const fieldId = this.tree.language.fields.indexOf(fieldName);
    if (fieldId !== -1) return this.childForFieldId(fieldId);
    return null;
  }
  /** Get the field name of this node's child at the given index. */
  fieldNameForChild(index) {
    marshalNode(this);
    const address = C._ts_node_field_name_for_child_wasm(this.tree[0], index);
    if (!address) return null;
    return C.AsciiToString(address);
  }
  /** Get the field name of this node's named child at the given index. */
  fieldNameForNamedChild(index) {
    marshalNode(this);
    const address = C._ts_node_field_name_for_named_child_wasm(this.tree[0], index);
    if (!address) return null;
    return C.AsciiToString(address);
  }
  /**
   * Get an array of this node's children with a given field name.
   *
   * See also {@link Node#children}.
   */
  childrenForFieldName(fieldName) {
    const fieldId = this.tree.language.fields.indexOf(fieldName);
    if (fieldId !== -1 && fieldId !== 0) return this.childrenForFieldId(fieldId);
    return [];
  }
  /**
    * Get an array of this node's children with a given field id.
    *
    * See also {@link Node#childrenForFieldName}.
    */
  childrenForFieldId(fieldId) {
    marshalNode(this);
    C._ts_node_children_by_field_id_wasm(this.tree[0], fieldId);
    const count = C.getValue(TRANSFER_BUFFER, "i32");
    const buffer = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
    const result = new Array(count);
    if (count > 0) {
      let address = buffer;
      for (let i2 = 0; i2 < count; i2++) {
        result[i2] = unmarshalNode(this.tree, address);
        address += SIZE_OF_NODE;
      }
      C._free(buffer);
    }
    return result;
  }
  /** Get the node's first child that contains or starts after the given byte offset. */
  firstChildForIndex(index) {
    marshalNode(this);
    const address = TRANSFER_BUFFER + SIZE_OF_NODE;
    C.setValue(address, index, "i32");
    C._ts_node_first_child_for_byte_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /** Get the node's first named child that contains or starts after the given byte offset. */
  firstNamedChildForIndex(index) {
    marshalNode(this);
    const address = TRANSFER_BUFFER + SIZE_OF_NODE;
    C.setValue(address, index, "i32");
    C._ts_node_first_named_child_for_byte_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /** Get this node's number of children. */
  get childCount() {
    marshalNode(this);
    return C._ts_node_child_count_wasm(this.tree[0]);
  }
  /**
   * Get this node's number of *named* children.
   *
   * See also {@link Node#isNamed}.
   */
  get namedChildCount() {
    marshalNode(this);
    return C._ts_node_named_child_count_wasm(this.tree[0]);
  }
  /** Get this node's first child. */
  get firstChild() {
    return this.child(0);
  }
  /**
   * Get this node's first named child.
   *
   * See also {@link Node#isNamed}.
   */
  get firstNamedChild() {
    return this.namedChild(0);
  }
  /** Get this node's last child. */
  get lastChild() {
    return this.child(this.childCount - 1);
  }
  /**
   * Get this node's last named child.
   *
   * See also {@link Node#isNamed}.
   */
  get lastNamedChild() {
    return this.namedChild(this.namedChildCount - 1);
  }
  /**
   * Iterate over this node's children.
   *
   * If you're walking the tree recursively, you may want to use the
   * {@link TreeCursor} APIs directly instead.
   */
  get children() {
    if (!this._children) {
      marshalNode(this);
      C._ts_node_children_wasm(this.tree[0]);
      const count = C.getValue(TRANSFER_BUFFER, "i32");
      const buffer = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
      this._children = new Array(count);
      if (count > 0) {
        let address = buffer;
        for (let i2 = 0; i2 < count; i2++) {
          this._children[i2] = unmarshalNode(this.tree, address);
          address += SIZE_OF_NODE;
        }
        C._free(buffer);
      }
    }
    return this._children;
  }
  /**
   * Iterate over this node's named children.
   *
   * See also {@link Node#children}.
   */
  get namedChildren() {
    if (!this._namedChildren) {
      marshalNode(this);
      C._ts_node_named_children_wasm(this.tree[0]);
      const count = C.getValue(TRANSFER_BUFFER, "i32");
      const buffer = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
      this._namedChildren = new Array(count);
      if (count > 0) {
        let address = buffer;
        for (let i2 = 0; i2 < count; i2++) {
          this._namedChildren[i2] = unmarshalNode(this.tree, address);
          address += SIZE_OF_NODE;
        }
        C._free(buffer);
      }
    }
    return this._namedChildren;
  }
  /**
   * Get the descendants of this node that are the given type, or in the given types array.
   *
   * The types array should contain node type strings, which can be retrieved from {@link Language#types}.
   *
   * Additionally, a `startPosition` and `endPosition` can be passed in to restrict the search to a byte range.
   */
  descendantsOfType(types, startPosition = ZERO_POINT, endPosition = ZERO_POINT) {
    if (!Array.isArray(types)) types = [types];
    const symbols = [];
    const typesBySymbol = this.tree.language.types;
    for (const node_type of types) {
      if (node_type == "ERROR") {
        symbols.push(65535);
      }
    }
    for (let i2 = 0, n = typesBySymbol.length; i2 < n; i2++) {
      if (types.includes(typesBySymbol[i2])) {
        symbols.push(i2);
      }
    }
    const symbolsAddress = C._malloc(SIZE_OF_INT * symbols.length);
    for (let i2 = 0, n = symbols.length; i2 < n; i2++) {
      C.setValue(symbolsAddress + i2 * SIZE_OF_INT, symbols[i2], "i32");
    }
    marshalNode(this);
    C._ts_node_descendants_of_type_wasm(
      this.tree[0],
      symbolsAddress,
      symbols.length,
      startPosition.row,
      startPosition.column,
      endPosition.row,
      endPosition.column
    );
    const descendantCount = C.getValue(TRANSFER_BUFFER, "i32");
    const descendantAddress = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
    const result = new Array(descendantCount);
    if (descendantCount > 0) {
      let address = descendantAddress;
      for (let i2 = 0; i2 < descendantCount; i2++) {
        result[i2] = unmarshalNode(this.tree, address);
        address += SIZE_OF_NODE;
      }
    }
    C._free(descendantAddress);
    C._free(symbolsAddress);
    return result;
  }
  /** Get this node's next sibling. */
  get nextSibling() {
    marshalNode(this);
    C._ts_node_next_sibling_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /** Get this node's previous sibling. */
  get previousSibling() {
    marshalNode(this);
    C._ts_node_prev_sibling_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /**
   * Get this node's next *named* sibling.
   *
   * See also {@link Node#isNamed}.
   */
  get nextNamedSibling() {
    marshalNode(this);
    C._ts_node_next_named_sibling_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /**
   * Get this node's previous *named* sibling.
   *
   * See also {@link Node#isNamed}.
   */
  get previousNamedSibling() {
    marshalNode(this);
    C._ts_node_prev_named_sibling_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /** Get the node's number of descendants, including one for the node itself. */
  get descendantCount() {
    marshalNode(this);
    return C._ts_node_descendant_count_wasm(this.tree[0]);
  }
  /**
   * Get this node's immediate parent.
   * Prefer {@link Node#childWithDescendant} for iterating over this node's ancestors.
   */
  get parent() {
    marshalNode(this);
    C._ts_node_parent_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /**
   * Get the node that contains `descendant`.
   *
   * Note that this can return `descendant` itself.
   */
  childWithDescendant(descendant) {
    marshalNode(this);
    marshalNode(descendant, 1);
    C._ts_node_child_with_descendant_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /** Get the smallest node within this node that spans the given byte range. */
  descendantForIndex(start2, end = start2) {
    if (typeof start2 !== "number" || typeof end !== "number") {
      throw new Error("Arguments must be numbers");
    }
    marshalNode(this);
    const address = TRANSFER_BUFFER + SIZE_OF_NODE;
    C.setValue(address, start2, "i32");
    C.setValue(address + SIZE_OF_INT, end, "i32");
    C._ts_node_descendant_for_index_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /** Get the smallest named node within this node that spans the given byte range. */
  namedDescendantForIndex(start2, end = start2) {
    if (typeof start2 !== "number" || typeof end !== "number") {
      throw new Error("Arguments must be numbers");
    }
    marshalNode(this);
    const address = TRANSFER_BUFFER + SIZE_OF_NODE;
    C.setValue(address, start2, "i32");
    C.setValue(address + SIZE_OF_INT, end, "i32");
    C._ts_node_named_descendant_for_index_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /** Get the smallest node within this node that spans the given point range. */
  descendantForPosition(start2, end = start2) {
    if (!isPoint(start2) || !isPoint(end)) {
      throw new Error("Arguments must be {row, column} objects");
    }
    marshalNode(this);
    const address = TRANSFER_BUFFER + SIZE_OF_NODE;
    marshalPoint(address, start2);
    marshalPoint(address + SIZE_OF_POINT, end);
    C._ts_node_descendant_for_position_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /** Get the smallest named node within this node that spans the given point range. */
  namedDescendantForPosition(start2, end = start2) {
    if (!isPoint(start2) || !isPoint(end)) {
      throw new Error("Arguments must be {row, column} objects");
    }
    marshalNode(this);
    const address = TRANSFER_BUFFER + SIZE_OF_NODE;
    marshalPoint(address, start2);
    marshalPoint(address + SIZE_OF_POINT, end);
    C._ts_node_named_descendant_for_position_wasm(this.tree[0]);
    return unmarshalNode(this.tree);
  }
  /**
   * Create a new {@link TreeCursor} starting from this node.
   *
   * Note that the given node is considered the root of the cursor,
   * and the cursor cannot walk outside this node.
   */
  walk() {
    marshalNode(this);
    C._ts_tree_cursor_new_wasm(this.tree[0]);
    return new TreeCursor(INTERNAL, this.tree);
  }
  /**
   * Edit this node to keep it in-sync with source code that has been edited.
   *
   * This function is only rarely needed. When you edit a syntax tree with
   * the {@link Tree#edit} method, all of the nodes that you retrieve from
   * the tree afterward will already reflect the edit. You only need to
   * use {@link Node#edit} when you have a specific {@link Node} instance that
   * you want to keep and continue to use after an edit.
   */
  edit(edit) {
    if (this.startIndex >= edit.oldEndIndex) {
      this.startIndex = edit.newEndIndex + (this.startIndex - edit.oldEndIndex);
      let subbedPointRow;
      let subbedPointColumn;
      if (this.startPosition.row > edit.oldEndPosition.row) {
        subbedPointRow = this.startPosition.row - edit.oldEndPosition.row;
        subbedPointColumn = this.startPosition.column;
      } else {
        subbedPointRow = 0;
        subbedPointColumn = this.startPosition.column;
        if (this.startPosition.column >= edit.oldEndPosition.column) {
          subbedPointColumn = this.startPosition.column - edit.oldEndPosition.column;
        }
      }
      if (subbedPointRow > 0) {
        this.startPosition.row += subbedPointRow;
        this.startPosition.column = subbedPointColumn;
      } else {
        this.startPosition.column += subbedPointColumn;
      }
    } else if (this.startIndex > edit.startIndex) {
      this.startIndex = edit.newEndIndex;
      this.startPosition.row = edit.newEndPosition.row;
      this.startPosition.column = edit.newEndPosition.column;
    }
  }
  /** Get the S-expression representation of this node. */
  toString() {
    marshalNode(this);
    const address = C._ts_node_to_string_wasm(this.tree[0]);
    const result = C.AsciiToString(address);
    C._free(address);
    return result;
  }
};
function unmarshalCaptures(query, tree, address, patternIndex, result) {
  for (let i2 = 0, n = result.length; i2 < n; i2++) {
    const captureIndex = C.getValue(address, "i32");
    address += SIZE_OF_INT;
    const node = unmarshalNode(tree, address);
    address += SIZE_OF_NODE;
    result[i2] = { patternIndex, name: query.captureNames[captureIndex], node };
  }
  return address;
}
__name(unmarshalCaptures, "unmarshalCaptures");
function marshalNode(node, index = 0) {
  let address = TRANSFER_BUFFER + index * SIZE_OF_NODE;
  C.setValue(address, node.id, "i32");
  address += SIZE_OF_INT;
  C.setValue(address, node.startIndex, "i32");
  address += SIZE_OF_INT;
  C.setValue(address, node.startPosition.row, "i32");
  address += SIZE_OF_INT;
  C.setValue(address, node.startPosition.column, "i32");
  address += SIZE_OF_INT;
  C.setValue(address, node[0], "i32");
}
__name(marshalNode, "marshalNode");
function unmarshalNode(tree, address = TRANSFER_BUFFER) {
  const id = C.getValue(address, "i32");
  address += SIZE_OF_INT;
  if (id === 0) return null;
  const index = C.getValue(address, "i32");
  address += SIZE_OF_INT;
  const row = C.getValue(address, "i32");
  address += SIZE_OF_INT;
  const column = C.getValue(address, "i32");
  address += SIZE_OF_INT;
  const other = C.getValue(address, "i32");
  const result = new Node(INTERNAL, {
    id,
    tree,
    startIndex: index,
    startPosition: { row, column },
    other
  });
  return result;
}
__name(unmarshalNode, "unmarshalNode");
function marshalTreeCursor(cursor, address = TRANSFER_BUFFER) {
  C.setValue(address + 0 * SIZE_OF_INT, cursor[0], "i32");
  C.setValue(address + 1 * SIZE_OF_INT, cursor[1], "i32");
  C.setValue(address + 2 * SIZE_OF_INT, cursor[2], "i32");
  C.setValue(address + 3 * SIZE_OF_INT, cursor[3], "i32");
}
__name(marshalTreeCursor, "marshalTreeCursor");
function unmarshalTreeCursor(cursor) {
  cursor[0] = C.getValue(TRANSFER_BUFFER + 0 * SIZE_OF_INT, "i32");
  cursor[1] = C.getValue(TRANSFER_BUFFER + 1 * SIZE_OF_INT, "i32");
  cursor[2] = C.getValue(TRANSFER_BUFFER + 2 * SIZE_OF_INT, "i32");
  cursor[3] = C.getValue(TRANSFER_BUFFER + 3 * SIZE_OF_INT, "i32");
}
__name(unmarshalTreeCursor, "unmarshalTreeCursor");
function marshalPoint(address, point) {
  C.setValue(address, point.row, "i32");
  C.setValue(address + SIZE_OF_INT, point.column, "i32");
}
__name(marshalPoint, "marshalPoint");
function unmarshalPoint(address) {
  const result = {
    row: C.getValue(address, "i32") >>> 0,
    column: C.getValue(address + SIZE_OF_INT, "i32") >>> 0
  };
  return result;
}
__name(unmarshalPoint, "unmarshalPoint");
function marshalRange(address, range) {
  marshalPoint(address, range.startPosition);
  address += SIZE_OF_POINT;
  marshalPoint(address, range.endPosition);
  address += SIZE_OF_POINT;
  C.setValue(address, range.startIndex, "i32");
  address += SIZE_OF_INT;
  C.setValue(address, range.endIndex, "i32");
  address += SIZE_OF_INT;
}
__name(marshalRange, "marshalRange");
function unmarshalRange(address) {
  const result = {};
  result.startPosition = unmarshalPoint(address);
  address += SIZE_OF_POINT;
  result.endPosition = unmarshalPoint(address);
  address += SIZE_OF_POINT;
  result.startIndex = C.getValue(address, "i32") >>> 0;
  address += SIZE_OF_INT;
  result.endIndex = C.getValue(address, "i32") >>> 0;
  return result;
}
__name(unmarshalRange, "unmarshalRange");
function marshalEdit(edit, address = TRANSFER_BUFFER) {
  marshalPoint(address, edit.startPosition);
  address += SIZE_OF_POINT;
  marshalPoint(address, edit.oldEndPosition);
  address += SIZE_OF_POINT;
  marshalPoint(address, edit.newEndPosition);
  address += SIZE_OF_POINT;
  C.setValue(address, edit.startIndex, "i32");
  address += SIZE_OF_INT;
  C.setValue(address, edit.oldEndIndex, "i32");
  address += SIZE_OF_INT;
  C.setValue(address, edit.newEndIndex, "i32");
  address += SIZE_OF_INT;
}
__name(marshalEdit, "marshalEdit");
function unmarshalLanguageMetadata(address) {
  const major_version = C.getValue(address, "i32");
  const minor_version = C.getValue(address += SIZE_OF_INT, "i32");
  const patch_version = C.getValue(address += SIZE_OF_INT, "i32");
  return { major_version, minor_version, patch_version };
}
__name(unmarshalLanguageMetadata, "unmarshalLanguageMetadata");
var PREDICATE_STEP_TYPE_CAPTURE = 1;
var PREDICATE_STEP_TYPE_STRING = 2;
var QUERY_WORD_REGEX = /[\w-]+/g;
var CaptureQuantifier = {
  Zero: 0,
  ZeroOrOne: 1,
  ZeroOrMore: 2,
  One: 3,
  OneOrMore: 4
};
var isCaptureStep = /* @__PURE__ */ __name((step) => step.type === "capture", "isCaptureStep");
var isStringStep = /* @__PURE__ */ __name((step) => step.type === "string", "isStringStep");
var QueryErrorKind = {
  Syntax: 1,
  NodeName: 2,
  FieldName: 3,
  CaptureName: 4,
  PatternStructure: 5
};
var QueryError = class _QueryError extends Error {
  constructor(kind, info2, index, length) {
    super(_QueryError.formatMessage(kind, info2));
    this.kind = kind;
    this.info = info2;
    this.index = index;
    this.length = length;
    this.name = "QueryError";
  }
  static {
    __name(this, "QueryError");
  }
  /** Formats an error message based on the error kind and info */
  static formatMessage(kind, info2) {
    switch (kind) {
      case QueryErrorKind.NodeName:
        return `Bad node name '${info2.word}'`;
      case QueryErrorKind.FieldName:
        return `Bad field name '${info2.word}'`;
      case QueryErrorKind.CaptureName:
        return `Bad capture name @${info2.word}`;
      case QueryErrorKind.PatternStructure:
        return `Bad pattern structure at offset ${info2.suffix}`;
      case QueryErrorKind.Syntax:
        return `Bad syntax at offset ${info2.suffix}`;
    }
  }
};
function parseAnyPredicate(steps, index, operator, textPredicates) {
  if (steps.length !== 3) {
    throw new Error(
      `Wrong number of arguments to \`#${operator}\` predicate. Expected 2, got ${steps.length - 1}`
    );
  }
  if (!isCaptureStep(steps[1])) {
    throw new Error(
      `First argument of \`#${operator}\` predicate must be a capture. Got "${steps[1].value}"`
    );
  }
  const isPositive = operator === "eq?" || operator === "any-eq?";
  const matchAll = !operator.startsWith("any-");
  if (isCaptureStep(steps[2])) {
    const captureName1 = steps[1].name;
    const captureName2 = steps[2].name;
    textPredicates[index].push((captures) => {
      const nodes1 = [];
      const nodes2 = [];
      for (const c of captures) {
        if (c.name === captureName1) nodes1.push(c.node);
        if (c.name === captureName2) nodes2.push(c.node);
      }
      const compare = /* @__PURE__ */ __name((n1, n2, positive) => {
        return positive ? n1.text === n2.text : n1.text !== n2.text;
      }, "compare");
      return matchAll ? nodes1.every((n1) => nodes2.some((n2) => compare(n1, n2, isPositive))) : nodes1.some((n1) => nodes2.some((n2) => compare(n1, n2, isPositive)));
    });
  } else {
    const captureName = steps[1].name;
    const stringValue2 = steps[2].value;
    const matches = /* @__PURE__ */ __name((n) => n.text === stringValue2, "matches");
    const doesNotMatch = /* @__PURE__ */ __name((n) => n.text !== stringValue2, "doesNotMatch");
    textPredicates[index].push((captures) => {
      const nodes = [];
      for (const c of captures) {
        if (c.name === captureName) nodes.push(c.node);
      }
      const test = isPositive ? matches : doesNotMatch;
      return matchAll ? nodes.every(test) : nodes.some(test);
    });
  }
}
__name(parseAnyPredicate, "parseAnyPredicate");
function parseMatchPredicate(steps, index, operator, textPredicates) {
  if (steps.length !== 3) {
    throw new Error(
      `Wrong number of arguments to \`#${operator}\` predicate. Expected 2, got ${steps.length - 1}.`
    );
  }
  if (steps[1].type !== "capture") {
    throw new Error(
      `First argument of \`#${operator}\` predicate must be a capture. Got "${steps[1].value}".`
    );
  }
  if (steps[2].type !== "string") {
    throw new Error(
      `Second argument of \`#${operator}\` predicate must be a string. Got @${steps[2].name}.`
    );
  }
  const isPositive = operator === "match?" || operator === "any-match?";
  const matchAll = !operator.startsWith("any-");
  const captureName = steps[1].name;
  const regex = new RegExp(steps[2].value);
  textPredicates[index].push((captures) => {
    const nodes = [];
    for (const c of captures) {
      if (c.name === captureName) nodes.push(c.node.text);
    }
    const test = /* @__PURE__ */ __name((text, positive) => {
      return positive ? regex.test(text) : !regex.test(text);
    }, "test");
    if (nodes.length === 0) return !isPositive;
    return matchAll ? nodes.every((text) => test(text, isPositive)) : nodes.some((text) => test(text, isPositive));
  });
}
__name(parseMatchPredicate, "parseMatchPredicate");
function parseAnyOfPredicate(steps, index, operator, textPredicates) {
  if (steps.length < 2) {
    throw new Error(
      `Wrong number of arguments to \`#${operator}\` predicate. Expected at least 1. Got ${steps.length - 1}.`
    );
  }
  if (steps[1].type !== "capture") {
    throw new Error(
      `First argument of \`#${operator}\` predicate must be a capture. Got "${steps[1].value}".`
    );
  }
  const isPositive = operator === "any-of?";
  const captureName = steps[1].name;
  const stringSteps = steps.slice(2);
  if (!stringSteps.every(isStringStep)) {
    throw new Error(
      `Arguments to \`#${operator}\` predicate must be strings.".`
    );
  }
  const values = stringSteps.map((s) => s.value);
  textPredicates[index].push((captures) => {
    const nodes = [];
    for (const c of captures) {
      if (c.name === captureName) nodes.push(c.node.text);
    }
    if (nodes.length === 0) return !isPositive;
    return nodes.every((text) => values.includes(text)) === isPositive;
  });
}
__name(parseAnyOfPredicate, "parseAnyOfPredicate");
function parseIsPredicate(steps, index, operator, assertedProperties, refutedProperties) {
  if (steps.length < 2 || steps.length > 3) {
    throw new Error(
      `Wrong number of arguments to \`#${operator}\` predicate. Expected 1 or 2. Got ${steps.length - 1}.`
    );
  }
  if (!steps.every(isStringStep)) {
    throw new Error(
      `Arguments to \`#${operator}\` predicate must be strings.".`
    );
  }
  const properties = operator === "is?" ? assertedProperties : refutedProperties;
  if (!properties[index]) properties[index] = {};
  properties[index][steps[1].value] = steps[2]?.value ?? null;
}
__name(parseIsPredicate, "parseIsPredicate");
function parseSetDirective(steps, index, setProperties) {
  if (steps.length < 2 || steps.length > 3) {
    throw new Error(`Wrong number of arguments to \`#set!\` predicate. Expected 1 or 2. Got ${steps.length - 1}.`);
  }
  if (!steps.every(isStringStep)) {
    throw new Error(`Arguments to \`#set!\` predicate must be strings.".`);
  }
  if (!setProperties[index]) setProperties[index] = {};
  setProperties[index][steps[1].value] = steps[2]?.value ?? null;
}
__name(parseSetDirective, "parseSetDirective");
function parsePattern(index, stepType, stepValueId, captureNames, stringValues, steps, textPredicates, predicates, setProperties, assertedProperties, refutedProperties) {
  if (stepType === PREDICATE_STEP_TYPE_CAPTURE) {
    const name2 = captureNames[stepValueId];
    steps.push({ type: "capture", name: name2 });
  } else if (stepType === PREDICATE_STEP_TYPE_STRING) {
    steps.push({ type: "string", value: stringValues[stepValueId] });
  } else if (steps.length > 0) {
    if (steps[0].type !== "string") {
      throw new Error("Predicates must begin with a literal value");
    }
    const operator = steps[0].value;
    switch (operator) {
      case "any-not-eq?":
      case "not-eq?":
      case "any-eq?":
      case "eq?":
        parseAnyPredicate(steps, index, operator, textPredicates);
        break;
      case "any-not-match?":
      case "not-match?":
      case "any-match?":
      case "match?":
        parseMatchPredicate(steps, index, operator, textPredicates);
        break;
      case "not-any-of?":
      case "any-of?":
        parseAnyOfPredicate(steps, index, operator, textPredicates);
        break;
      case "is?":
      case "is-not?":
        parseIsPredicate(steps, index, operator, assertedProperties, refutedProperties);
        break;
      case "set!":
        parseSetDirective(steps, index, setProperties);
        break;
      default:
        predicates[index].push({ operator, operands: steps.slice(1) });
    }
    steps.length = 0;
  }
}
__name(parsePattern, "parsePattern");
var Query = class {
  static {
    __name(this, "Query");
  }
  /** @internal */
  [0] = 0;
  // Internal handle for WASM
  /** @internal */
  exceededMatchLimit;
  /** @internal */
  textPredicates;
  /** The names of the captures used in the query. */
  captureNames;
  /** The quantifiers of the captures used in the query. */
  captureQuantifiers;
  /**
   * The other user-defined predicates associated with the given index.
   *
   * This includes predicates with operators other than:
   * - `match?`
   * - `eq?` and `not-eq?`
   * - `any-of?` and `not-any-of?`
   * - `is?` and `is-not?`
   * - `set!`
   */
  predicates;
  /** The properties for predicates with the operator `set!`. */
  setProperties;
  /** The properties for predicates with the operator `is?`. */
  assertedProperties;
  /** The properties for predicates with the operator `is-not?`. */
  refutedProperties;
  /** The maximum number of in-progress matches for this cursor. */
  matchLimit;
  /**
   * Create a new query from a string containing one or more S-expression
   * patterns.
   *
   * The query is associated with a particular language, and can only be run
   * on syntax nodes parsed with that language. References to Queries can be
   * shared between multiple threads.
   *
   * @link {@see https://tree-sitter.github.io/tree-sitter/using-parsers/queries}
   */
  constructor(language, source) {
    const sourceLength = C.lengthBytesUTF8(source);
    const sourceAddress = C._malloc(sourceLength + 1);
    C.stringToUTF8(source, sourceAddress, sourceLength + 1);
    const address = C._ts_query_new(
      language[0],
      sourceAddress,
      sourceLength,
      TRANSFER_BUFFER,
      TRANSFER_BUFFER + SIZE_OF_INT
    );
    if (!address) {
      const errorId = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
      const errorByte = C.getValue(TRANSFER_BUFFER, "i32");
      const errorIndex = C.UTF8ToString(sourceAddress, errorByte).length;
      const suffix = source.slice(errorIndex, errorIndex + 100).split("\n")[0];
      const word = suffix.match(QUERY_WORD_REGEX)?.[0] ?? "";
      C._free(sourceAddress);
      switch (errorId) {
        case QueryErrorKind.Syntax:
          throw new QueryError(QueryErrorKind.Syntax, { suffix: `${errorIndex}: '${suffix}'...` }, errorIndex, 0);
        case QueryErrorKind.NodeName:
          throw new QueryError(errorId, { word }, errorIndex, word.length);
        case QueryErrorKind.FieldName:
          throw new QueryError(errorId, { word }, errorIndex, word.length);
        case QueryErrorKind.CaptureName:
          throw new QueryError(errorId, { word }, errorIndex, word.length);
        case QueryErrorKind.PatternStructure:
          throw new QueryError(errorId, { suffix: `${errorIndex}: '${suffix}'...` }, errorIndex, 0);
      }
    }
    const stringCount = C._ts_query_string_count(address);
    const captureCount = C._ts_query_capture_count(address);
    const patternCount = C._ts_query_pattern_count(address);
    const captureNames = new Array(captureCount);
    const captureQuantifiers = new Array(patternCount);
    const stringValues = new Array(stringCount);
    for (let i2 = 0; i2 < captureCount; i2++) {
      const nameAddress = C._ts_query_capture_name_for_id(
        address,
        i2,
        TRANSFER_BUFFER
      );
      const nameLength = C.getValue(TRANSFER_BUFFER, "i32");
      captureNames[i2] = C.UTF8ToString(nameAddress, nameLength);
    }
    for (let i2 = 0; i2 < patternCount; i2++) {
      const captureQuantifiersArray = new Array(captureCount);
      for (let j = 0; j < captureCount; j++) {
        const quantifier = C._ts_query_capture_quantifier_for_id(address, i2, j);
        captureQuantifiersArray[j] = quantifier;
      }
      captureQuantifiers[i2] = captureQuantifiersArray;
    }
    for (let i2 = 0; i2 < stringCount; i2++) {
      const valueAddress = C._ts_query_string_value_for_id(
        address,
        i2,
        TRANSFER_BUFFER
      );
      const nameLength = C.getValue(TRANSFER_BUFFER, "i32");
      stringValues[i2] = C.UTF8ToString(valueAddress, nameLength);
    }
    const setProperties = new Array(patternCount);
    const assertedProperties = new Array(patternCount);
    const refutedProperties = new Array(patternCount);
    const predicates = new Array(patternCount);
    const textPredicates = new Array(patternCount);
    for (let i2 = 0; i2 < patternCount; i2++) {
      const predicatesAddress = C._ts_query_predicates_for_pattern(address, i2, TRANSFER_BUFFER);
      const stepCount = C.getValue(TRANSFER_BUFFER, "i32");
      predicates[i2] = [];
      textPredicates[i2] = [];
      const steps = new Array();
      let stepAddress = predicatesAddress;
      for (let j = 0; j < stepCount; j++) {
        const stepType = C.getValue(stepAddress, "i32");
        stepAddress += SIZE_OF_INT;
        const stepValueId = C.getValue(stepAddress, "i32");
        stepAddress += SIZE_OF_INT;
        parsePattern(
          i2,
          stepType,
          stepValueId,
          captureNames,
          stringValues,
          steps,
          textPredicates,
          predicates,
          setProperties,
          assertedProperties,
          refutedProperties
        );
      }
      Object.freeze(textPredicates[i2]);
      Object.freeze(predicates[i2]);
      Object.freeze(setProperties[i2]);
      Object.freeze(assertedProperties[i2]);
      Object.freeze(refutedProperties[i2]);
    }
    C._free(sourceAddress);
    this[0] = address;
    this.captureNames = captureNames;
    this.captureQuantifiers = captureQuantifiers;
    this.textPredicates = textPredicates;
    this.predicates = predicates;
    this.setProperties = setProperties;
    this.assertedProperties = assertedProperties;
    this.refutedProperties = refutedProperties;
    this.exceededMatchLimit = false;
  }
  /** Delete the query, freeing its resources. */
  delete() {
    C._ts_query_delete(this[0]);
    this[0] = 0;
  }
  /**
   * Iterate over all of the matches in the order that they were found.
   *
   * Each match contains the index of the pattern that matched, and a list of
   * captures. Because multiple patterns can match the same set of nodes,
   * one match may contain captures that appear *before* some of the
   * captures from a previous match.
   *
   * @param {Node} node - The node to execute the query on.
   *
   * @param {QueryOptions} options - Options for query execution.
   */
  matches(node, options = {}) {
    const startPosition = options.startPosition ?? ZERO_POINT;
    const endPosition = options.endPosition ?? ZERO_POINT;
    const startIndex = options.startIndex ?? 0;
    const endIndex = options.endIndex ?? 0;
    const matchLimit = options.matchLimit ?? 4294967295;
    const maxStartDepth = options.maxStartDepth ?? 4294967295;
    const timeoutMicros = options.timeoutMicros ?? 0;
    const progressCallback = options.progressCallback;
    if (typeof matchLimit !== "number") {
      throw new Error("Arguments must be numbers");
    }
    this.matchLimit = matchLimit;
    if (endIndex !== 0 && startIndex > endIndex) {
      throw new Error("`startIndex` cannot be greater than `endIndex`");
    }
    if (endPosition !== ZERO_POINT && (startPosition.row > endPosition.row || startPosition.row === endPosition.row && startPosition.column > endPosition.column)) {
      throw new Error("`startPosition` cannot be greater than `endPosition`");
    }
    if (progressCallback) {
      C.currentQueryProgressCallback = progressCallback;
    }
    marshalNode(node);
    C._ts_query_matches_wasm(
      this[0],
      node.tree[0],
      startPosition.row,
      startPosition.column,
      endPosition.row,
      endPosition.column,
      startIndex,
      endIndex,
      matchLimit,
      maxStartDepth,
      timeoutMicros
    );
    const rawCount = C.getValue(TRANSFER_BUFFER, "i32");
    const startAddress = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
    const didExceedMatchLimit = C.getValue(TRANSFER_BUFFER + 2 * SIZE_OF_INT, "i32");
    const result = new Array(rawCount);
    this.exceededMatchLimit = Boolean(didExceedMatchLimit);
    let filteredCount = 0;
    let address = startAddress;
    for (let i2 = 0; i2 < rawCount; i2++) {
      const patternIndex = C.getValue(address, "i32");
      address += SIZE_OF_INT;
      const captureCount = C.getValue(address, "i32");
      address += SIZE_OF_INT;
      const captures = new Array(captureCount);
      address = unmarshalCaptures(this, node.tree, address, patternIndex, captures);
      if (this.textPredicates[patternIndex].every((p) => p(captures))) {
        result[filteredCount] = { pattern: patternIndex, patternIndex, captures };
        const setProperties = this.setProperties[patternIndex];
        result[filteredCount].setProperties = setProperties;
        const assertedProperties = this.assertedProperties[patternIndex];
        result[filteredCount].assertedProperties = assertedProperties;
        const refutedProperties = this.refutedProperties[patternIndex];
        result[filteredCount].refutedProperties = refutedProperties;
        filteredCount++;
      }
    }
    result.length = filteredCount;
    C._free(startAddress);
    C.currentQueryProgressCallback = null;
    return result;
  }
  /**
   * Iterate over all of the individual captures in the order that they
   * appear.
   *
   * This is useful if you don't care about which pattern matched, and just
   * want a single, ordered sequence of captures.
   *
   * @param {Node} node - The node to execute the query on.
   *
   * @param {QueryOptions} options - Options for query execution.
   */
  captures(node, options = {}) {
    const startPosition = options.startPosition ?? ZERO_POINT;
    const endPosition = options.endPosition ?? ZERO_POINT;
    const startIndex = options.startIndex ?? 0;
    const endIndex = options.endIndex ?? 0;
    const matchLimit = options.matchLimit ?? 4294967295;
    const maxStartDepth = options.maxStartDepth ?? 4294967295;
    const timeoutMicros = options.timeoutMicros ?? 0;
    const progressCallback = options.progressCallback;
    if (typeof matchLimit !== "number") {
      throw new Error("Arguments must be numbers");
    }
    this.matchLimit = matchLimit;
    if (endIndex !== 0 && startIndex > endIndex) {
      throw new Error("`startIndex` cannot be greater than `endIndex`");
    }
    if (endPosition !== ZERO_POINT && (startPosition.row > endPosition.row || startPosition.row === endPosition.row && startPosition.column > endPosition.column)) {
      throw new Error("`startPosition` cannot be greater than `endPosition`");
    }
    if (progressCallback) {
      C.currentQueryProgressCallback = progressCallback;
    }
    marshalNode(node);
    C._ts_query_captures_wasm(
      this[0],
      node.tree[0],
      startPosition.row,
      startPosition.column,
      endPosition.row,
      endPosition.column,
      startIndex,
      endIndex,
      matchLimit,
      maxStartDepth,
      timeoutMicros
    );
    const count = C.getValue(TRANSFER_BUFFER, "i32");
    const startAddress = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
    const didExceedMatchLimit = C.getValue(TRANSFER_BUFFER + 2 * SIZE_OF_INT, "i32");
    const result = new Array();
    this.exceededMatchLimit = Boolean(didExceedMatchLimit);
    const captures = new Array();
    let address = startAddress;
    for (let i2 = 0; i2 < count; i2++) {
      const patternIndex = C.getValue(address, "i32");
      address += SIZE_OF_INT;
      const captureCount = C.getValue(address, "i32");
      address += SIZE_OF_INT;
      const captureIndex = C.getValue(address, "i32");
      address += SIZE_OF_INT;
      captures.length = captureCount;
      address = unmarshalCaptures(this, node.tree, address, patternIndex, captures);
      if (this.textPredicates[patternIndex].every((p) => p(captures))) {
        const capture = captures[captureIndex];
        const setProperties = this.setProperties[patternIndex];
        capture.setProperties = setProperties;
        const assertedProperties = this.assertedProperties[patternIndex];
        capture.assertedProperties = assertedProperties;
        const refutedProperties = this.refutedProperties[patternIndex];
        capture.refutedProperties = refutedProperties;
        result.push(capture);
      }
    }
    C._free(startAddress);
    C.currentQueryProgressCallback = null;
    return result;
  }
  /** Get the predicates for a given pattern. */
  predicatesForPattern(patternIndex) {
    return this.predicates[patternIndex];
  }
  /**
   * Disable a certain capture within a query.
   *
   * This prevents the capture from being returned in matches, and also
   * avoids any resource usage associated with recording the capture.
   */
  disableCapture(captureName) {
    const captureNameLength = C.lengthBytesUTF8(captureName);
    const captureNameAddress = C._malloc(captureNameLength + 1);
    C.stringToUTF8(captureName, captureNameAddress, captureNameLength + 1);
    C._ts_query_disable_capture(this[0], captureNameAddress, captureNameLength);
    C._free(captureNameAddress);
  }
  /**
   * Disable a certain pattern within a query.
   *
   * This prevents the pattern from matching, and also avoids any resource
   * usage associated with the pattern. This throws an error if the pattern
   * index is out of bounds.
   */
  disablePattern(patternIndex) {
    if (patternIndex >= this.predicates.length) {
      throw new Error(
        `Pattern index is ${patternIndex} but the pattern count is ${this.predicates.length}`
      );
    }
    C._ts_query_disable_pattern(this[0], patternIndex);
  }
  /**
   * Check if, on its last execution, this cursor exceeded its maximum number
   * of in-progress matches.
   */
  didExceedMatchLimit() {
    return this.exceededMatchLimit;
  }
  /** Get the byte offset where the given pattern starts in the query's source. */
  startIndexForPattern(patternIndex) {
    if (patternIndex >= this.predicates.length) {
      throw new Error(
        `Pattern index is ${patternIndex} but the pattern count is ${this.predicates.length}`
      );
    }
    return C._ts_query_start_byte_for_pattern(this[0], patternIndex);
  }
  /** Get the byte offset where the given pattern ends in the query's source. */
  endIndexForPattern(patternIndex) {
    if (patternIndex >= this.predicates.length) {
      throw new Error(
        `Pattern index is ${patternIndex} but the pattern count is ${this.predicates.length}`
      );
    }
    return C._ts_query_end_byte_for_pattern(this[0], patternIndex);
  }
  /** Get the number of patterns in the query. */
  patternCount() {
    return C._ts_query_pattern_count(this[0]);
  }
  /** Get the index for a given capture name. */
  captureIndexForName(captureName) {
    return this.captureNames.indexOf(captureName);
  }
  /** Check if a given pattern within a query has a single root node. */
  isPatternRooted(patternIndex) {
    return C._ts_query_is_pattern_rooted(this[0], patternIndex) === 1;
  }
  /** Check if a given pattern within a query has a single root node. */
  isPatternNonLocal(patternIndex) {
    return C._ts_query_is_pattern_non_local(this[0], patternIndex) === 1;
  }
  /**
   * Check if a given step in a query is 'definite'.
   *
   * A query step is 'definite' if its parent pattern will be guaranteed to
   * match successfully once it reaches the step.
   */
  isPatternGuaranteedAtStep(byteIndex) {
    return C._ts_query_is_pattern_guaranteed_at_step(this[0], byteIndex) === 1;
  }
};
var LANGUAGE_FUNCTION_REGEX = /^tree_sitter_\w+$/;
var Language = class _Language {
  static {
    __name(this, "Language");
  }
  /** @internal */
  [0] = 0;
  // Internal handle for WASM
  /**
   * A list of all node types in the language. The index of each type in this
   * array is its node type id.
   */
  types;
  /**
   * A list of all field names in the language. The index of each field name in
   * this array is its field id.
   */
  fields;
  /** @internal */
  constructor(internal, address) {
    assertInternal(internal);
    this[0] = address;
    this.types = new Array(C._ts_language_symbol_count(this[0]));
    for (let i2 = 0, n = this.types.length; i2 < n; i2++) {
      if (C._ts_language_symbol_type(this[0], i2) < 2) {
        this.types[i2] = C.UTF8ToString(C._ts_language_symbol_name(this[0], i2));
      }
    }
    this.fields = new Array(C._ts_language_field_count(this[0]) + 1);
    for (let i2 = 0, n = this.fields.length; i2 < n; i2++) {
      const fieldName = C._ts_language_field_name_for_id(this[0], i2);
      if (fieldName !== 0) {
        this.fields[i2] = C.UTF8ToString(fieldName);
      } else {
        this.fields[i2] = null;
      }
    }
  }
  /**
   * Gets the name of the language.
   */
  get name() {
    const ptr = C._ts_language_name(this[0]);
    if (ptr === 0) return null;
    return C.UTF8ToString(ptr);
  }
  /**
   * @deprecated since version 0.25.0, use {@link Language#abiVersion} instead
   * Gets the version of the language.
   */
  get version() {
    return C._ts_language_version(this[0]);
  }
  /**
   * Gets the ABI version of the language.
   */
  get abiVersion() {
    return C._ts_language_abi_version(this[0]);
  }
  /**
  * Get the metadata for this language. This information is generated by the
  * CLI, and relies on the language author providing the correct metadata in
  * the language's `tree-sitter.json` file.
  */
  get metadata() {
    C._ts_language_metadata(this[0]);
    const length = C.getValue(TRANSFER_BUFFER, "i32");
    const address = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
    if (length === 0) return null;
    return unmarshalLanguageMetadata(address);
  }
  /**
   * Gets the number of fields in the language.
   */
  get fieldCount() {
    return this.fields.length - 1;
  }
  /**
   * Gets the number of states in the language.
   */
  get stateCount() {
    return C._ts_language_state_count(this[0]);
  }
  /**
   * Get the field id for a field name.
   */
  fieldIdForName(fieldName) {
    const result = this.fields.indexOf(fieldName);
    return result !== -1 ? result : null;
  }
  /**
   * Get the field name for a field id.
   */
  fieldNameForId(fieldId) {
    return this.fields[fieldId] ?? null;
  }
  /**
   * Get the node type id for a node type name.
   */
  idForNodeType(type, named) {
    const typeLength = C.lengthBytesUTF8(type);
    const typeAddress = C._malloc(typeLength + 1);
    C.stringToUTF8(type, typeAddress, typeLength + 1);
    const result = C._ts_language_symbol_for_name(this[0], typeAddress, typeLength, named ? 1 : 0);
    C._free(typeAddress);
    return result || null;
  }
  /**
   * Gets the number of node types in the language.
   */
  get nodeTypeCount() {
    return C._ts_language_symbol_count(this[0]);
  }
  /**
   * Get the node type name for a node type id.
   */
  nodeTypeForId(typeId) {
    const name2 = C._ts_language_symbol_name(this[0], typeId);
    return name2 ? C.UTF8ToString(name2) : null;
  }
  /**
   * Check if a node type is named.
   *
   * @see {@link https://tree-sitter.github.io/tree-sitter/using-parsers/2-basic-parsing.html#named-vs-anonymous-nodes}
   */
  nodeTypeIsNamed(typeId) {
    return C._ts_language_type_is_named_wasm(this[0], typeId) ? true : false;
  }
  /**
   * Check if a node type is visible.
   */
  nodeTypeIsVisible(typeId) {
    return C._ts_language_type_is_visible_wasm(this[0], typeId) ? true : false;
  }
  /**
   * Get the supertypes ids of this language.
   *
   * @see {@link https://tree-sitter.github.io/tree-sitter/using-parsers/6-static-node-types.html?highlight=supertype#supertype-nodes}
   */
  get supertypes() {
    C._ts_language_supertypes_wasm(this[0]);
    const count = C.getValue(TRANSFER_BUFFER, "i32");
    const buffer = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
    const result = new Array(count);
    if (count > 0) {
      let address = buffer;
      for (let i2 = 0; i2 < count; i2++) {
        result[i2] = C.getValue(address, "i16");
        address += SIZE_OF_SHORT;
      }
    }
    return result;
  }
  /**
   * Get the subtype ids for a given supertype node id.
   */
  subtypes(supertype) {
    C._ts_language_subtypes_wasm(this[0], supertype);
    const count = C.getValue(TRANSFER_BUFFER, "i32");
    const buffer = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
    const result = new Array(count);
    if (count > 0) {
      let address = buffer;
      for (let i2 = 0; i2 < count; i2++) {
        result[i2] = C.getValue(address, "i16");
        address += SIZE_OF_SHORT;
      }
    }
    return result;
  }
  /**
   * Get the next state id for a given state id and node type id.
   */
  nextState(stateId, typeId) {
    return C._ts_language_next_state(this[0], stateId, typeId);
  }
  /**
   * Create a new lookahead iterator for this language and parse state.
   *
   * This returns `null` if state is invalid for this language.
   *
   * Iterating {@link LookaheadIterator} will yield valid symbols in the given
   * parse state. Newly created lookahead iterators will return the `ERROR`
   * symbol from {@link LookaheadIterator#currentType}.
   *
   * Lookahead iterators can be useful for generating suggestions and improving
   * syntax error diagnostics. To get symbols valid in an `ERROR` node, use the
   * lookahead iterator on its first leaf node state. For `MISSING` nodes, a
   * lookahead iterator created on the previous non-extra leaf node may be
   * appropriate.
   */
  lookaheadIterator(stateId) {
    const address = C._ts_lookahead_iterator_new(this[0], stateId);
    if (address) return new LookaheadIterator(INTERNAL, address, this);
    return null;
  }
  /**
   * @deprecated since version 0.25.0, call `new` on a {@link Query} instead
   *
   * Create a new query from a string containing one or more S-expression
   * patterns.
   *
   * The query is associated with a particular language, and can only be run
   * on syntax nodes parsed with that language. References to Queries can be
   * shared between multiple threads.
   *
   * @link {@see https://tree-sitter.github.io/tree-sitter/using-parsers/queries}
   */
  query(source) {
    console.warn("Language.query is deprecated. Use new Query(language, source) instead.");
    return new Query(this, source);
  }
  /**
   * Load a language from a WebAssembly module.
   * The module can be provided as a path to a file or as a buffer.
   */
  static async load(input) {
    let bytes;
    if (input instanceof Uint8Array) {
      bytes = Promise.resolve(input);
    } else {
      if (globalThis.process?.versions.node) {
        const fs2 = await import("fs/promises");
        bytes = fs2.readFile(input);
      } else {
        bytes = fetch(input).then((response) => response.arrayBuffer().then((buffer) => {
          if (response.ok) {
            return new Uint8Array(buffer);
          } else {
            const body2 = new TextDecoder("utf-8").decode(buffer);
            throw new Error(`Language.load failed with status ${response.status}.

${body2}`);
          }
        }));
      }
    }
    const mod = await C.loadWebAssemblyModule(await bytes, { loadAsync: true });
    const symbolNames = Object.keys(mod);
    const functionName = symbolNames.find((key) => LANGUAGE_FUNCTION_REGEX.test(key) && !key.includes("external_scanner_"));
    if (!functionName) {
      console.log(`Couldn't find language function in WASM file. Symbols:
${JSON.stringify(symbolNames, null, 2)}`);
      throw new Error("Language.load failed: no language function found in WASM file");
    }
    const languageAddress = mod[functionName]();
    return new _Language(INTERNAL, languageAddress);
  }
};
var Module2 = (() => {
  var _scriptName = import.meta.url;
  return async function(moduleArg = {}) {
    var moduleRtn;
    var Module = moduleArg;
    var readyPromiseResolve, readyPromiseReject;
    var readyPromise = new Promise((resolve3, reject) => {
      readyPromiseResolve = resolve3;
      readyPromiseReject = reject;
    });
    var ENVIRONMENT_IS_WEB = typeof window == "object";
    var ENVIRONMENT_IS_WORKER = typeof WorkerGlobalScope != "undefined";
    var ENVIRONMENT_IS_NODE = typeof process == "object" && typeof process.versions == "object" && typeof process.versions.node == "string" && process.type != "renderer";
    var ENVIRONMENT_IS_SHELL = !ENVIRONMENT_IS_WEB && !ENVIRONMENT_IS_NODE && !ENVIRONMENT_IS_WORKER;
    if (ENVIRONMENT_IS_NODE) {
      const { createRequire } = await import("module");
      var require = createRequire(import.meta.url);
    }
    Module.currentQueryProgressCallback = null;
    Module.currentProgressCallback = null;
    Module.currentLogCallback = null;
    Module.currentParseCallback = null;
    var moduleOverrides = Object.assign({}, Module);
    var arguments_ = [];
    var thisProgram = "./this.program";
    var quit_ = /* @__PURE__ */ __name((status, toThrow) => {
      throw toThrow;
    }, "quit_");
    var scriptDirectory = "";
    function locateFile(path) {
      if (Module["locateFile"]) {
        return Module["locateFile"](path, scriptDirectory);
      }
      return scriptDirectory + path;
    }
    __name(locateFile, "locateFile");
    var readAsync, readBinary;
    if (ENVIRONMENT_IS_NODE) {
      var fs = require("fs");
      var nodePath = require("path");
      if (!import.meta.url.startsWith("data:")) {
        scriptDirectory = nodePath.dirname(require("url").fileURLToPath(import.meta.url)) + "/";
      }
      readBinary = /* @__PURE__ */ __name((filename) => {
        filename = isFileURI(filename) ? new URL(filename) : filename;
        var ret = fs.readFileSync(filename);
        return ret;
      }, "readBinary");
      readAsync = /* @__PURE__ */ __name(async (filename, binary2 = true) => {
        filename = isFileURI(filename) ? new URL(filename) : filename;
        var ret = fs.readFileSync(filename, binary2 ? void 0 : "utf8");
        return ret;
      }, "readAsync");
      if (!Module["thisProgram"] && process.argv.length > 1) {
        thisProgram = process.argv[1].replace(/\\/g, "/");
      }
      arguments_ = process.argv.slice(2);
      quit_ = /* @__PURE__ */ __name((status, toThrow) => {
        process.exitCode = status;
        throw toThrow;
      }, "quit_");
    } else if (ENVIRONMENT_IS_WEB || ENVIRONMENT_IS_WORKER) {
      if (ENVIRONMENT_IS_WORKER) {
        scriptDirectory = self.location.href;
      } else if (typeof document != "undefined" && document.currentScript) {
        scriptDirectory = document.currentScript.src;
      }
      if (_scriptName) {
        scriptDirectory = _scriptName;
      }
      if (scriptDirectory.startsWith("blob:")) {
        scriptDirectory = "";
      } else {
        scriptDirectory = scriptDirectory.slice(0, scriptDirectory.replace(/[?#].*/, "").lastIndexOf("/") + 1);
      }
      {
        if (ENVIRONMENT_IS_WORKER) {
          readBinary = /* @__PURE__ */ __name((url) => {
            var xhr = new XMLHttpRequest();
            xhr.open("GET", url, false);
            xhr.responseType = "arraybuffer";
            xhr.send(null);
            return new Uint8Array(
              /** @type{!ArrayBuffer} */
              xhr.response
            );
          }, "readBinary");
        }
        readAsync = /* @__PURE__ */ __name(async (url) => {
          if (isFileURI(url)) {
            return new Promise((resolve3, reject) => {
              var xhr = new XMLHttpRequest();
              xhr.open("GET", url, true);
              xhr.responseType = "arraybuffer";
              xhr.onload = () => {
                if (xhr.status == 200 || xhr.status == 0 && xhr.response) {
                  resolve3(xhr.response);
                  return;
                }
                reject(xhr.status);
              };
              xhr.onerror = reject;
              xhr.send(null);
            });
          }
          var response = await fetch(url, {
            credentials: "same-origin"
          });
          if (response.ok) {
            return response.arrayBuffer();
          }
          throw new Error(response.status + " : " + response.url);
        }, "readAsync");
      }
    } else {
    }
    var out = Module["print"] || console.log.bind(console);
    var err = Module["printErr"] || console.error.bind(console);
    Object.assign(Module, moduleOverrides);
    moduleOverrides = null;
    if (Module["arguments"]) arguments_ = Module["arguments"];
    if (Module["thisProgram"]) thisProgram = Module["thisProgram"];
    var dynamicLibraries = Module["dynamicLibraries"] || [];
    var wasmBinary = Module["wasmBinary"];
    var wasmMemory;
    var ABORT = false;
    var EXITSTATUS;
    function assert(condition, text) {
      if (!condition) {
        abort(text);
      }
    }
    __name(assert, "assert");
    var HEAP, HEAP8, HEAPU8, HEAP16, HEAPU16, HEAP32, HEAPU32, HEAPF32, HEAP64, HEAPU64, HEAPF64;
    var HEAP_DATA_VIEW;
    var runtimeInitialized = false;
    var isFileURI = /* @__PURE__ */ __name((filename) => filename.startsWith("file://"), "isFileURI");
    function updateMemoryViews() {
      var b = wasmMemory.buffer;
      Module["HEAP_DATA_VIEW"] = HEAP_DATA_VIEW = new DataView(b);
      Module["HEAP8"] = HEAP8 = new Int8Array(b);
      Module["HEAP16"] = HEAP16 = new Int16Array(b);
      Module["HEAPU8"] = HEAPU8 = new Uint8Array(b);
      Module["HEAPU16"] = HEAPU16 = new Uint16Array(b);
      Module["HEAP32"] = HEAP32 = new Int32Array(b);
      Module["HEAPU32"] = HEAPU32 = new Uint32Array(b);
      Module["HEAPF32"] = HEAPF32 = new Float32Array(b);
      Module["HEAPF64"] = HEAPF64 = new Float64Array(b);
      Module["HEAP64"] = HEAP64 = new BigInt64Array(b);
      Module["HEAPU64"] = HEAPU64 = new BigUint64Array(b);
    }
    __name(updateMemoryViews, "updateMemoryViews");
    if (Module["wasmMemory"]) {
      wasmMemory = Module["wasmMemory"];
    } else {
      var INITIAL_MEMORY = Module["INITIAL_MEMORY"] || 33554432;
      wasmMemory = new WebAssembly.Memory({
        "initial": INITIAL_MEMORY / 65536,
        // In theory we should not need to emit the maximum if we want "unlimited"
        // or 4GB of memory, but VMs error on that atm, see
        // https://github.com/emscripten-core/emscripten/issues/14130
        // And in the pthreads case we definitely need to emit a maximum. So
        // always emit one.
        "maximum": 32768
      });
    }
    updateMemoryViews();
    var __RELOC_FUNCS__ = [];
    function preRun() {
      if (Module["preRun"]) {
        if (typeof Module["preRun"] == "function") Module["preRun"] = [Module["preRun"]];
        while (Module["preRun"].length) {
          addOnPreRun(Module["preRun"].shift());
        }
      }
      callRuntimeCallbacks(onPreRuns);
    }
    __name(preRun, "preRun");
    function initRuntime() {
      runtimeInitialized = true;
      callRuntimeCallbacks(__RELOC_FUNCS__);
      wasmExports["__wasm_call_ctors"]();
      callRuntimeCallbacks(onPostCtors);
    }
    __name(initRuntime, "initRuntime");
    function preMain() {
    }
    __name(preMain, "preMain");
    function postRun() {
      if (Module["postRun"]) {
        if (typeof Module["postRun"] == "function") Module["postRun"] = [Module["postRun"]];
        while (Module["postRun"].length) {
          addOnPostRun(Module["postRun"].shift());
        }
      }
      callRuntimeCallbacks(onPostRuns);
    }
    __name(postRun, "postRun");
    var runDependencies = 0;
    var dependenciesFulfilled = null;
    function getUniqueRunDependency(id) {
      return id;
    }
    __name(getUniqueRunDependency, "getUniqueRunDependency");
    function addRunDependency(id) {
      runDependencies++;
      Module["monitorRunDependencies"]?.(runDependencies);
    }
    __name(addRunDependency, "addRunDependency");
    function removeRunDependency(id) {
      runDependencies--;
      Module["monitorRunDependencies"]?.(runDependencies);
      if (runDependencies == 0) {
        if (dependenciesFulfilled) {
          var callback = dependenciesFulfilled;
          dependenciesFulfilled = null;
          callback();
        }
      }
    }
    __name(removeRunDependency, "removeRunDependency");
    function abort(what) {
      Module["onAbort"]?.(what);
      what = "Aborted(" + what + ")";
      err(what);
      ABORT = true;
      what += ". Build with -sASSERTIONS for more info.";
      var e = new WebAssembly.RuntimeError(what);
      readyPromiseReject(e);
      throw e;
    }
    __name(abort, "abort");
    var wasmBinaryFile;
    function findWasmBinary() {
      if (Module["locateFile"]) {
        return locateFile("tree-sitter.wasm");
      }
      return new URL("tree-sitter.wasm", import.meta.url).href;
    }
    __name(findWasmBinary, "findWasmBinary");
    function getBinarySync(file) {
      if (file == wasmBinaryFile && wasmBinary) {
        return new Uint8Array(wasmBinary);
      }
      if (readBinary) {
        return readBinary(file);
      }
      throw "both async and sync fetching of the wasm failed";
    }
    __name(getBinarySync, "getBinarySync");
    async function getWasmBinary(binaryFile) {
      if (!wasmBinary) {
        try {
          var response = await readAsync(binaryFile);
          return new Uint8Array(response);
        } catch {
        }
      }
      return getBinarySync(binaryFile);
    }
    __name(getWasmBinary, "getWasmBinary");
    async function instantiateArrayBuffer(binaryFile, imports) {
      try {
        var binary2 = await getWasmBinary(binaryFile);
        var instance2 = await WebAssembly.instantiate(binary2, imports);
        return instance2;
      } catch (reason) {
        err(`failed to asynchronously prepare wasm: ${reason}`);
        abort(reason);
      }
    }
    __name(instantiateArrayBuffer, "instantiateArrayBuffer");
    async function instantiateAsync(binary2, binaryFile, imports) {
      if (!binary2 && typeof WebAssembly.instantiateStreaming == "function" && !isFileURI(binaryFile) && !ENVIRONMENT_IS_NODE) {
        try {
          var response = fetch(binaryFile, {
            credentials: "same-origin"
          });
          var instantiationResult = await WebAssembly.instantiateStreaming(response, imports);
          return instantiationResult;
        } catch (reason) {
          err(`wasm streaming compile failed: ${reason}`);
          err("falling back to ArrayBuffer instantiation");
        }
      }
      return instantiateArrayBuffer(binaryFile, imports);
    }
    __name(instantiateAsync, "instantiateAsync");
    function getWasmImports() {
      return {
        "env": wasmImports,
        "wasi_snapshot_preview1": wasmImports,
        "GOT.mem": new Proxy(wasmImports, GOTHandler),
        "GOT.func": new Proxy(wasmImports, GOTHandler)
      };
    }
    __name(getWasmImports, "getWasmImports");
    async function createWasm() {
      function receiveInstance(instance2, module2) {
        wasmExports = instance2.exports;
        wasmExports = relocateExports(wasmExports, 1024);
        var metadata2 = getDylinkMetadata(module2);
        if (metadata2.neededDynlibs) {
          dynamicLibraries = metadata2.neededDynlibs.concat(dynamicLibraries);
        }
        mergeLibSymbols(wasmExports, "main");
        LDSO.init();
        loadDylibs();
        __RELOC_FUNCS__.push(wasmExports["__wasm_apply_data_relocs"]);
        removeRunDependency("wasm-instantiate");
        return wasmExports;
      }
      __name(receiveInstance, "receiveInstance");
      addRunDependency("wasm-instantiate");
      function receiveInstantiationResult(result2) {
        return receiveInstance(result2["instance"], result2["module"]);
      }
      __name(receiveInstantiationResult, "receiveInstantiationResult");
      var info2 = getWasmImports();
      if (Module["instantiateWasm"]) {
        return new Promise((resolve3, reject) => {
          Module["instantiateWasm"](info2, (mod, inst) => {
            receiveInstance(mod, inst);
            resolve3(mod.exports);
          });
        });
      }
      wasmBinaryFile ??= findWasmBinary();
      try {
        var result = await instantiateAsync(wasmBinary, wasmBinaryFile, info2);
        var exports = receiveInstantiationResult(result);
        return exports;
      } catch (e) {
        readyPromiseReject(e);
        return Promise.reject(e);
      }
    }
    __name(createWasm, "createWasm");
    var ASM_CONSTS = {};
    class ExitStatus {
      static {
        __name(this, "ExitStatus");
      }
      name = "ExitStatus";
      constructor(status) {
        this.message = `Program terminated with exit(${status})`;
        this.status = status;
      }
    }
    var GOT = {};
    var currentModuleWeakSymbols = /* @__PURE__ */ new Set([]);
    var GOTHandler = {
      get(obj, symName) {
        var rtn = GOT[symName];
        if (!rtn) {
          rtn = GOT[symName] = new WebAssembly.Global({
            "value": "i32",
            "mutable": true
          });
        }
        if (!currentModuleWeakSymbols.has(symName)) {
          rtn.required = true;
        }
        return rtn;
      }
    };
    var LE_HEAP_LOAD_F32 = /* @__PURE__ */ __name((byteOffset) => HEAP_DATA_VIEW.getFloat32(byteOffset, true), "LE_HEAP_LOAD_F32");
    var LE_HEAP_LOAD_F64 = /* @__PURE__ */ __name((byteOffset) => HEAP_DATA_VIEW.getFloat64(byteOffset, true), "LE_HEAP_LOAD_F64");
    var LE_HEAP_LOAD_I16 = /* @__PURE__ */ __name((byteOffset) => HEAP_DATA_VIEW.getInt16(byteOffset, true), "LE_HEAP_LOAD_I16");
    var LE_HEAP_LOAD_I32 = /* @__PURE__ */ __name((byteOffset) => HEAP_DATA_VIEW.getInt32(byteOffset, true), "LE_HEAP_LOAD_I32");
    var LE_HEAP_LOAD_U16 = /* @__PURE__ */ __name((byteOffset) => HEAP_DATA_VIEW.getUint16(byteOffset, true), "LE_HEAP_LOAD_U16");
    var LE_HEAP_LOAD_U32 = /* @__PURE__ */ __name((byteOffset) => HEAP_DATA_VIEW.getUint32(byteOffset, true), "LE_HEAP_LOAD_U32");
    var LE_HEAP_STORE_F32 = /* @__PURE__ */ __name((byteOffset, value) => HEAP_DATA_VIEW.setFloat32(byteOffset, value, true), "LE_HEAP_STORE_F32");
    var LE_HEAP_STORE_F64 = /* @__PURE__ */ __name((byteOffset, value) => HEAP_DATA_VIEW.setFloat64(byteOffset, value, true), "LE_HEAP_STORE_F64");
    var LE_HEAP_STORE_I16 = /* @__PURE__ */ __name((byteOffset, value) => HEAP_DATA_VIEW.setInt16(byteOffset, value, true), "LE_HEAP_STORE_I16");
    var LE_HEAP_STORE_I32 = /* @__PURE__ */ __name((byteOffset, value) => HEAP_DATA_VIEW.setInt32(byteOffset, value, true), "LE_HEAP_STORE_I32");
    var LE_HEAP_STORE_U16 = /* @__PURE__ */ __name((byteOffset, value) => HEAP_DATA_VIEW.setUint16(byteOffset, value, true), "LE_HEAP_STORE_U16");
    var LE_HEAP_STORE_U32 = /* @__PURE__ */ __name((byteOffset, value) => HEAP_DATA_VIEW.setUint32(byteOffset, value, true), "LE_HEAP_STORE_U32");
    var callRuntimeCallbacks = /* @__PURE__ */ __name((callbacks) => {
      while (callbacks.length > 0) {
        callbacks.shift()(Module);
      }
    }, "callRuntimeCallbacks");
    var onPostRuns = [];
    var addOnPostRun = /* @__PURE__ */ __name((cb) => onPostRuns.unshift(cb), "addOnPostRun");
    var onPreRuns = [];
    var addOnPreRun = /* @__PURE__ */ __name((cb) => onPreRuns.unshift(cb), "addOnPreRun");
    var UTF8Decoder = typeof TextDecoder != "undefined" ? new TextDecoder() : void 0;
    var UTF8ArrayToString = /* @__PURE__ */ __name((heapOrArray, idx = 0, maxBytesToRead = NaN) => {
      var endIdx = idx + maxBytesToRead;
      var endPtr = idx;
      while (heapOrArray[endPtr] && !(endPtr >= endIdx)) ++endPtr;
      if (endPtr - idx > 16 && heapOrArray.buffer && UTF8Decoder) {
        return UTF8Decoder.decode(heapOrArray.subarray(idx, endPtr));
      }
      var str = "";
      while (idx < endPtr) {
        var u0 = heapOrArray[idx++];
        if (!(u0 & 128)) {
          str += String.fromCharCode(u0);
          continue;
        }
        var u1 = heapOrArray[idx++] & 63;
        if ((u0 & 224) == 192) {
          str += String.fromCharCode((u0 & 31) << 6 | u1);
          continue;
        }
        var u2 = heapOrArray[idx++] & 63;
        if ((u0 & 240) == 224) {
          u0 = (u0 & 15) << 12 | u1 << 6 | u2;
        } else {
          u0 = (u0 & 7) << 18 | u1 << 12 | u2 << 6 | heapOrArray[idx++] & 63;
        }
        if (u0 < 65536) {
          str += String.fromCharCode(u0);
        } else {
          var ch = u0 - 65536;
          str += String.fromCharCode(55296 | ch >> 10, 56320 | ch & 1023);
        }
      }
      return str;
    }, "UTF8ArrayToString");
    var getDylinkMetadata = /* @__PURE__ */ __name((binary2) => {
      var offset = 0;
      var end = 0;
      function getU8() {
        return binary2[offset++];
      }
      __name(getU8, "getU8");
      function getLEB() {
        var ret = 0;
        var mul = 1;
        while (1) {
          var byte = binary2[offset++];
          ret += (byte & 127) * mul;
          mul *= 128;
          if (!(byte & 128)) break;
        }
        return ret;
      }
      __name(getLEB, "getLEB");
      function getString() {
        var len = getLEB();
        offset += len;
        return UTF8ArrayToString(binary2, offset - len, len);
      }
      __name(getString, "getString");
      function failIf(condition, message) {
        if (condition) throw new Error(message);
      }
      __name(failIf, "failIf");
      var name2 = "dylink.0";
      if (binary2 instanceof WebAssembly.Module) {
        var dylinkSection = WebAssembly.Module.customSections(binary2, name2);
        if (dylinkSection.length === 0) {
          name2 = "dylink";
          dylinkSection = WebAssembly.Module.customSections(binary2, name2);
        }
        failIf(dylinkSection.length === 0, "need dylink section");
        binary2 = new Uint8Array(dylinkSection[0]);
        end = binary2.length;
      } else {
        var int32View = new Uint32Array(new Uint8Array(binary2.subarray(0, 24)).buffer);
        var magicNumberFound = int32View[0] == 1836278016 || int32View[0] == 6386541;
        failIf(!magicNumberFound, "need to see wasm magic number");
        failIf(binary2[8] !== 0, "need the dylink section to be first");
        offset = 9;
        var section_size = getLEB();
        end = offset + section_size;
        name2 = getString();
      }
      var customSection = {
        neededDynlibs: [],
        tlsExports: /* @__PURE__ */ new Set(),
        weakImports: /* @__PURE__ */ new Set()
      };
      if (name2 == "dylink") {
        customSection.memorySize = getLEB();
        customSection.memoryAlign = getLEB();
        customSection.tableSize = getLEB();
        customSection.tableAlign = getLEB();
        var neededDynlibsCount = getLEB();
        for (var i2 = 0; i2 < neededDynlibsCount; ++i2) {
          var libname = getString();
          customSection.neededDynlibs.push(libname);
        }
      } else {
        failIf(name2 !== "dylink.0");
        var WASM_DYLINK_MEM_INFO = 1;
        var WASM_DYLINK_NEEDED = 2;
        var WASM_DYLINK_EXPORT_INFO = 3;
        var WASM_DYLINK_IMPORT_INFO = 4;
        var WASM_SYMBOL_TLS = 256;
        var WASM_SYMBOL_BINDING_MASK = 3;
        var WASM_SYMBOL_BINDING_WEAK = 1;
        while (offset < end) {
          var subsectionType = getU8();
          var subsectionSize = getLEB();
          if (subsectionType === WASM_DYLINK_MEM_INFO) {
            customSection.memorySize = getLEB();
            customSection.memoryAlign = getLEB();
            customSection.tableSize = getLEB();
            customSection.tableAlign = getLEB();
          } else if (subsectionType === WASM_DYLINK_NEEDED) {
            var neededDynlibsCount = getLEB();
            for (var i2 = 0; i2 < neededDynlibsCount; ++i2) {
              libname = getString();
              customSection.neededDynlibs.push(libname);
            }
          } else if (subsectionType === WASM_DYLINK_EXPORT_INFO) {
            var count = getLEB();
            while (count--) {
              var symname = getString();
              var flags2 = getLEB();
              if (flags2 & WASM_SYMBOL_TLS) {
                customSection.tlsExports.add(symname);
              }
            }
          } else if (subsectionType === WASM_DYLINK_IMPORT_INFO) {
            var count = getLEB();
            while (count--) {
              var modname = getString();
              var symname = getString();
              var flags2 = getLEB();
              if ((flags2 & WASM_SYMBOL_BINDING_MASK) == WASM_SYMBOL_BINDING_WEAK) {
                customSection.weakImports.add(symname);
              }
            }
          } else {
            offset += subsectionSize;
          }
        }
      }
      return customSection;
    }, "getDylinkMetadata");
    function getValue(ptr, type = "i8") {
      if (type.endsWith("*")) type = "*";
      switch (type) {
        case "i1":
          return HEAP8[ptr];
        case "i8":
          return HEAP8[ptr];
        case "i16":
          return LE_HEAP_LOAD_I16((ptr >> 1) * 2);
        case "i32":
          return LE_HEAP_LOAD_I32((ptr >> 2) * 4);
        case "i64":
          return HEAP64[ptr >> 3];
        case "float":
          return LE_HEAP_LOAD_F32((ptr >> 2) * 4);
        case "double":
          return LE_HEAP_LOAD_F64((ptr >> 3) * 8);
        case "*":
          return LE_HEAP_LOAD_U32((ptr >> 2) * 4);
        default:
          abort(`invalid type for getValue: ${type}`);
      }
    }
    __name(getValue, "getValue");
    var newDSO = /* @__PURE__ */ __name((name2, handle2, syms) => {
      var dso = {
        refcount: Infinity,
        name: name2,
        exports: syms,
        global: true
      };
      LDSO.loadedLibsByName[name2] = dso;
      if (handle2 != void 0) {
        LDSO.loadedLibsByHandle[handle2] = dso;
      }
      return dso;
    }, "newDSO");
    var LDSO = {
      loadedLibsByName: {},
      loadedLibsByHandle: {},
      init() {
        newDSO("__main__", 0, wasmImports);
      }
    };
    var ___heap_base = 78224;
    var alignMemory = /* @__PURE__ */ __name((size, alignment) => Math.ceil(size / alignment) * alignment, "alignMemory");
    var getMemory = /* @__PURE__ */ __name((size) => {
      if (runtimeInitialized) {
        return _calloc(size, 1);
      }
      var ret = ___heap_base;
      var end = ret + alignMemory(size, 16);
      ___heap_base = end;
      GOT["__heap_base"].value = end;
      return ret;
    }, "getMemory");
    var isInternalSym = /* @__PURE__ */ __name((symName) => ["__cpp_exception", "__c_longjmp", "__wasm_apply_data_relocs", "__dso_handle", "__tls_size", "__tls_align", "__set_stack_limits", "_emscripten_tls_init", "__wasm_init_tls", "__wasm_call_ctors", "__start_em_asm", "__stop_em_asm", "__start_em_js", "__stop_em_js"].includes(symName) || symName.startsWith("__em_js__"), "isInternalSym");
    var uleb128Encode = /* @__PURE__ */ __name((n, target) => {
      if (n < 128) {
        target.push(n);
      } else {
        target.push(n % 128 | 128, n >> 7);
      }
    }, "uleb128Encode");
    var sigToWasmTypes = /* @__PURE__ */ __name((sig) => {
      var typeNames = {
        "i": "i32",
        "j": "i64",
        "f": "f32",
        "d": "f64",
        "e": "externref",
        "p": "i32"
      };
      var type = {
        parameters: [],
        results: sig[0] == "v" ? [] : [typeNames[sig[0]]]
      };
      for (var i2 = 1; i2 < sig.length; ++i2) {
        type.parameters.push(typeNames[sig[i2]]);
      }
      return type;
    }, "sigToWasmTypes");
    var generateFuncType = /* @__PURE__ */ __name((sig, target) => {
      var sigRet = sig.slice(0, 1);
      var sigParam = sig.slice(1);
      var typeCodes = {
        "i": 127,
        // i32
        "p": 127,
        // i32
        "j": 126,
        // i64
        "f": 125,
        // f32
        "d": 124,
        // f64
        "e": 111
      };
      target.push(96);
      uleb128Encode(sigParam.length, target);
      for (var i2 = 0; i2 < sigParam.length; ++i2) {
        target.push(typeCodes[sigParam[i2]]);
      }
      if (sigRet == "v") {
        target.push(0);
      } else {
        target.push(1, typeCodes[sigRet]);
      }
    }, "generateFuncType");
    var convertJsFunctionToWasm = /* @__PURE__ */ __name((func2, sig) => {
      if (typeof WebAssembly.Function == "function") {
        return new WebAssembly.Function(sigToWasmTypes(sig), func2);
      }
      var typeSectionBody = [1];
      generateFuncType(sig, typeSectionBody);
      var bytes = [
        0,
        97,
        115,
        109,
        // magic ("\0asm")
        1,
        0,
        0,
        0,
        // version: 1
        1
      ];
      uleb128Encode(typeSectionBody.length, bytes);
      bytes.push(...typeSectionBody);
      bytes.push(
        2,
        7,
        // import section
        // (import "e" "f" (func 0 (type 0)))
        1,
        1,
        101,
        1,
        102,
        0,
        0,
        7,
        5,
        // export section
        // (export "f" (func 0 (type 0)))
        1,
        1,
        102,
        0,
        0
      );
      var module2 = new WebAssembly.Module(new Uint8Array(bytes));
      var instance2 = new WebAssembly.Instance(module2, {
        "e": {
          "f": func2
        }
      });
      var wrappedFunc = instance2.exports["f"];
      return wrappedFunc;
    }, "convertJsFunctionToWasm");
    var wasmTableMirror = [];
    var wasmTable = new WebAssembly.Table({
      "initial": 31,
      "element": "anyfunc"
    });
    var getWasmTableEntry = /* @__PURE__ */ __name((funcPtr) => {
      var func2 = wasmTableMirror[funcPtr];
      if (!func2) {
        if (funcPtr >= wasmTableMirror.length) wasmTableMirror.length = funcPtr + 1;
        wasmTableMirror[funcPtr] = func2 = wasmTable.get(funcPtr);
      }
      return func2;
    }, "getWasmTableEntry");
    var updateTableMap = /* @__PURE__ */ __name((offset, count) => {
      if (functionsInTableMap) {
        for (var i2 = offset; i2 < offset + count; i2++) {
          var item = getWasmTableEntry(i2);
          if (item) {
            functionsInTableMap.set(item, i2);
          }
        }
      }
    }, "updateTableMap");
    var functionsInTableMap;
    var getFunctionAddress = /* @__PURE__ */ __name((func2) => {
      if (!functionsInTableMap) {
        functionsInTableMap = /* @__PURE__ */ new WeakMap();
        updateTableMap(0, wasmTable.length);
      }
      return functionsInTableMap.get(func2) || 0;
    }, "getFunctionAddress");
    var freeTableIndexes = [];
    var getEmptyTableSlot = /* @__PURE__ */ __name(() => {
      if (freeTableIndexes.length) {
        return freeTableIndexes.pop();
      }
      try {
        wasmTable.grow(1);
      } catch (err2) {
        if (!(err2 instanceof RangeError)) {
          throw err2;
        }
        throw "Unable to grow wasm table. Set ALLOW_TABLE_GROWTH.";
      }
      return wasmTable.length - 1;
    }, "getEmptyTableSlot");
    var setWasmTableEntry = /* @__PURE__ */ __name((idx, func2) => {
      wasmTable.set(idx, func2);
      wasmTableMirror[idx] = wasmTable.get(idx);
    }, "setWasmTableEntry");
    var addFunction = /* @__PURE__ */ __name((func2, sig) => {
      var rtn = getFunctionAddress(func2);
      if (rtn) {
        return rtn;
      }
      var ret = getEmptyTableSlot();
      try {
        setWasmTableEntry(ret, func2);
      } catch (err2) {
        if (!(err2 instanceof TypeError)) {
          throw err2;
        }
        var wrapped = convertJsFunctionToWasm(func2, sig);
        setWasmTableEntry(ret, wrapped);
      }
      functionsInTableMap.set(func2, ret);
      return ret;
    }, "addFunction");
    var updateGOT = /* @__PURE__ */ __name((exports, replace) => {
      for (var symName in exports) {
        if (isInternalSym(symName)) {
          continue;
        }
        var value = exports[symName];
        GOT[symName] ||= new WebAssembly.Global({
          "value": "i32",
          "mutable": true
        });
        if (replace || GOT[symName].value == 0) {
          if (typeof value == "function") {
            GOT[symName].value = addFunction(value);
          } else if (typeof value == "number") {
            GOT[symName].value = value;
          } else {
            err(`unhandled export type for '${symName}': ${typeof value}`);
          }
        }
      }
    }, "updateGOT");
    var relocateExports = /* @__PURE__ */ __name((exports, memoryBase2, replace) => {
      var relocated = {};
      for (var e in exports) {
        var value = exports[e];
        if (typeof value == "object") {
          value = value.value;
        }
        if (typeof value == "number") {
          value += memoryBase2;
        }
        relocated[e] = value;
      }
      updateGOT(relocated, replace);
      return relocated;
    }, "relocateExports");
    var isSymbolDefined = /* @__PURE__ */ __name((symName) => {
      var existing = wasmImports[symName];
      if (!existing || existing.stub) {
        return false;
      }
      return true;
    }, "isSymbolDefined");
    var dynCall = /* @__PURE__ */ __name((sig, ptr, args2 = []) => {
      var rtn = getWasmTableEntry(ptr)(...args2);
      return rtn;
    }, "dynCall");
    var stackSave = /* @__PURE__ */ __name(() => _emscripten_stack_get_current(), "stackSave");
    var stackRestore = /* @__PURE__ */ __name((val) => __emscripten_stack_restore(val), "stackRestore");
    var createInvokeFunction = /* @__PURE__ */ __name((sig) => (ptr, ...args2) => {
      var sp = stackSave();
      try {
        return dynCall(sig, ptr, args2);
      } catch (e) {
        stackRestore(sp);
        if (e !== e + 0) throw e;
        _setThrew(1, 0);
        if (sig[0] == "j") return 0n;
      }
    }, "createInvokeFunction");
    var resolveGlobalSymbol = /* @__PURE__ */ __name((symName, direct = false) => {
      var sym;
      if (isSymbolDefined(symName)) {
        sym = wasmImports[symName];
      } else if (symName.startsWith("invoke_")) {
        sym = wasmImports[symName] = createInvokeFunction(symName.split("_")[1]);
      }
      return {
        sym,
        name: symName
      };
    }, "resolveGlobalSymbol");
    var onPostCtors = [];
    var addOnPostCtor = /* @__PURE__ */ __name((cb) => onPostCtors.unshift(cb), "addOnPostCtor");
    var UTF8ToString = /* @__PURE__ */ __name((ptr, maxBytesToRead) => ptr ? UTF8ArrayToString(HEAPU8, ptr, maxBytesToRead) : "", "UTF8ToString");
    var loadWebAssemblyModule = /* @__PURE__ */ __name((binary, flags, libName, localScope, handle) => {
      var metadata = getDylinkMetadata(binary);
      currentModuleWeakSymbols = metadata.weakImports;
      function loadModule() {
        var memAlign = Math.pow(2, metadata.memoryAlign);
        var memoryBase = metadata.memorySize ? alignMemory(getMemory(metadata.memorySize + memAlign), memAlign) : 0;
        var tableBase = metadata.tableSize ? wasmTable.length : 0;
        if (handle) {
          HEAP8[handle + 8] = 1;
          LE_HEAP_STORE_U32((handle + 12 >> 2) * 4, memoryBase);
          LE_HEAP_STORE_I32((handle + 16 >> 2) * 4, metadata.memorySize);
          LE_HEAP_STORE_U32((handle + 20 >> 2) * 4, tableBase);
          LE_HEAP_STORE_I32((handle + 24 >> 2) * 4, metadata.tableSize);
        }
        if (metadata.tableSize) {
          wasmTable.grow(metadata.tableSize);
        }
        var moduleExports;
        function resolveSymbol(sym) {
          var resolved = resolveGlobalSymbol(sym).sym;
          if (!resolved && localScope) {
            resolved = localScope[sym];
          }
          if (!resolved) {
            resolved = moduleExports[sym];
          }
          return resolved;
        }
        __name(resolveSymbol, "resolveSymbol");
        var proxyHandler = {
          get(stubs, prop) {
            switch (prop) {
              case "__memory_base":
                return memoryBase;
              case "__table_base":
                return tableBase;
            }
            if (prop in wasmImports && !wasmImports[prop].stub) {
              var res = wasmImports[prop];
              return res;
            }
            if (!(prop in stubs)) {
              var resolved;
              stubs[prop] = (...args2) => {
                resolved ||= resolveSymbol(prop);
                return resolved(...args2);
              };
            }
            return stubs[prop];
          }
        };
        var proxy = new Proxy({}, proxyHandler);
        var info = {
          "GOT.mem": new Proxy({}, GOTHandler),
          "GOT.func": new Proxy({}, GOTHandler),
          "env": proxy,
          "wasi_snapshot_preview1": proxy
        };
        function postInstantiation(module, instance) {
          updateTableMap(tableBase, metadata.tableSize);
          moduleExports = relocateExports(instance.exports, memoryBase);
          if (!flags.allowUndefined) {
            reportUndefinedSymbols();
          }
          function addEmAsm(addr, body) {
            var args = [];
            var arity = 0;
            for (; arity < 16; arity++) {
              if (body.indexOf("$" + arity) != -1) {
                args.push("$" + arity);
              } else {
                break;
              }
            }
            args = args.join(",");
            var func = `(${args}) => { ${body} };`;
            ASM_CONSTS[start] = eval(func);
          }
          __name(addEmAsm, "addEmAsm");
          if ("__start_em_asm" in moduleExports) {
            var start = moduleExports["__start_em_asm"];
            var stop = moduleExports["__stop_em_asm"];
            while (start < stop) {
              var jsString = UTF8ToString(start);
              addEmAsm(start, jsString);
              start = HEAPU8.indexOf(0, start) + 1;
            }
          }
          function addEmJs(name, cSig, body) {
            var jsArgs = [];
            cSig = cSig.slice(1, -1);
            if (cSig != "void") {
              cSig = cSig.split(",");
              for (var i in cSig) {
                var jsArg = cSig[i].split(" ").pop();
                jsArgs.push(jsArg.replace("*", ""));
              }
            }
            var func = `(${jsArgs}) => ${body};`;
            moduleExports[name] = eval(func);
          }
          __name(addEmJs, "addEmJs");
          for (var name in moduleExports) {
            if (name.startsWith("__em_js__")) {
              var start = moduleExports[name];
              var jsString = UTF8ToString(start);
              var parts = jsString.split("<::>");
              addEmJs(name.replace("__em_js__", ""), parts[0], parts[1]);
              delete moduleExports[name];
            }
          }
          var applyRelocs = moduleExports["__wasm_apply_data_relocs"];
          if (applyRelocs) {
            if (runtimeInitialized) {
              applyRelocs();
            } else {
              __RELOC_FUNCS__.push(applyRelocs);
            }
          }
          var init = moduleExports["__wasm_call_ctors"];
          if (init) {
            if (runtimeInitialized) {
              init();
            } else {
              addOnPostCtor(init);
            }
          }
          return moduleExports;
        }
        __name(postInstantiation, "postInstantiation");
        if (flags.loadAsync) {
          if (binary instanceof WebAssembly.Module) {
            var instance = new WebAssembly.Instance(binary, info);
            return Promise.resolve(postInstantiation(binary, instance));
          }
          return WebAssembly.instantiate(binary, info).then((result) => postInstantiation(result.module, result.instance));
        }
        var module = binary instanceof WebAssembly.Module ? binary : new WebAssembly.Module(binary);
        var instance = new WebAssembly.Instance(module, info);
        return postInstantiation(module, instance);
      }
      __name(loadModule, "loadModule");
      if (flags.loadAsync) {
        return metadata.neededDynlibs.reduce((chain, dynNeeded) => chain.then(() => loadDynamicLibrary(dynNeeded, flags, localScope)), Promise.resolve()).then(loadModule);
      }
      metadata.neededDynlibs.forEach((needed) => loadDynamicLibrary(needed, flags, localScope));
      return loadModule();
    }, "loadWebAssemblyModule");
    var mergeLibSymbols = /* @__PURE__ */ __name((exports, libName2) => {
      for (var [sym, exp] of Object.entries(exports)) {
        const setImport = /* @__PURE__ */ __name((target) => {
          if (!isSymbolDefined(target)) {
            wasmImports[target] = exp;
          }
        }, "setImport");
        setImport(sym);
        const main_alias = "__main_argc_argv";
        if (sym == "main") {
          setImport(main_alias);
        }
        if (sym == main_alias) {
          setImport("main");
        }
      }
    }, "mergeLibSymbols");
    var asyncLoad = /* @__PURE__ */ __name(async (url) => {
      var arrayBuffer = await readAsync(url);
      return new Uint8Array(arrayBuffer);
    }, "asyncLoad");
    function loadDynamicLibrary(libName2, flags2 = {
      global: true,
      nodelete: true
    }, localScope2, handle2) {
      var dso = LDSO.loadedLibsByName[libName2];
      if (dso) {
        if (!flags2.global) {
          if (localScope2) {
            Object.assign(localScope2, dso.exports);
          }
        } else if (!dso.global) {
          dso.global = true;
          mergeLibSymbols(dso.exports, libName2);
        }
        if (flags2.nodelete && dso.refcount !== Infinity) {
          dso.refcount = Infinity;
        }
        dso.refcount++;
        if (handle2) {
          LDSO.loadedLibsByHandle[handle2] = dso;
        }
        return flags2.loadAsync ? Promise.resolve(true) : true;
      }
      dso = newDSO(libName2, handle2, "loading");
      dso.refcount = flags2.nodelete ? Infinity : 1;
      dso.global = flags2.global;
      function loadLibData() {
        if (handle2) {
          var data = LE_HEAP_LOAD_U32((handle2 + 28 >> 2) * 4);
          var dataSize = LE_HEAP_LOAD_U32((handle2 + 32 >> 2) * 4);
          if (data && dataSize) {
            var libData = HEAP8.slice(data, data + dataSize);
            return flags2.loadAsync ? Promise.resolve(libData) : libData;
          }
        }
        var libFile = locateFile(libName2);
        if (flags2.loadAsync) {
          return asyncLoad(libFile);
        }
        if (!readBinary) {
          throw new Error(`${libFile}: file not found, and synchronous loading of external files is not available`);
        }
        return readBinary(libFile);
      }
      __name(loadLibData, "loadLibData");
      function getExports() {
        if (flags2.loadAsync) {
          return loadLibData().then((libData) => loadWebAssemblyModule(libData, flags2, libName2, localScope2, handle2));
        }
        return loadWebAssemblyModule(loadLibData(), flags2, libName2, localScope2, handle2);
      }
      __name(getExports, "getExports");
      function moduleLoaded(exports) {
        if (dso.global) {
          mergeLibSymbols(exports, libName2);
        } else if (localScope2) {
          Object.assign(localScope2, exports);
        }
        dso.exports = exports;
      }
      __name(moduleLoaded, "moduleLoaded");
      if (flags2.loadAsync) {
        return getExports().then((exports) => {
          moduleLoaded(exports);
          return true;
        });
      }
      moduleLoaded(getExports());
      return true;
    }
    __name(loadDynamicLibrary, "loadDynamicLibrary");
    var reportUndefinedSymbols = /* @__PURE__ */ __name(() => {
      for (var [symName, entry] of Object.entries(GOT)) {
        if (entry.value == 0) {
          var value = resolveGlobalSymbol(symName, true).sym;
          if (!value && !entry.required) {
            continue;
          }
          if (typeof value == "function") {
            entry.value = addFunction(value, value.sig);
          } else if (typeof value == "number") {
            entry.value = value;
          } else {
            throw new Error(`bad export type for '${symName}': ${typeof value}`);
          }
        }
      }
    }, "reportUndefinedSymbols");
    var loadDylibs = /* @__PURE__ */ __name(() => {
      if (!dynamicLibraries.length) {
        reportUndefinedSymbols();
        return;
      }
      addRunDependency("loadDylibs");
      dynamicLibraries.reduce((chain, lib) => chain.then(() => loadDynamicLibrary(lib, {
        loadAsync: true,
        global: true,
        nodelete: true,
        allowUndefined: true
      })), Promise.resolve()).then(() => {
        reportUndefinedSymbols();
        removeRunDependency("loadDylibs");
      });
    }, "loadDylibs");
    var noExitRuntime = Module["noExitRuntime"] || true;
    function setValue(ptr, value, type = "i8") {
      if (type.endsWith("*")) type = "*";
      switch (type) {
        case "i1":
          HEAP8[ptr] = value;
          break;
        case "i8":
          HEAP8[ptr] = value;
          break;
        case "i16":
          LE_HEAP_STORE_I16((ptr >> 1) * 2, value);
          break;
        case "i32":
          LE_HEAP_STORE_I32((ptr >> 2) * 4, value);
          break;
        case "i64":
          HEAP64[ptr >> 3] = BigInt(value);
          break;
        case "float":
          LE_HEAP_STORE_F32((ptr >> 2) * 4, value);
          break;
        case "double":
          LE_HEAP_STORE_F64((ptr >> 3) * 8, value);
          break;
        case "*":
          LE_HEAP_STORE_U32((ptr >> 2) * 4, value);
          break;
        default:
          abort(`invalid type for setValue: ${type}`);
      }
    }
    __name(setValue, "setValue");
    var ___memory_base = new WebAssembly.Global({
      "value": "i32",
      "mutable": false
    }, 1024);
    var ___stack_pointer = new WebAssembly.Global({
      "value": "i32",
      "mutable": true
    }, 78224);
    var ___table_base = new WebAssembly.Global({
      "value": "i32",
      "mutable": false
    }, 1);
    var __abort_js = /* @__PURE__ */ __name(() => abort(""), "__abort_js");
    __abort_js.sig = "v";
    var _emscripten_get_now = /* @__PURE__ */ __name(() => performance.now(), "_emscripten_get_now");
    _emscripten_get_now.sig = "d";
    var _emscripten_date_now = /* @__PURE__ */ __name(() => Date.now(), "_emscripten_date_now");
    _emscripten_date_now.sig = "d";
    var nowIsMonotonic = 1;
    var checkWasiClock = /* @__PURE__ */ __name((clock_id) => clock_id >= 0 && clock_id <= 3, "checkWasiClock");
    var INT53_MAX = 9007199254740992;
    var INT53_MIN = -9007199254740992;
    var bigintToI53Checked = /* @__PURE__ */ __name((num) => num < INT53_MIN || num > INT53_MAX ? NaN : Number(num), "bigintToI53Checked");
    function _clock_time_get(clk_id, ignored_precision, ptime) {
      ignored_precision = bigintToI53Checked(ignored_precision);
      if (!checkWasiClock(clk_id)) {
        return 28;
      }
      var now;
      if (clk_id === 0) {
        now = _emscripten_date_now();
      } else if (nowIsMonotonic) {
        now = _emscripten_get_now();
      } else {
        return 52;
      }
      var nsec = Math.round(now * 1e3 * 1e3);
      HEAP64[ptime >> 3] = BigInt(nsec);
      return 0;
    }
    __name(_clock_time_get, "_clock_time_get");
    _clock_time_get.sig = "iijp";
    var getHeapMax = /* @__PURE__ */ __name(() => (
      // Stay one Wasm page short of 4GB: while e.g. Chrome is able to allocate
      // full 4GB Wasm memories, the size will wrap back to 0 bytes in Wasm side
      // for any code that deals with heap sizes, which would require special
      // casing all heap size related code to treat 0 specially.
      2147483648
    ), "getHeapMax");
    var growMemory = /* @__PURE__ */ __name((size) => {
      var b = wasmMemory.buffer;
      var pages = (size - b.byteLength + 65535) / 65536 | 0;
      try {
        wasmMemory.grow(pages);
        updateMemoryViews();
        return 1;
      } catch (e) {
      }
    }, "growMemory");
    var _emscripten_resize_heap = /* @__PURE__ */ __name((requestedSize) => {
      var oldSize = HEAPU8.length;
      requestedSize >>>= 0;
      var maxHeapSize = getHeapMax();
      if (requestedSize > maxHeapSize) {
        return false;
      }
      for (var cutDown = 1; cutDown <= 4; cutDown *= 2) {
        var overGrownHeapSize = oldSize * (1 + 0.2 / cutDown);
        overGrownHeapSize = Math.min(overGrownHeapSize, requestedSize + 100663296);
        var newSize = Math.min(maxHeapSize, alignMemory(Math.max(requestedSize, overGrownHeapSize), 65536));
        var replacement = growMemory(newSize);
        if (replacement) {
          return true;
        }
      }
      return false;
    }, "_emscripten_resize_heap");
    _emscripten_resize_heap.sig = "ip";
    var _fd_close = /* @__PURE__ */ __name((fd) => 52, "_fd_close");
    _fd_close.sig = "ii";
    function _fd_seek(fd, offset, whence, newOffset) {
      offset = bigintToI53Checked(offset);
      return 70;
    }
    __name(_fd_seek, "_fd_seek");
    _fd_seek.sig = "iijip";
    var printCharBuffers = [null, [], []];
    var printChar = /* @__PURE__ */ __name((stream, curr) => {
      var buffer = printCharBuffers[stream];
      if (curr === 0 || curr === 10) {
        (stream === 1 ? out : err)(UTF8ArrayToString(buffer));
        buffer.length = 0;
      } else {
        buffer.push(curr);
      }
    }, "printChar");
    var flush_NO_FILESYSTEM = /* @__PURE__ */ __name(() => {
      if (printCharBuffers[1].length) printChar(1, 10);
      if (printCharBuffers[2].length) printChar(2, 10);
    }, "flush_NO_FILESYSTEM");
    var SYSCALLS = {
      varargs: void 0,
      getStr(ptr) {
        var ret = UTF8ToString(ptr);
        return ret;
      }
    };
    var _fd_write = /* @__PURE__ */ __name((fd, iov, iovcnt, pnum) => {
      var num = 0;
      for (var i2 = 0; i2 < iovcnt; i2++) {
        var ptr = LE_HEAP_LOAD_U32((iov >> 2) * 4);
        var len = LE_HEAP_LOAD_U32((iov + 4 >> 2) * 4);
        iov += 8;
        for (var j = 0; j < len; j++) {
          printChar(fd, HEAPU8[ptr + j]);
        }
        num += len;
      }
      LE_HEAP_STORE_U32((pnum >> 2) * 4, num);
      return 0;
    }, "_fd_write");
    _fd_write.sig = "iippp";
    function _tree_sitter_log_callback(isLexMessage, messageAddress) {
      if (Module.currentLogCallback) {
        const message = UTF8ToString(messageAddress);
        Module.currentLogCallback(message, isLexMessage !== 0);
      }
    }
    __name(_tree_sitter_log_callback, "_tree_sitter_log_callback");
    function _tree_sitter_parse_callback(inputBufferAddress, index, row, column, lengthAddress) {
      const INPUT_BUFFER_SIZE = 10 * 1024;
      const string = Module.currentParseCallback(index, {
        row,
        column
      });
      if (typeof string === "string") {
        setValue(lengthAddress, string.length, "i32");
        stringToUTF16(string, inputBufferAddress, INPUT_BUFFER_SIZE);
      } else {
        setValue(lengthAddress, 0, "i32");
      }
    }
    __name(_tree_sitter_parse_callback, "_tree_sitter_parse_callback");
    function _tree_sitter_progress_callback(currentOffset, hasError) {
      if (Module.currentProgressCallback) {
        return Module.currentProgressCallback({
          currentOffset,
          hasError
        });
      }
      return false;
    }
    __name(_tree_sitter_progress_callback, "_tree_sitter_progress_callback");
    function _tree_sitter_query_progress_callback(currentOffset) {
      if (Module.currentQueryProgressCallback) {
        return Module.currentQueryProgressCallback({
          currentOffset
        });
      }
      return false;
    }
    __name(_tree_sitter_query_progress_callback, "_tree_sitter_query_progress_callback");
    var runtimeKeepaliveCounter = 0;
    var keepRuntimeAlive = /* @__PURE__ */ __name(() => noExitRuntime || runtimeKeepaliveCounter > 0, "keepRuntimeAlive");
    var _proc_exit = /* @__PURE__ */ __name((code) => {
      EXITSTATUS = code;
      if (!keepRuntimeAlive()) {
        Module["onExit"]?.(code);
        ABORT = true;
      }
      quit_(code, new ExitStatus(code));
    }, "_proc_exit");
    _proc_exit.sig = "vi";
    var exitJS = /* @__PURE__ */ __name((status, implicit) => {
      EXITSTATUS = status;
      _proc_exit(status);
    }, "exitJS");
    var handleException = /* @__PURE__ */ __name((e) => {
      if (e instanceof ExitStatus || e == "unwind") {
        return EXITSTATUS;
      }
      quit_(1, e);
    }, "handleException");
    var lengthBytesUTF8 = /* @__PURE__ */ __name((str) => {
      var len = 0;
      for (var i2 = 0; i2 < str.length; ++i2) {
        var c = str.charCodeAt(i2);
        if (c <= 127) {
          len++;
        } else if (c <= 2047) {
          len += 2;
        } else if (c >= 55296 && c <= 57343) {
          len += 4;
          ++i2;
        } else {
          len += 3;
        }
      }
      return len;
    }, "lengthBytesUTF8");
    var stringToUTF8Array = /* @__PURE__ */ __name((str, heap, outIdx, maxBytesToWrite) => {
      if (!(maxBytesToWrite > 0)) return 0;
      var startIdx = outIdx;
      var endIdx = outIdx + maxBytesToWrite - 1;
      for (var i2 = 0; i2 < str.length; ++i2) {
        var u = str.charCodeAt(i2);
        if (u >= 55296 && u <= 57343) {
          var u1 = str.charCodeAt(++i2);
          u = 65536 + ((u & 1023) << 10) | u1 & 1023;
        }
        if (u <= 127) {
          if (outIdx >= endIdx) break;
          heap[outIdx++] = u;
        } else if (u <= 2047) {
          if (outIdx + 1 >= endIdx) break;
          heap[outIdx++] = 192 | u >> 6;
          heap[outIdx++] = 128 | u & 63;
        } else if (u <= 65535) {
          if (outIdx + 2 >= endIdx) break;
          heap[outIdx++] = 224 | u >> 12;
          heap[outIdx++] = 128 | u >> 6 & 63;
          heap[outIdx++] = 128 | u & 63;
        } else {
          if (outIdx + 3 >= endIdx) break;
          heap[outIdx++] = 240 | u >> 18;
          heap[outIdx++] = 128 | u >> 12 & 63;
          heap[outIdx++] = 128 | u >> 6 & 63;
          heap[outIdx++] = 128 | u & 63;
        }
      }
      heap[outIdx] = 0;
      return outIdx - startIdx;
    }, "stringToUTF8Array");
    var stringToUTF8 = /* @__PURE__ */ __name((str, outPtr, maxBytesToWrite) => stringToUTF8Array(str, HEAPU8, outPtr, maxBytesToWrite), "stringToUTF8");
    var stackAlloc = /* @__PURE__ */ __name((sz) => __emscripten_stack_alloc(sz), "stackAlloc");
    var stringToUTF8OnStack = /* @__PURE__ */ __name((str) => {
      var size = lengthBytesUTF8(str) + 1;
      var ret = stackAlloc(size);
      stringToUTF8(str, ret, size);
      return ret;
    }, "stringToUTF8OnStack");
    var AsciiToString = /* @__PURE__ */ __name((ptr) => {
      var str = "";
      while (1) {
        var ch = HEAPU8[ptr++];
        if (!ch) return str;
        str += String.fromCharCode(ch);
      }
    }, "AsciiToString");
    var stringToUTF16 = /* @__PURE__ */ __name((str, outPtr, maxBytesToWrite) => {
      maxBytesToWrite ??= 2147483647;
      if (maxBytesToWrite < 2) return 0;
      maxBytesToWrite -= 2;
      var startPtr = outPtr;
      var numCharsToWrite = maxBytesToWrite < str.length * 2 ? maxBytesToWrite / 2 : str.length;
      for (var i2 = 0; i2 < numCharsToWrite; ++i2) {
        var codeUnit = str.charCodeAt(i2);
        LE_HEAP_STORE_I16((outPtr >> 1) * 2, codeUnit);
        outPtr += 2;
      }
      LE_HEAP_STORE_I16((outPtr >> 1) * 2, 0);
      return outPtr - startPtr;
    }, "stringToUTF16");
    var wasmImports = {
      /** @export */
      __heap_base: ___heap_base,
      /** @export */
      __indirect_function_table: wasmTable,
      /** @export */
      __memory_base: ___memory_base,
      /** @export */
      __stack_pointer: ___stack_pointer,
      /** @export */
      __table_base: ___table_base,
      /** @export */
      _abort_js: __abort_js,
      /** @export */
      clock_time_get: _clock_time_get,
      /** @export */
      emscripten_resize_heap: _emscripten_resize_heap,
      /** @export */
      fd_close: _fd_close,
      /** @export */
      fd_seek: _fd_seek,
      /** @export */
      fd_write: _fd_write,
      /** @export */
      memory: wasmMemory,
      /** @export */
      tree_sitter_log_callback: _tree_sitter_log_callback,
      /** @export */
      tree_sitter_parse_callback: _tree_sitter_parse_callback,
      /** @export */
      tree_sitter_progress_callback: _tree_sitter_progress_callback,
      /** @export */
      tree_sitter_query_progress_callback: _tree_sitter_query_progress_callback
    };
    var wasmExports = await createWasm();
    var ___wasm_call_ctors = wasmExports["__wasm_call_ctors"];
    var _malloc = Module["_malloc"] = wasmExports["malloc"];
    var _calloc = Module["_calloc"] = wasmExports["calloc"];
    var _realloc = Module["_realloc"] = wasmExports["realloc"];
    var _free = Module["_free"] = wasmExports["free"];
    var _memcmp = Module["_memcmp"] = wasmExports["memcmp"];
    var _ts_language_symbol_count = Module["_ts_language_symbol_count"] = wasmExports["ts_language_symbol_count"];
    var _ts_language_state_count = Module["_ts_language_state_count"] = wasmExports["ts_language_state_count"];
    var _ts_language_version = Module["_ts_language_version"] = wasmExports["ts_language_version"];
    var _ts_language_abi_version = Module["_ts_language_abi_version"] = wasmExports["ts_language_abi_version"];
    var _ts_language_metadata = Module["_ts_language_metadata"] = wasmExports["ts_language_metadata"];
    var _ts_language_name = Module["_ts_language_name"] = wasmExports["ts_language_name"];
    var _ts_language_field_count = Module["_ts_language_field_count"] = wasmExports["ts_language_field_count"];
    var _ts_language_next_state = Module["_ts_language_next_state"] = wasmExports["ts_language_next_state"];
    var _ts_language_symbol_name = Module["_ts_language_symbol_name"] = wasmExports["ts_language_symbol_name"];
    var _ts_language_symbol_for_name = Module["_ts_language_symbol_for_name"] = wasmExports["ts_language_symbol_for_name"];
    var _strncmp = Module["_strncmp"] = wasmExports["strncmp"];
    var _ts_language_symbol_type = Module["_ts_language_symbol_type"] = wasmExports["ts_language_symbol_type"];
    var _ts_language_field_name_for_id = Module["_ts_language_field_name_for_id"] = wasmExports["ts_language_field_name_for_id"];
    var _ts_lookahead_iterator_new = Module["_ts_lookahead_iterator_new"] = wasmExports["ts_lookahead_iterator_new"];
    var _ts_lookahead_iterator_delete = Module["_ts_lookahead_iterator_delete"] = wasmExports["ts_lookahead_iterator_delete"];
    var _ts_lookahead_iterator_reset_state = Module["_ts_lookahead_iterator_reset_state"] = wasmExports["ts_lookahead_iterator_reset_state"];
    var _ts_lookahead_iterator_reset = Module["_ts_lookahead_iterator_reset"] = wasmExports["ts_lookahead_iterator_reset"];
    var _ts_lookahead_iterator_next = Module["_ts_lookahead_iterator_next"] = wasmExports["ts_lookahead_iterator_next"];
    var _ts_lookahead_iterator_current_symbol = Module["_ts_lookahead_iterator_current_symbol"] = wasmExports["ts_lookahead_iterator_current_symbol"];
    var _ts_parser_delete = Module["_ts_parser_delete"] = wasmExports["ts_parser_delete"];
    var _ts_parser_reset = Module["_ts_parser_reset"] = wasmExports["ts_parser_reset"];
    var _ts_parser_set_language = Module["_ts_parser_set_language"] = wasmExports["ts_parser_set_language"];
    var _ts_parser_timeout_micros = Module["_ts_parser_timeout_micros"] = wasmExports["ts_parser_timeout_micros"];
    var _ts_parser_set_timeout_micros = Module["_ts_parser_set_timeout_micros"] = wasmExports["ts_parser_set_timeout_micros"];
    var _ts_parser_set_included_ranges = Module["_ts_parser_set_included_ranges"] = wasmExports["ts_parser_set_included_ranges"];
    var _ts_query_new = Module["_ts_query_new"] = wasmExports["ts_query_new"];
    var _ts_query_delete = Module["_ts_query_delete"] = wasmExports["ts_query_delete"];
    var _iswspace = Module["_iswspace"] = wasmExports["iswspace"];
    var _iswalnum = Module["_iswalnum"] = wasmExports["iswalnum"];
    var _ts_query_pattern_count = Module["_ts_query_pattern_count"] = wasmExports["ts_query_pattern_count"];
    var _ts_query_capture_count = Module["_ts_query_capture_count"] = wasmExports["ts_query_capture_count"];
    var _ts_query_string_count = Module["_ts_query_string_count"] = wasmExports["ts_query_string_count"];
    var _ts_query_capture_name_for_id = Module["_ts_query_capture_name_for_id"] = wasmExports["ts_query_capture_name_for_id"];
    var _ts_query_capture_quantifier_for_id = Module["_ts_query_capture_quantifier_for_id"] = wasmExports["ts_query_capture_quantifier_for_id"];
    var _ts_query_string_value_for_id = Module["_ts_query_string_value_for_id"] = wasmExports["ts_query_string_value_for_id"];
    var _ts_query_predicates_for_pattern = Module["_ts_query_predicates_for_pattern"] = wasmExports["ts_query_predicates_for_pattern"];
    var _ts_query_start_byte_for_pattern = Module["_ts_query_start_byte_for_pattern"] = wasmExports["ts_query_start_byte_for_pattern"];
    var _ts_query_end_byte_for_pattern = Module["_ts_query_end_byte_for_pattern"] = wasmExports["ts_query_end_byte_for_pattern"];
    var _ts_query_is_pattern_rooted = Module["_ts_query_is_pattern_rooted"] = wasmExports["ts_query_is_pattern_rooted"];
    var _ts_query_is_pattern_non_local = Module["_ts_query_is_pattern_non_local"] = wasmExports["ts_query_is_pattern_non_local"];
    var _ts_query_is_pattern_guaranteed_at_step = Module["_ts_query_is_pattern_guaranteed_at_step"] = wasmExports["ts_query_is_pattern_guaranteed_at_step"];
    var _ts_query_disable_capture = Module["_ts_query_disable_capture"] = wasmExports["ts_query_disable_capture"];
    var _ts_query_disable_pattern = Module["_ts_query_disable_pattern"] = wasmExports["ts_query_disable_pattern"];
    var _ts_tree_copy = Module["_ts_tree_copy"] = wasmExports["ts_tree_copy"];
    var _ts_tree_delete = Module["_ts_tree_delete"] = wasmExports["ts_tree_delete"];
    var _ts_init = Module["_ts_init"] = wasmExports["ts_init"];
    var _ts_parser_new_wasm = Module["_ts_parser_new_wasm"] = wasmExports["ts_parser_new_wasm"];
    var _ts_parser_enable_logger_wasm = Module["_ts_parser_enable_logger_wasm"] = wasmExports["ts_parser_enable_logger_wasm"];
    var _ts_parser_parse_wasm = Module["_ts_parser_parse_wasm"] = wasmExports["ts_parser_parse_wasm"];
    var _ts_parser_included_ranges_wasm = Module["_ts_parser_included_ranges_wasm"] = wasmExports["ts_parser_included_ranges_wasm"];
    var _ts_language_type_is_named_wasm = Module["_ts_language_type_is_named_wasm"] = wasmExports["ts_language_type_is_named_wasm"];
    var _ts_language_type_is_visible_wasm = Module["_ts_language_type_is_visible_wasm"] = wasmExports["ts_language_type_is_visible_wasm"];
    var _ts_language_supertypes_wasm = Module["_ts_language_supertypes_wasm"] = wasmExports["ts_language_supertypes_wasm"];
    var _ts_language_subtypes_wasm = Module["_ts_language_subtypes_wasm"] = wasmExports["ts_language_subtypes_wasm"];
    var _ts_tree_root_node_wasm = Module["_ts_tree_root_node_wasm"] = wasmExports["ts_tree_root_node_wasm"];
    var _ts_tree_root_node_with_offset_wasm = Module["_ts_tree_root_node_with_offset_wasm"] = wasmExports["ts_tree_root_node_with_offset_wasm"];
    var _ts_tree_edit_wasm = Module["_ts_tree_edit_wasm"] = wasmExports["ts_tree_edit_wasm"];
    var _ts_tree_included_ranges_wasm = Module["_ts_tree_included_ranges_wasm"] = wasmExports["ts_tree_included_ranges_wasm"];
    var _ts_tree_get_changed_ranges_wasm = Module["_ts_tree_get_changed_ranges_wasm"] = wasmExports["ts_tree_get_changed_ranges_wasm"];
    var _ts_tree_cursor_new_wasm = Module["_ts_tree_cursor_new_wasm"] = wasmExports["ts_tree_cursor_new_wasm"];
    var _ts_tree_cursor_copy_wasm = Module["_ts_tree_cursor_copy_wasm"] = wasmExports["ts_tree_cursor_copy_wasm"];
    var _ts_tree_cursor_delete_wasm = Module["_ts_tree_cursor_delete_wasm"] = wasmExports["ts_tree_cursor_delete_wasm"];
    var _ts_tree_cursor_reset_wasm = Module["_ts_tree_cursor_reset_wasm"] = wasmExports["ts_tree_cursor_reset_wasm"];
    var _ts_tree_cursor_reset_to_wasm = Module["_ts_tree_cursor_reset_to_wasm"] = wasmExports["ts_tree_cursor_reset_to_wasm"];
    var _ts_tree_cursor_goto_first_child_wasm = Module["_ts_tree_cursor_goto_first_child_wasm"] = wasmExports["ts_tree_cursor_goto_first_child_wasm"];
    var _ts_tree_cursor_goto_last_child_wasm = Module["_ts_tree_cursor_goto_last_child_wasm"] = wasmExports["ts_tree_cursor_goto_last_child_wasm"];
    var _ts_tree_cursor_goto_first_child_for_index_wasm = Module["_ts_tree_cursor_goto_first_child_for_index_wasm"] = wasmExports["ts_tree_cursor_goto_first_child_for_index_wasm"];
    var _ts_tree_cursor_goto_first_child_for_position_wasm = Module["_ts_tree_cursor_goto_first_child_for_position_wasm"] = wasmExports["ts_tree_cursor_goto_first_child_for_position_wasm"];
    var _ts_tree_cursor_goto_next_sibling_wasm = Module["_ts_tree_cursor_goto_next_sibling_wasm"] = wasmExports["ts_tree_cursor_goto_next_sibling_wasm"];
    var _ts_tree_cursor_goto_previous_sibling_wasm = Module["_ts_tree_cursor_goto_previous_sibling_wasm"] = wasmExports["ts_tree_cursor_goto_previous_sibling_wasm"];
    var _ts_tree_cursor_goto_descendant_wasm = Module["_ts_tree_cursor_goto_descendant_wasm"] = wasmExports["ts_tree_cursor_goto_descendant_wasm"];
    var _ts_tree_cursor_goto_parent_wasm = Module["_ts_tree_cursor_goto_parent_wasm"] = wasmExports["ts_tree_cursor_goto_parent_wasm"];
    var _ts_tree_cursor_current_node_type_id_wasm = Module["_ts_tree_cursor_current_node_type_id_wasm"] = wasmExports["ts_tree_cursor_current_node_type_id_wasm"];
    var _ts_tree_cursor_current_node_state_id_wasm = Module["_ts_tree_cursor_current_node_state_id_wasm"] = wasmExports["ts_tree_cursor_current_node_state_id_wasm"];
    var _ts_tree_cursor_current_node_is_named_wasm = Module["_ts_tree_cursor_current_node_is_named_wasm"] = wasmExports["ts_tree_cursor_current_node_is_named_wasm"];
    var _ts_tree_cursor_current_node_is_missing_wasm = Module["_ts_tree_cursor_current_node_is_missing_wasm"] = wasmExports["ts_tree_cursor_current_node_is_missing_wasm"];
    var _ts_tree_cursor_current_node_id_wasm = Module["_ts_tree_cursor_current_node_id_wasm"] = wasmExports["ts_tree_cursor_current_node_id_wasm"];
    var _ts_tree_cursor_start_position_wasm = Module["_ts_tree_cursor_start_position_wasm"] = wasmExports["ts_tree_cursor_start_position_wasm"];
    var _ts_tree_cursor_end_position_wasm = Module["_ts_tree_cursor_end_position_wasm"] = wasmExports["ts_tree_cursor_end_position_wasm"];
    var _ts_tree_cursor_start_index_wasm = Module["_ts_tree_cursor_start_index_wasm"] = wasmExports["ts_tree_cursor_start_index_wasm"];
    var _ts_tree_cursor_end_index_wasm = Module["_ts_tree_cursor_end_index_wasm"] = wasmExports["ts_tree_cursor_end_index_wasm"];
    var _ts_tree_cursor_current_field_id_wasm = Module["_ts_tree_cursor_current_field_id_wasm"] = wasmExports["ts_tree_cursor_current_field_id_wasm"];
    var _ts_tree_cursor_current_depth_wasm = Module["_ts_tree_cursor_current_depth_wasm"] = wasmExports["ts_tree_cursor_current_depth_wasm"];
    var _ts_tree_cursor_current_descendant_index_wasm = Module["_ts_tree_cursor_current_descendant_index_wasm"] = wasmExports["ts_tree_cursor_current_descendant_index_wasm"];
    var _ts_tree_cursor_current_node_wasm = Module["_ts_tree_cursor_current_node_wasm"] = wasmExports["ts_tree_cursor_current_node_wasm"];
    var _ts_node_symbol_wasm = Module["_ts_node_symbol_wasm"] = wasmExports["ts_node_symbol_wasm"];
    var _ts_node_field_name_for_child_wasm = Module["_ts_node_field_name_for_child_wasm"] = wasmExports["ts_node_field_name_for_child_wasm"];
    var _ts_node_field_name_for_named_child_wasm = Module["_ts_node_field_name_for_named_child_wasm"] = wasmExports["ts_node_field_name_for_named_child_wasm"];
    var _ts_node_children_by_field_id_wasm = Module["_ts_node_children_by_field_id_wasm"] = wasmExports["ts_node_children_by_field_id_wasm"];
    var _ts_node_first_child_for_byte_wasm = Module["_ts_node_first_child_for_byte_wasm"] = wasmExports["ts_node_first_child_for_byte_wasm"];
    var _ts_node_first_named_child_for_byte_wasm = Module["_ts_node_first_named_child_for_byte_wasm"] = wasmExports["ts_node_first_named_child_for_byte_wasm"];
    var _ts_node_grammar_symbol_wasm = Module["_ts_node_grammar_symbol_wasm"] = wasmExports["ts_node_grammar_symbol_wasm"];
    var _ts_node_child_count_wasm = Module["_ts_node_child_count_wasm"] = wasmExports["ts_node_child_count_wasm"];
    var _ts_node_named_child_count_wasm = Module["_ts_node_named_child_count_wasm"] = wasmExports["ts_node_named_child_count_wasm"];
    var _ts_node_child_wasm = Module["_ts_node_child_wasm"] = wasmExports["ts_node_child_wasm"];
    var _ts_node_named_child_wasm = Module["_ts_node_named_child_wasm"] = wasmExports["ts_node_named_child_wasm"];
    var _ts_node_child_by_field_id_wasm = Module["_ts_node_child_by_field_id_wasm"] = wasmExports["ts_node_child_by_field_id_wasm"];
    var _ts_node_next_sibling_wasm = Module["_ts_node_next_sibling_wasm"] = wasmExports["ts_node_next_sibling_wasm"];
    var _ts_node_prev_sibling_wasm = Module["_ts_node_prev_sibling_wasm"] = wasmExports["ts_node_prev_sibling_wasm"];
    var _ts_node_next_named_sibling_wasm = Module["_ts_node_next_named_sibling_wasm"] = wasmExports["ts_node_next_named_sibling_wasm"];
    var _ts_node_prev_named_sibling_wasm = Module["_ts_node_prev_named_sibling_wasm"] = wasmExports["ts_node_prev_named_sibling_wasm"];
    var _ts_node_descendant_count_wasm = Module["_ts_node_descendant_count_wasm"] = wasmExports["ts_node_descendant_count_wasm"];
    var _ts_node_parent_wasm = Module["_ts_node_parent_wasm"] = wasmExports["ts_node_parent_wasm"];
    var _ts_node_child_with_descendant_wasm = Module["_ts_node_child_with_descendant_wasm"] = wasmExports["ts_node_child_with_descendant_wasm"];
    var _ts_node_descendant_for_index_wasm = Module["_ts_node_descendant_for_index_wasm"] = wasmExports["ts_node_descendant_for_index_wasm"];
    var _ts_node_named_descendant_for_index_wasm = Module["_ts_node_named_descendant_for_index_wasm"] = wasmExports["ts_node_named_descendant_for_index_wasm"];
    var _ts_node_descendant_for_position_wasm = Module["_ts_node_descendant_for_position_wasm"] = wasmExports["ts_node_descendant_for_position_wasm"];
    var _ts_node_named_descendant_for_position_wasm = Module["_ts_node_named_descendant_for_position_wasm"] = wasmExports["ts_node_named_descendant_for_position_wasm"];
    var _ts_node_start_point_wasm = Module["_ts_node_start_point_wasm"] = wasmExports["ts_node_start_point_wasm"];
    var _ts_node_end_point_wasm = Module["_ts_node_end_point_wasm"] = wasmExports["ts_node_end_point_wasm"];
    var _ts_node_start_index_wasm = Module["_ts_node_start_index_wasm"] = wasmExports["ts_node_start_index_wasm"];
    var _ts_node_end_index_wasm = Module["_ts_node_end_index_wasm"] = wasmExports["ts_node_end_index_wasm"];
    var _ts_node_to_string_wasm = Module["_ts_node_to_string_wasm"] = wasmExports["ts_node_to_string_wasm"];
    var _ts_node_children_wasm = Module["_ts_node_children_wasm"] = wasmExports["ts_node_children_wasm"];
    var _ts_node_named_children_wasm = Module["_ts_node_named_children_wasm"] = wasmExports["ts_node_named_children_wasm"];
    var _ts_node_descendants_of_type_wasm = Module["_ts_node_descendants_of_type_wasm"] = wasmExports["ts_node_descendants_of_type_wasm"];
    var _ts_node_is_named_wasm = Module["_ts_node_is_named_wasm"] = wasmExports["ts_node_is_named_wasm"];
    var _ts_node_has_changes_wasm = Module["_ts_node_has_changes_wasm"] = wasmExports["ts_node_has_changes_wasm"];
    var _ts_node_has_error_wasm = Module["_ts_node_has_error_wasm"] = wasmExports["ts_node_has_error_wasm"];
    var _ts_node_is_error_wasm = Module["_ts_node_is_error_wasm"] = wasmExports["ts_node_is_error_wasm"];
    var _ts_node_is_missing_wasm = Module["_ts_node_is_missing_wasm"] = wasmExports["ts_node_is_missing_wasm"];
    var _ts_node_is_extra_wasm = Module["_ts_node_is_extra_wasm"] = wasmExports["ts_node_is_extra_wasm"];
    var _ts_node_parse_state_wasm = Module["_ts_node_parse_state_wasm"] = wasmExports["ts_node_parse_state_wasm"];
    var _ts_node_next_parse_state_wasm = Module["_ts_node_next_parse_state_wasm"] = wasmExports["ts_node_next_parse_state_wasm"];
    var _ts_query_matches_wasm = Module["_ts_query_matches_wasm"] = wasmExports["ts_query_matches_wasm"];
    var _ts_query_captures_wasm = Module["_ts_query_captures_wasm"] = wasmExports["ts_query_captures_wasm"];
    var _memset = Module["_memset"] = wasmExports["memset"];
    var _memcpy = Module["_memcpy"] = wasmExports["memcpy"];
    var _memmove = Module["_memmove"] = wasmExports["memmove"];
    var _iswalpha = Module["_iswalpha"] = wasmExports["iswalpha"];
    var _iswblank = Module["_iswblank"] = wasmExports["iswblank"];
    var _iswdigit = Module["_iswdigit"] = wasmExports["iswdigit"];
    var _iswlower = Module["_iswlower"] = wasmExports["iswlower"];
    var _iswupper = Module["_iswupper"] = wasmExports["iswupper"];
    var _iswxdigit = Module["_iswxdigit"] = wasmExports["iswxdigit"];
    var _memchr = Module["_memchr"] = wasmExports["memchr"];
    var _strlen = Module["_strlen"] = wasmExports["strlen"];
    var _strcmp = Module["_strcmp"] = wasmExports["strcmp"];
    var _strncat = Module["_strncat"] = wasmExports["strncat"];
    var _strncpy = Module["_strncpy"] = wasmExports["strncpy"];
    var _towlower = Module["_towlower"] = wasmExports["towlower"];
    var _towupper = Module["_towupper"] = wasmExports["towupper"];
    var _setThrew = wasmExports["setThrew"];
    var __emscripten_stack_restore = wasmExports["_emscripten_stack_restore"];
    var __emscripten_stack_alloc = wasmExports["_emscripten_stack_alloc"];
    var _emscripten_stack_get_current = wasmExports["emscripten_stack_get_current"];
    var ___wasm_apply_data_relocs = wasmExports["__wasm_apply_data_relocs"];
    Module["setValue"] = setValue;
    Module["getValue"] = getValue;
    Module["UTF8ToString"] = UTF8ToString;
    Module["stringToUTF8"] = stringToUTF8;
    Module["lengthBytesUTF8"] = lengthBytesUTF8;
    Module["AsciiToString"] = AsciiToString;
    Module["stringToUTF16"] = stringToUTF16;
    Module["loadWebAssemblyModule"] = loadWebAssemblyModule;
    function callMain(args2 = []) {
      var entryFunction = resolveGlobalSymbol("main").sym;
      if (!entryFunction) return;
      args2.unshift(thisProgram);
      var argc = args2.length;
      var argv = stackAlloc((argc + 1) * 4);
      var argv_ptr = argv;
      args2.forEach((arg) => {
        LE_HEAP_STORE_U32((argv_ptr >> 2) * 4, stringToUTF8OnStack(arg));
        argv_ptr += 4;
      });
      LE_HEAP_STORE_U32((argv_ptr >> 2) * 4, 0);
      try {
        var ret = entryFunction(argc, argv);
        exitJS(
          ret,
          /* implicit = */
          true
        );
        return ret;
      } catch (e) {
        return handleException(e);
      }
    }
    __name(callMain, "callMain");
    function run(args2 = arguments_) {
      if (runDependencies > 0) {
        dependenciesFulfilled = run;
        return;
      }
      preRun();
      if (runDependencies > 0) {
        dependenciesFulfilled = run;
        return;
      }
      function doRun() {
        Module["calledRun"] = true;
        if (ABORT) return;
        initRuntime();
        preMain();
        readyPromiseResolve(Module);
        Module["onRuntimeInitialized"]?.();
        var noInitialRun = Module["noInitialRun"];
        if (!noInitialRun) callMain(args2);
        postRun();
      }
      __name(doRun, "doRun");
      if (Module["setStatus"]) {
        Module["setStatus"]("Running...");
        setTimeout(() => {
          setTimeout(() => Module["setStatus"](""), 1);
          doRun();
        }, 1);
      } else {
        doRun();
      }
    }
    __name(run, "run");
    if (Module["preInit"]) {
      if (typeof Module["preInit"] == "function") Module["preInit"] = [Module["preInit"]];
      while (Module["preInit"].length > 0) {
        Module["preInit"].pop()();
      }
    }
    run();
    moduleRtn = readyPromise;
    return moduleRtn;
  };
})();
var tree_sitter_default = Module2;
var Module3 = null;
async function initializeBinding(moduleOptions) {
  if (!Module3) {
    Module3 = await tree_sitter_default(moduleOptions);
  }
  return Module3;
}
__name(initializeBinding, "initializeBinding");
function checkModule() {
  return !!Module3;
}
__name(checkModule, "checkModule");
var TRANSFER_BUFFER;
var LANGUAGE_VERSION;
var MIN_COMPATIBLE_VERSION;
var Parser = class {
  static {
    __name(this, "Parser");
  }
  /** @internal */
  [0] = 0;
  // Internal handle for WASM
  /** @internal */
  [1] = 0;
  // Internal handle for WASM
  /** @internal */
  logCallback = null;
  /** The parser's current language. */
  language = null;
  /**
   * This must always be called before creating a Parser.
   *
   * You can optionally pass in options to configure the WASM module, the most common
   * one being `locateFile` to help the module find the `.wasm` file.
   */
  static async init(moduleOptions) {
    setModule(await initializeBinding(moduleOptions));
    TRANSFER_BUFFER = C._ts_init();
    LANGUAGE_VERSION = C.getValue(TRANSFER_BUFFER, "i32");
    MIN_COMPATIBLE_VERSION = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
  }
  /**
   * Create a new parser.
   */
  constructor() {
    this.initialize();
  }
  /** @internal */
  initialize() {
    if (!checkModule()) {
      throw new Error("cannot construct a Parser before calling `init()`");
    }
    C._ts_parser_new_wasm();
    this[0] = C.getValue(TRANSFER_BUFFER, "i32");
    this[1] = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
  }
  /** Delete the parser, freeing its resources. */
  delete() {
    C._ts_parser_delete(this[0]);
    C._free(this[1]);
    this[0] = 0;
    this[1] = 0;
  }
  /**
   * Set the language that the parser should use for parsing.
   *
   * If the language was not successfully assigned, an error will be thrown.
   * This happens if the language was generated with an incompatible
   * version of the Tree-sitter CLI. Check the language's version using
   * {@link Language#version} and compare it to this library's
   * {@link LANGUAGE_VERSION} and {@link MIN_COMPATIBLE_VERSION} constants.
   */
  setLanguage(language) {
    let address;
    if (!language) {
      address = 0;
      this.language = null;
    } else if (language.constructor === Language) {
      address = language[0];
      const version = C._ts_language_version(address);
      if (version < MIN_COMPATIBLE_VERSION || LANGUAGE_VERSION < version) {
        throw new Error(
          `Incompatible language version ${version}. Compatibility range ${MIN_COMPATIBLE_VERSION} through ${LANGUAGE_VERSION}.`
        );
      }
      this.language = language;
    } else {
      throw new Error("Argument must be a Language");
    }
    C._ts_parser_set_language(this[0], address);
    return this;
  }
  /**
   * Parse a slice of UTF8 text.
   *
   * @param {string | ParseCallback} callback - The UTF8-encoded text to parse or a callback function.
   *
   * @param {Tree | null} [oldTree] - A previous syntax tree parsed from the same document. If the text of the
   *   document has changed since `oldTree` was created, then you must edit `oldTree` to match
   *   the new text using {@link Tree#edit}.
   *
   * @param {ParseOptions} [options] - Options for parsing the text.
   *  This can be used to set the included ranges, or a progress callback.
   *
   * @returns {Tree | null} A {@link Tree} if parsing succeeded, or `null` if:
   *  - The parser has not yet had a language assigned with {@link Parser#setLanguage}.
   *  - The progress callback returned true.
   */
  parse(callback, oldTree, options) {
    if (typeof callback === "string") {
      C.currentParseCallback = (index) => callback.slice(index);
    } else if (typeof callback === "function") {
      C.currentParseCallback = callback;
    } else {
      throw new Error("Argument must be a string or a function");
    }
    if (options?.progressCallback) {
      C.currentProgressCallback = options.progressCallback;
    } else {
      C.currentProgressCallback = null;
    }
    if (this.logCallback) {
      C.currentLogCallback = this.logCallback;
      C._ts_parser_enable_logger_wasm(this[0], 1);
    } else {
      C.currentLogCallback = null;
      C._ts_parser_enable_logger_wasm(this[0], 0);
    }
    let rangeCount = 0;
    let rangeAddress = 0;
    if (options?.includedRanges) {
      rangeCount = options.includedRanges.length;
      rangeAddress = C._calloc(rangeCount, SIZE_OF_RANGE);
      let address = rangeAddress;
      for (let i2 = 0; i2 < rangeCount; i2++) {
        marshalRange(address, options.includedRanges[i2]);
        address += SIZE_OF_RANGE;
      }
    }
    const treeAddress = C._ts_parser_parse_wasm(
      this[0],
      this[1],
      oldTree ? oldTree[0] : 0,
      rangeAddress,
      rangeCount
    );
    if (!treeAddress) {
      C.currentParseCallback = null;
      C.currentLogCallback = null;
      C.currentProgressCallback = null;
      return null;
    }
    if (!this.language) {
      throw new Error("Parser must have a language to parse");
    }
    const result = new Tree(INTERNAL, treeAddress, this.language, C.currentParseCallback);
    C.currentParseCallback = null;
    C.currentLogCallback = null;
    C.currentProgressCallback = null;
    return result;
  }
  /**
   * Instruct the parser to start the next parse from the beginning.
   *
   * If the parser previously failed because of a timeout, cancellation,
   * or callback, then by default, it will resume where it left off on the
   * next call to {@link Parser#parse} or other parsing functions.
   * If you don't want to resume, and instead intend to use this parser to
   * parse some other document, you must call `reset` first.
   */
  reset() {
    C._ts_parser_reset(this[0]);
  }
  /** Get the ranges of text that the parser will include when parsing. */
  getIncludedRanges() {
    C._ts_parser_included_ranges_wasm(this[0]);
    const count = C.getValue(TRANSFER_BUFFER, "i32");
    const buffer = C.getValue(TRANSFER_BUFFER + SIZE_OF_INT, "i32");
    const result = new Array(count);
    if (count > 0) {
      let address = buffer;
      for (let i2 = 0; i2 < count; i2++) {
        result[i2] = unmarshalRange(address);
        address += SIZE_OF_RANGE;
      }
      C._free(buffer);
    }
    return result;
  }
  /**
   * @deprecated since version 0.25.0, prefer passing a progress callback to {@link Parser#parse}
   *
   * Get the duration in microseconds that parsing is allowed to take.
   *
   * This is set via {@link Parser#setTimeoutMicros}.
   */
  getTimeoutMicros() {
    return C._ts_parser_timeout_micros(this[0]);
  }
  /**
   * @deprecated since version 0.25.0, prefer passing a progress callback to {@link Parser#parse}
   *
   * Set the maximum duration in microseconds that parsing should be allowed
   * to take before halting.
   *
   * If parsing takes longer than this, it will halt early, returning `null`.
   * See {@link Parser#parse} for more information.
   */
  setTimeoutMicros(timeout) {
    C._ts_parser_set_timeout_micros(this[0], 0, timeout);
  }
  /** Set the logging callback that a parser should use during parsing. */
  setLogger(callback) {
    if (!callback) {
      this.logCallback = null;
    } else if (typeof callback !== "function") {
      throw new Error("Logger callback must be a function");
    } else {
      this.logCallback = callback;
    }
    return this;
  }
  /** Get the parser's current logger. */
  getLogger() {
    return this.logCallback;
  }
};

// src/extract/documents.ts
var DOC_LANGUAGES = [
  { lang: "markdown", extensions: ["md", "markdown", "mdx"] },
  { lang: "text", extensions: ["txt"] }
];
var DOC_LANG_SET = new Set(DOC_LANGUAGES.map((language) => language.lang));
function docLangFor(filePath) {
  const dot = filePath.lastIndexOf(".");
  const slash = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  if (dot <= slash || dot === filePath.length - 1) return void 0;
  const extension = filePath.slice(dot + 1).toLowerCase();
  return DOC_LANGUAGES.find((language) => language.extensions.includes(extension))?.lang;
}
function isDocLang(lang) {
  return DOC_LANG_SET.has(lang);
}
var HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
var FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
function extractDocument(lang, source) {
  const lines = source.split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  const sections = lang === "markdown" ? markdownSections(lines) : textSections(lines);
  return { lang, package: "", symbols: [], refs: [], imports: [], sections };
}
function markdownSections(lines) {
  const headings = [];
  let fence = null;
  let inComment = false;
  let frontMatterEnd = -1;
  if (lines.length > 1 && lines[0].trim() === "---") {
    for (let index = 1; index < lines.length; index++) {
      const trimmed = lines[index].trim();
      if (trimmed === "---" || trimmed === "...") {
        frontMatterEnd = index;
        break;
      }
    }
  }
  for (let index = 0; index < lines.length; index++) {
    if (index <= frontMatterEnd) continue;
    const line = lines[index];
    if (fence) {
      const closing = new RegExp(`^ {0,3}${escapeRegExp(fence.char)}{${fence.length},}[ \\t]*$`);
      if (closing.test(line)) fence = null;
      continue;
    }
    if (inComment) {
      if (line.includes("-->")) inComment = false;
      continue;
    }
    const commentStart = line.indexOf("<!--");
    if (commentStart >= 0) {
      if (line.indexOf("-->", commentStart + 4) < 0) inComment = true;
      continue;
    }
    const opened = FENCE_OPEN.exec(line);
    if (opened) {
      const marker = opened[1];
      fence = { char: marker[0], length: marker.length };
      continue;
    }
    const match = HEADING.exec(line);
    if (!match) continue;
    const level = match[1].length;
    let title = (match[2] ?? "").replace(/[ \t]+#+[ \t]*$/, "").trim();
    if (/^#+$/.test(title)) title = "";
    headings.push({ level, title, line: index + 1 });
  }
  const sections = [];
  if (headings.length === 0) {
    if (lines.some((line) => line.trim().length > 0)) addSection(sections, lines, 0, "", "", 1, 1, lines.length);
    return sections;
  }
  const firstHeadingLine = headings[0].line;
  const preambleStart = frontMatterEnd >= 0 ? frontMatterEnd + 1 : 0;
  const firstHeadingIndex = firstHeadingLine - 1;
  if (firstHeadingIndex > preambleStart && lines.slice(preambleStart, firstHeadingIndex).some((line) => line.trim().length > 0)) {
    addSection(sections, lines, 0, "", "", preambleStart + 1, preambleStart + 1, firstHeadingIndex);
  }
  const stack = [];
  for (let index = 0; index < headings.length; index++) {
    const heading = headings[index];
    while (stack.length > 0 && stack[stack.length - 1].level >= heading.level) stack.pop();
    const path = [...stack.map((item) => item.title), heading.title].filter(Boolean).join(" > ");
    stack.push(heading);
    const endLine = index + 1 < headings.length ? headings[index + 1].line - 1 : lines.length;
    addSection(sections, lines, heading.level, heading.title, path, heading.line, heading.line + 1, endLine);
  }
  return sections;
}
function textSections(lines) {
  if (!lines.some((line) => line.trim().length > 0)) return [];
  return [addSection([], lines, 0, "", "", 1, 1, lines.length)];
}
function addSection(sections, lines, level, title, path, line, contentStartLine, endLine) {
  const startIndex = Math.max(0, contentStartLine - 1);
  const content = lines.slice(startIndex, endLine).join("\n");
  const section = { level, title, path, line, endLine, contentStartLine, content };
  sections.push(section);
  return section;
}
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// src/extract/util.ts
var COMMENT_TYPES = /* @__PURE__ */ new Set([
  "comment",
  "line_comment",
  "block_comment",
  "multiline_comment",
  "doc_comment",
  "structure_comment"
]);
var SymbolSink = class {
  symbols = [];
  containers = [];
  /** qualifiedName of the innermost enclosing declaration, '' at top level. */
  get container() {
    return this.containers.at(-1) ?? "";
  }
  /**
   * Records a declaration nested in the current container and makes it the
   * container of everything visited until the matching `leave()`.
   */
  open(def) {
    const full = this.add(def);
    this.containers.push(full.qualifiedName);
    return full;
  }
  /** Records a declaration without descending into it. */
  add(def) {
    const container = this.container;
    const full = {
      ...def,
      container,
      qualifiedName: container ? `${container}.${def.name}` : def.name
    };
    this.symbols.push(full);
    return full;
  }
  leave() {
    this.containers.pop();
  }
};
function positionOf(point) {
  return { line: point.row + 1, column: point.column + 1 };
}
function rangeOf(node) {
  return { start: positionOf(node.startPosition), end: positionOf(node.endPosition) };
}
function textOf(source, node) {
  return source.slice(node.startIndex, node.endIndex);
}
function firstLine(text, max = 200) {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
function childrenByType(node, ...types) {
  const result = [];
  for (let i2 = 0; i2 < node.childCount; i2++) {
    const child = node.child(i2);
    if (child && types.includes(child.type)) result.push(child);
  }
  return result;
}
function descendantsByType(node, ...types) {
  const result = [];
  const walk2 = (current) => {
    for (let i2 = 0; i2 < current.namedChildCount; i2++) {
      const child = current.namedChild(i2);
      if (!child) continue;
      if (types.includes(child.type)) result.push(child);
      else walk2(child);
    }
  };
  walk2(node);
  return result;
}
function isFieldOfParent(node, field) {
  const parent = node.parent;
  if (!parent) return false;
  for (let i2 = 0; i2 < parent.childCount; i2++) {
    if (parent.child(i2)?.id === node.id) return parent.fieldNameForChild(i2) === field;
  }
  return false;
}
var IDENTIFIER_TYPES = /^(?:[a-z_]*_)?identifier$/;
function nameText(node, source) {
  if (!node) return void 0;
  if (IDENTIFIER_TYPES.test(node.type)) return source.slice(node.startIndex, node.endIndex).replace(/^#/, "");
  const inner = node.namedChildCount > 0 ? node.namedChild(0) : void 0;
  if (inner && IDENTIFIER_TYPES.test(inner.type)) return source.slice(inner.startIndex, inner.endIndex);
  return source.slice(node.startIndex, node.endIndex).replace(/^["'`#]+|["'`]+$/g, "");
}
function docCommentAbove(node, source) {
  const parts2 = [];
  let sibling = node.previousNamedSibling;
  while (sibling && COMMENT_TYPES.has(sibling.type)) {
    parts2.unshift(source.slice(sibling.startIndex, sibling.endIndex));
    sibling = sibling.previousNamedSibling;
  }
  if (parts2.length === 0) return void 0;
  const text = parts2.join("\n").replace(/\/\*\*|\*\//g, "").replace(/^\s*[*/#]+\s?/gm, "").replace(/"""+|'''+/g, "").trim();
  if (!text || /^(eslint-disable|@ts-|noinspection|region|prettier-ignore)/i.test(text)) return void 0;
  const first = text.split(/\n|(?<=[.!?。！？])\s/)[0]?.replace(/\s+/g, " ").trim();
  return first ? firstLine(first, 200) : void 0;
}
function unquote(text) {
  return text.replace(/^["'`]+|["'`]+$/g, "");
}

// src/extract/languages/go.ts
var goExtractor = {
  lang: "go",
  extensions: ["go"],
  grammarFile: "tree-sitter-go.wasm",
  extract: (tree, source) => new GoExtractor(source).run(tree)
};
var GoSymbolSink = class {
  constructor(base) {
    this.base = base;
  }
  base;
  symbols = [];
  containers = [];
  get container() {
    return this.containers.at(-1) ?? this.base;
  }
  get refContainer() {
    return this.containers.at(-1) ?? "";
  }
  add(def, container = this.container) {
    const full = {
      ...def,
      container,
      qualifiedName: container ? `${container}.${def.name}` : def.name
    };
    this.symbols.push(full);
    return full;
  }
  open(def, container = this.container) {
    const full = this.add(def, container);
    this.containers.push(full.qualifiedName);
    return full;
  }
  enter(qualifiedName) {
    this.containers.push(qualifiedName);
  }
  leave() {
    this.containers.pop();
  }
};
var GoExtractor = class {
  constructor(source) {
    this.source = source;
  }
  source;
  refs = [];
  imports = [];
  pendingValueRefs = [];
  importedLocals = /* @__PURE__ */ new Set();
  /** Names bound by parameters or function-local declarations somewhere in the file. */
  localNames = /* @__PURE__ */ new Set();
  pkg = "";
  sink = new GoSymbolSink("");
  /** > 0 inside a function or function literal body. */
  functionDepth = 0;
  run(tree) {
    this.pkg = this.packageName(tree.rootNode);
    this.sink = new GoSymbolSink(this.pkg);
    this.visit(tree.rootNode);
    const candidates = new Set(this.importedLocals);
    for (const symbol of this.sink.symbols) candidates.add(symbol.name);
    for (const ref of this.pendingValueRefs) {
      if (candidates.has(ref.name) && !this.localNames.has(ref.name)) this.refs.push(ref);
    }
    return { lang: "go", package: this.pkg, symbols: this.sink.symbols, refs: this.refs, imports: this.imports };
  }
  visit(node) {
    switch (node.type) {
      case "package_clause":
      case "comment":
        return;
      case "import_declaration":
        return this.visitImport(node);
      case "type_declaration":
        return this.visitTypeDeclaration(node);
      case "function_declaration":
        return this.visitFunction(node);
      case "method_declaration":
        return this.visitMethod(node);
      case "const_declaration":
      case "var_declaration":
        return this.visitValueDeclaration(node);
      case "interface_type":
        return this.visitInterface(node);
      case "field_declaration":
        return this.visitField(node);
      case "qualified_type":
        return this.visitQualifiedType(node);
      case "type_identifier":
        return this.visitTypeIdentifier(node);
      case "call_expression":
        return this.visitCall(node);
      case "keyed_element":
        return this.visitKeyedElement(node);
      case "short_var_declaration":
        return this.visitShortVar(node);
      case "range_clause":
        return this.visitRangeClause(node);
      case "func_literal":
        return this.visitFuncLiteral(node);
      case "identifier":
        return this.visitIdentifier(node);
      default:
        break;
    }
    this.visitChildren(node);
  }
  packageName(root) {
    for (let i2 = 0; i2 < root.namedChildCount; i2++) {
      const child = root.namedChild(i2);
      if (child?.type === "package_clause") {
        const nameNode = child.namedChild(0);
        if (nameNode) return this.text(nameNode);
      }
    }
    return "";
  }
  visitImport(node) {
    for (const spec of descendantsByType(node, "import_spec")) {
      const pathNode = spec.childForFieldName("path");
      if (!pathNode) continue;
      const module2 = unquote(this.text(pathNode));
      if (!module2) continue;
      const nameNode = spec.childForFieldName("name");
      if (nameNode) {
        const local = this.text(nameNode);
        if (local !== "_" && local !== ".") this.importedLocals.add(local);
      } else {
        const last = module2.split("/").at(-1);
        if (last) this.importedLocals.add(last);
      }
      this.imports.push({ module: module2, items: ["*"], range: rangeOf(spec) });
    }
  }
  visitTypeDeclaration(node) {
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (!child) continue;
      if (child.type === "type_spec" || child.type === "type_alias") {
        this.visitTypeSpec(child, node);
      }
    }
  }
  visitTypeSpec(spec, declaration) {
    const nameNode = spec.childForFieldName("name");
    const typeNode = spec.childForFieldName("type");
    const name2 = nameNode ? this.text(nameNode) : void 0;
    let kind;
    if (spec.type === "type_alias") kind = "type_alias";
    else if (typeNode?.type === "struct_type") kind = "struct";
    else if (typeNode?.type === "interface_type") kind = "interface";
    else kind = "type";
    let opened = false;
    if (name2 && this.functionDepth === 0) {
      const symbol = this.sink.add({
        name: name2,
        kind,
        range: rangeOf(spec),
        signature: firstLine(this.text(spec)),
        doc: this.docForSpec(spec, declaration),
        modifiers: []
      });
      this.sink.enter(symbol.qualifiedName);
      opened = true;
    }
    const typeParameters = spec.childForFieldName("type_parameters");
    if (typeParameters) this.visit(typeParameters);
    if (typeNode) this.visit(typeNode);
    if (opened) this.sink.leave();
  }
  visitFunction(node) {
    const nameNode = node.childForFieldName("name");
    const body2 = node.childForFieldName("body");
    const name2 = nameNode ? this.text(nameNode) : void 0;
    let opened = false;
    if (name2 && this.functionDepth === 0) {
      this.sink.open({
        name: name2,
        kind: "function",
        hasBody: node.hasError ? void 0 : !!body2,
        range: rangeOf(node),
        signature: this.signatureBeforeBody(node),
        doc: docCommentAbove(node, this.source),
        modifiers: []
      });
      opened = true;
    }
    this.collectSignatureLocals(node);
    this.visitChildren(node, body2);
    if (body2) this.visitFunctionBody(body2);
    if (opened) this.sink.leave();
  }
  visitMethod(node) {
    const nameNode = node.childForFieldName("name");
    const body2 = node.childForFieldName("body");
    const receiver = node.childForFieldName("receiver");
    const name2 = nameNode ? this.text(nameNode) : void 0;
    let opened = false;
    if (name2 && this.functionDepth === 0) {
      const receiverType = this.receiverTypeName(receiver);
      const container = receiverType ? this.pkg ? `${this.pkg}.${receiverType}` : receiverType : this.pkg;
      this.sink.open(
        {
          name: name2,
          kind: "method",
          hasBody: node.hasError ? void 0 : !!body2,
          range: rangeOf(node),
          signature: this.signatureBeforeBody(node),
          doc: docCommentAbove(node, this.source),
          modifiers: []
        },
        container
      );
      opened = true;
    }
    this.collectSignatureLocals(node);
    this.visitChildren(node, body2);
    if (body2) this.visitFunctionBody(body2);
    if (opened) this.sink.leave();
  }
  visitValueDeclaration(node) {
    const isConst = node.type === "const_declaration";
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const spec = node.namedChild(i2);
      if (!spec || spec.type !== "const_spec" && spec.type !== "var_spec") continue;
      const nameNodes = this.fieldNodes(spec, "name").filter((nameNode) => nameNode.type === "identifier");
      if (this.functionDepth === 0) {
        for (const nameNode of nameNodes) {
          this.sink.add({
            name: this.text(nameNode),
            kind: isConst ? "constant" : "variable",
            range: rangeOf(spec),
            signature: firstLine(this.text(spec)),
            doc: this.docForSpec(spec, node),
            modifiers: isConst ? ["final"] : []
          });
        }
      } else {
        for (const nameNode of nameNodes) this.localNames.add(this.text(nameNode));
      }
      this.visitChildren(spec);
    }
  }
  visitInterface(node) {
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const member = node.namedChild(i2);
      if (!member) continue;
      if (member.type === "constraint_elem" || member.type === "type_elem") {
        this.visitInterfaceElement(member);
      } else {
        this.visit(member);
      }
    }
  }
  visitInterfaceElement(node) {
    const children = this.namedChildrenOf(node);
    if (children.length === 1) {
      const child = children[0];
      if (child) {
        const target = this.embeddedTarget(child);
        if (target) {
          this.addRef(target.name, "implements", target.node, target.receiver);
          if (target.typeArguments) this.visit(target.typeArguments);
          return;
        }
      }
    }
    for (const child of children) this.visit(child);
  }
  visitField(node) {
    const nameNodes = this.fieldNodes(node, "name");
    const typeNode = node.childForFieldName("type") ?? (nameNodes.length === 0 ? node.namedChild(0) : void 0);
    if (nameNodes.length === 0) {
      if (typeNode) {
        const target = this.embeddedTarget(typeNode);
        if (target) {
          this.addRef(target.name, "extends", target.node, target.receiver);
          if (target.typeArguments) this.visit(target.typeArguments);
          return;
        }
        this.visit(typeNode);
      }
      return;
    }
    if (typeNode) this.visit(typeNode);
  }
  embeddedTarget(node) {
    let current = node;
    let typeArguments;
    while (current) {
      switch (current.type) {
        case "type_identifier":
        case "identifier":
        case "field_identifier":
          return { name: this.text(current), node: current, receiver: "", typeArguments };
        case "qualified_type": {
          const nameNode = current.childForFieldName("name");
          const packageNode = current.childForFieldName("package");
          if (!nameNode) return void 0;
          return {
            name: this.text(nameNode),
            node: nameNode,
            receiver: packageNode ? firstLine(this.text(packageNode), 80) : "",
            typeArguments
          };
        }
        case "generic_type":
          typeArguments = current.childForFieldName("type_arguments");
          current = current.childForFieldName("type") ?? current.namedChild(0);
          continue;
        case "pointer_type":
        case "parenthesized_type":
          current = current.childForFieldName("type") ?? current.namedChild(0);
          continue;
        default:
          return void 0;
      }
    }
    return void 0;
  }
  visitQualifiedType(node) {
    const nameNode = node.childForFieldName("name");
    const packageNode = node.childForFieldName("package");
    if (nameNode) {
      this.addRef(this.text(nameNode), "type", nameNode, packageNode ? firstLine(this.text(packageNode), 80) : "");
    }
  }
  visitTypeIdentifier(node) {
    const parent = node.parent;
    if (parent && isFieldOfParent(node, "name") && (parent.type === "type_spec" || parent.type === "type_alias" || parent.type === "type_parameter")) {
      return;
    }
    this.addRef(this.text(node), "type", node);
  }
  visitCall(node) {
    const callee = node.childForFieldName("function");
    if (callee) this.visitCallee(callee);
    const argumentsNode = node.childForFieldName("arguments");
    if (argumentsNode) this.visit(argumentsNode);
  }
  visitCallee(callee) {
    if (callee.type === "identifier") {
      this.addRef(this.text(callee), "call", callee);
      return;
    }
    if (callee.type === "selector_expression") {
      const field = callee.childForFieldName("field");
      const operand = callee.childForFieldName("operand");
      if (field) {
        const receiver = operand ? firstLine(this.text(operand), 80) : "";
        this.addRef(this.text(field), "call", field, receiver);
      }
      if (operand) this.visit(operand);
      return;
    }
    this.visit(callee);
  }
  visitKeyedElement(node) {
    const isMap = this.isMapLiteral(node);
    let skippedKey = false;
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (!child) continue;
      if (!isMap && !skippedKey) {
        skippedKey = true;
        continue;
      }
      this.visit(child);
    }
  }
  isMapLiteral(node) {
    const literal = node.parent;
    const composite = literal?.parent;
    return composite?.childForFieldName("type")?.type === "map_type";
  }
  visitShortVar(node) {
    const left = node.childForFieldName("left");
    const right = node.childForFieldName("right");
    if (left) this.addLocalIdentifiers(left);
    if (right) this.visit(right);
  }
  visitRangeClause(node) {
    const left = node.childForFieldName("left");
    const right = node.childForFieldName("right");
    const definition = this.hasToken(node, ":=");
    if (left) {
      if (definition) this.addLocalIdentifiers(left);
      else this.visit(left);
    }
    if (right) this.visit(right);
  }
  visitFuncLiteral(node) {
    const body2 = node.childForFieldName("body");
    this.collectSignatureLocals(node);
    this.visitChildren(node, body2);
    if (body2) this.visitFunctionBody(body2);
  }
  visitIdentifier(node) {
    if (isFieldOfParent(node, "name") || isFieldOfParent(node, "alias") || isFieldOfParent(node, "label")) return;
    const name2 = this.text(node);
    if (name2 === "_") return;
    this.pendingValueRefs.push({
      name: name2,
      kind: "value",
      range: rangeOf(node),
      receiver: "",
      container: this.sink.refContainer
    });
  }
  visitChildren(node, except) {
    for (let i2 = 0; i2 < node.childCount; i2++) {
      const child = node.child(i2);
      if (child && child.id !== except?.id) this.visit(child);
    }
  }
  visitFunctionBody(body2) {
    this.functionDepth++;
    this.visit(body2);
    this.functionDepth--;
  }
  text(node) {
    return textOf(this.source, node);
  }
  namedChildrenOf(node) {
    const result = [];
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (child) result.push(child);
    }
    return result;
  }
  fieldNodes(node, field) {
    const result = [];
    for (let i2 = 0; i2 < node.childCount; i2++) {
      const child = node.child(i2);
      if (child && child.isNamed && node.fieldNameForChild(i2) === field) result.push(child);
    }
    return result;
  }
  addLocalIdentifiers(node) {
    if (node.type === "identifier") {
      const name2 = this.text(node);
      if (name2 !== "_") this.localNames.add(name2);
      return;
    }
    if (node.type === "selector_expression" || node.type === "index_expression") return;
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (child) this.addLocalIdentifiers(child);
    }
  }
  collectSignatureLocals(node) {
    for (const field of ["type_parameters", "parameters", "result", "receiver"]) {
      const list = node.childForFieldName(field);
      if (list) this.addParameterLocals(list);
    }
  }
  addParameterLocals(node) {
    if (node.type === "parameter_declaration" || node.type === "variadic_parameter_declaration") {
      for (const nameNode of this.fieldNodes(node, "name")) {
        if (nameNode.type === "identifier") this.localNames.add(this.text(nameNode));
      }
      return;
    }
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (child) this.addParameterLocals(child);
    }
  }
  receiverTypeName(receiver) {
    if (!receiver) return void 0;
    let parameter = null;
    for (let i2 = 0; i2 < receiver.namedChildCount; i2++) {
      const child = receiver.namedChild(i2);
      if (child && (child.type === "parameter_declaration" || child.type === "variadic_parameter_declaration")) {
        parameter = child;
        break;
      }
    }
    parameter ??= receiver.namedChild(0);
    if (!parameter) return void 0;
    const typeNode = parameter.childForFieldName("type") ?? (parameter.namedChildCount > 0 ? parameter.namedChild(parameter.namedChildCount - 1) : null);
    return this.typeNameOf(typeNode);
  }
  typeNameOf(node) {
    let current = node;
    while (current) {
      switch (current.type) {
        case "type_identifier":
        case "identifier":
        case "field_identifier":
          return this.text(current);
        case "qualified_type": {
          const nameNode = current.childForFieldName("name");
          return nameNode ? this.text(nameNode) : void 0;
        }
        case "generic_type":
        case "pointer_type":
        case "parenthesized_type":
          current = current.childForFieldName("type") ?? current.namedChild(0);
          continue;
        default:
          current = current.namedChild(0);
          continue;
      }
    }
    return void 0;
  }
  hasToken(node, token) {
    for (let i2 = 0; i2 < node.childCount; i2++) {
      if (node.child(i2)?.type === token) return true;
    }
    return false;
  }
  docForSpec(spec, declaration) {
    const own = docCommentAbove(spec, this.source);
    if (own) return own;
    if (spec.previousNamedSibling) return void 0;
    return docCommentAbove(declaration, this.source);
  }
  addRef(name2, kind, node, receiver = "") {
    this.refs.push({ name: name2, kind, range: rangeOf(node), receiver, container: this.sink.refContainer });
  }
  /** Declaration text up to the body; declarations without a body use their whole text. */
  signatureBeforeBody(node) {
    const body2 = node.childForFieldName("body");
    return firstLine(this.source.slice(node.startIndex, body2 ? body2.startIndex : node.endIndex));
  }
};

// src/extract/languages/java.ts
var TYPE_KINDS = /* @__PURE__ */ new Map([
  ["class_declaration", "class"],
  ["interface_declaration", "interface"],
  ["enum_declaration", "enum"],
  ["annotation_type_declaration", "annotation"],
  ["record_declaration", "record"]
]);
var JAVA_MODIFIERS = /* @__PURE__ */ new Set(["static", "abstract", "final", "public", "protected", "private"]);
var NON_VALUE_KINDS = /* @__PURE__ */ new Set(["method", "constructor", "property", "field", "variable"]);
var HERITAGE_TYPE_NODES = /* @__PURE__ */ new Set(["type_identifier", "generic_type", "scoped_type_identifier", "annotated_type"]);
var LOCAL_SCOPES = /* @__PURE__ */ new Set([
  "method_declaration",
  "constructor_declaration",
  "compact_constructor_declaration",
  "lambda_expression",
  "block",
  "constructor_body",
  "for_statement",
  "enhanced_for_statement",
  "catch_clause",
  "try_with_resources_statement"
]);
var JavaExtractor = class {
  constructor(source) {
    this.source = source;
  }
  source;
  sink = new SymbolSink();
  refs = [];
  imports = [];
  pendingValueRefs = [];
  importedLocals = /* @__PURE__ */ new Set();
  /** Names bound by parameters or function-local declarations somewhere in the file. */
  localNames = /* @__PURE__ */ new Set();
  scopes = [];
  /** > 0 inside a method/constructor/initializer body. */
  functionDepth = 0;
  /** > 0 inside an anonymous class body (object creation or enum constant body). */
  anonymousDepth = 0;
  packageName = "";
  run(tree) {
    this.visit(tree.rootNode);
    const candidates = new Set(this.importedLocals);
    for (const symbol of this.sink.symbols) {
      if (!NON_VALUE_KINDS.has(symbol.kind)) candidates.add(symbol.name);
    }
    for (const ref of this.pendingValueRefs) {
      if (candidates.has(ref.name) && !this.localNames.has(ref.name)) this.refs.push(ref);
    }
    this.applyPackage();
    return { lang: "java", package: this.packageName, symbols: this.sink.symbols, refs: this.refs, imports: this.imports };
  }
  /** Java type names carry the package; map relative extraction containers to fully qualified ones. */
  applyPackage() {
    if (!this.packageName) return;
    const prefix = this.packageName;
    for (const symbol of this.sink.symbols) {
      symbol.container = symbol.container ? `${prefix}.${symbol.container}` : prefix;
      symbol.qualifiedName = `${prefix}.${symbol.qualifiedName}`;
    }
    for (const ref of this.refs) {
      if (ref.container) ref.container = `${prefix}.${ref.container}`;
    }
  }
  visit(node) {
    if (!LOCAL_SCOPES.has(node.type)) return this.visitNode(node);
    this.scopes.push(/* @__PURE__ */ new Map());
    this.visitNode(node);
    this.scopes.pop();
  }
  visitNode(node) {
    switch (node.type) {
      case "package_declaration":
        this.visitPackage(node);
        return;
      case "import_declaration":
        this.visitImport(node);
        return;
      case "class_declaration":
      case "interface_declaration":
      case "enum_declaration":
      case "annotation_type_declaration":
      case "record_declaration":
        return this.visitTypeDeclaration(node);
      case "field_declaration":
      case "constant_declaration":
        return this.visitField(node);
      case "method_declaration":
      case "annotation_type_element_declaration":
        return this.visitMethod(node);
      case "constructor_declaration":
      case "compact_constructor_declaration":
        return this.visitConstructor(node);
      case "enum_constant":
        return this.visitEnumConstant(node);
      case "method_invocation":
        return this.visitMethodInvocation(node);
      case "object_creation_expression":
        return this.visitObjectCreation(node);
      case "explicit_constructor_invocation":
        return this.visitExplicitConstructor(node);
      case "superclass":
        return this.visitHeritage(node, "extends");
      case "super_interfaces":
      case "extends_interfaces":
        return this.visitHeritage(node, node.type === "super_interfaces" ? "implements" : "extends");
      case "scoped_type_identifier":
        this.visitScopedType(node);
        return;
      case "type_identifier":
        this.visitTypeIdentifier(node);
        return;
      case "annotation":
      case "marker_annotation":
        this.visitAnnotation(node);
        return;
      case "modifiers":
        this.visitModifiers(node);
        return;
      case "field_access":
        this.visitFieldAccess(node);
        return;
      case "this":
      case "super":
        return;
      case "lambda_expression":
        return this.visitLambda(node);
      case "local_variable_declaration":
        return this.visitLocalVariableDeclaration(node);
      case "formal_parameter":
        return this.visitFormalParameter(node);
      case "spread_parameter":
        return this.visitSpreadParameter(node);
      case "catch_formal_parameter":
        return this.visitCatchParameter(node);
      case "enhanced_for_statement":
        return this.visitEnhancedFor(node);
      case "resource":
        return this.visitResource(node);
      case "instanceof_expression":
        return this.visitInstanceof(node);
      case "static_initializer": {
        this.functionDepth++;
        this.visitChildren(node);
        this.functionDepth--;
        return;
      }
      case "identifier":
        return this.visitIdentifier(node);
      default:
        break;
    }
    this.visitChildren(node);
  }
  visitPackage(node) {
    const nameNode = childrenByType(node, "scoped_identifier", "identifier")[0];
    if (nameNode) this.packageName = this.text(nameNode).trim();
    const modifiers = childrenByType(node, "modifiers")[0];
    if (modifiers) this.visitModifiers(modifiers);
  }
  visitImport(node) {
    const nameNode = childrenByType(node, "scoped_identifier", "identifier")[0];
    if (!nameNode) return;
    const full = this.text(nameNode).trim();
    const hasStar = childrenByType(node, "asterisk").length > 0;
    let module2 = full;
    const items = [];
    if (hasStar) {
      items.push("*");
    } else {
      const dot = full.lastIndexOf(".");
      const item = dot >= 0 ? full.slice(dot + 1) : full;
      module2 = dot >= 0 ? full.slice(0, dot) : "";
      if (item) {
        items.push(item);
        this.importedLocals.add(item);
      }
    }
    this.imports.push({ module: module2, items, range: rangeOf(node) });
  }
  visitTypeDeclaration(node) {
    const kind = TYPE_KINDS.get(node.type);
    if (!kind) return this.visitChildren(node);
    const name2 = nameText(node.childForFieldName("name"), this.source);
    if (!name2) return this.visitChildren(node);
    const body2 = node.childForFieldName("body");
    const record2 = this.canRecord();
    if (record2) {
      this.sink.open({
        name: name2,
        kind,
        range: rangeOf(node),
        signature: this.signatureBeforeBody(node),
        doc: this.doc(node),
        modifiers: this.modifiers(node)
      });
    }
    this.visitChildren(node, body2);
    if (body2) this.visit(body2);
    if (record2) this.sink.leave();
  }
  visitField(node) {
    const modifiers = this.modifiers(node);
    const doc = this.doc(node);
    const modifiersNode = childrenByType(node, "modifiers")[0];
    if (modifiersNode) this.visitModifiers(modifiersNode);
    const typeNode = node.childForFieldName("type");
    if (typeNode) this.visit(typeNode);
    const declaredType = this.declaredType(typeNode);
    const declarators = childrenByType(node, "variable_declarator");
    if (declarators.length === 0) return;
    const signature = this.fieldSignature(node);
    for (const declarator of declarators) {
      const nameNode = declarator.childForFieldName("name");
      const name2 = nameText(nameNode, this.source);
      if (!name2) {
        this.visitChildren(declarator, nameNode);
        continue;
      }
      const record2 = this.canRecord();
      if (record2) {
        this.sink.open({
          name: name2,
          kind: "field",
          range: rangeOf(declarators.length === 1 ? node : declarator),
          declaredType,
          signature,
          doc,
          modifiers
        });
      }
      this.visitChildren(declarator, nameNode);
      if (record2) this.sink.leave();
    }
  }
  visitMethod(node) {
    const nameNode = node.childForFieldName("name");
    const name2 = nameText(nameNode, this.source);
    const body2 = node.childForFieldName("body");
    const record2 = this.canRecord() && name2 !== void 0;
    if (record2 && name2) {
      this.sink.open({
        name: name2,
        kind: "method",
        hasBody: node.hasError ? void 0 : !!body2,
        range: rangeOf(node),
        signature: this.signatureBeforeBody(node),
        doc: this.doc(node),
        modifiers: this.modifiers(node)
      });
    }
    this.visitChildren(node, body2);
    if (body2) {
      this.functionDepth++;
      this.visit(body2);
      this.functionDepth--;
    }
    if (record2) this.sink.leave();
  }
  visitConstructor(node) {
    const nameNode = node.childForFieldName("name");
    const name2 = nameText(nameNode, this.source) ?? this.lastSegment(this.sink.container);
    const body2 = node.childForFieldName("body");
    const record2 = this.canRecord() && name2 !== void 0;
    if (record2 && name2) {
      this.sink.open({
        name: name2,
        kind: "constructor",
        range: rangeOf(node),
        signature: this.signatureBeforeBody(node),
        doc: this.doc(node),
        modifiers: this.modifiers(node)
      });
    }
    this.visitChildren(node, body2);
    if (body2) {
      this.functionDepth++;
      this.visit(body2);
      this.functionDepth--;
    }
    if (record2) this.sink.leave();
  }
  visitEnumConstant(node) {
    const nameNode = node.childForFieldName("name");
    const name2 = nameText(nameNode, this.source);
    const body2 = childrenByType(node, "class_body")[0];
    const record2 = this.canRecord() && name2 !== void 0;
    if (record2 && name2) {
      this.sink.open({
        name: name2,
        kind: "field",
        range: rangeOf(node),
        signature: name2,
        doc: this.doc(node),
        modifiers: ["static", "final"]
      });
    }
    this.visitChildren(node, body2);
    if (body2) {
      this.anonymousDepth++;
      this.visit(body2);
      this.anonymousDepth--;
    }
    if (record2) this.sink.leave();
  }
  visitMethodInvocation(node) {
    const object = node.childForFieldName("object");
    const nameNode = node.childForFieldName("name");
    const name2 = nameText(nameNode, this.source);
    if (name2 && nameNode) {
      const receiver = object ? firstLine(this.text(object), 80) : "";
      const local = object?.type === "identifier" ? this.scopes.findLast((scope) => scope.has(receiver)) : void 0;
      this.addRef(name2, "call", nameNode, receiver, local?.get(receiver));
    }
    if (object) this.visit(object);
    const typeArguments = node.childForFieldName("type_arguments");
    if (typeArguments) this.visit(typeArguments);
    const args2 = node.childForFieldName("arguments");
    if (args2) this.visit(args2);
  }
  visitObjectCreation(node) {
    const typeNode = node.childForFieldName("type");
    if (typeNode) {
      const info2 = this.typeInfo(typeNode);
      if (info2) this.addRef(info2.name, "new", info2.nameNode, info2.receiver);
      this.visitTypeArguments(typeNode);
    }
    const args2 = node.childForFieldName("arguments");
    if (args2) this.visit(args2);
    const body2 = childrenByType(node, "class_body")[0];
    if (body2) {
      this.anonymousDepth++;
      this.visit(body2);
      this.anonymousDepth--;
    }
  }
  visitExplicitConstructor(node) {
    const constructor = childrenByType(node, "super", "this")[0];
    if (constructor) {
      const name2 = this.text(constructor);
      this.addRef(name2, "call", constructor, name2);
    }
    const args2 = node.childForFieldName("arguments");
    if (args2) this.visit(args2);
  }
  visitHeritage(node, kind) {
    const typeNodes = [];
    const collect = (current) => {
      for (let i2 = 0; i2 < current.namedChildCount; i2++) {
        const child = current.namedChild(i2);
        if (!child) continue;
        if (child.type === "type_list") collect(child);
        else if (HERITAGE_TYPE_NODES.has(child.type)) typeNodes.push(child);
      }
    };
    collect(node);
    for (const typeNode of typeNodes) {
      const info2 = this.typeInfo(typeNode);
      if (info2) this.addRef(info2.name, kind, info2.nameNode, info2.receiver);
      this.visitTypeArguments(typeNode);
    }
  }
  visitScopedType(node) {
    const info2 = this.typeInfo(node);
    if (info2) this.addRef(info2.name, "type", info2.nameNode, info2.receiver);
    this.visitTypeArguments(node);
  }
  visitTypeIdentifier(node) {
    const parent = node.parent;
    if (parent?.type === "type_parameter" || parent?.type === "scoped_type_identifier") return;
    const name2 = this.text(node);
    if (!name2 || name2 === "var") return;
    this.addRef(name2, "type", node);
  }
  /** Visits generic arguments inside a type expression without emitting refs for its qualifier names. */
  visitTypeArguments(node) {
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (!child) continue;
      if (child.type === "type_arguments") this.visit(child);
      else if (child.type === "generic_type" || child.type === "scoped_type_identifier" || child.type === "annotated_type") {
        this.visitTypeArguments(child);
      } else if (child.type === "annotation" || child.type === "marker_annotation") {
        this.visitAnnotation(child);
      }
    }
  }
  /** Last identifier node and textual qualifier of a type expression. */
  typeInfo(node) {
    switch (node.type) {
      case "type_identifier": {
        const name2 = this.text(node);
        if (!name2 || name2 === "var") return void 0;
        return { name: name2, nameNode: node, receiver: "" };
      }
      case "scoped_type_identifier": {
        let last;
        for (let i2 = node.namedChildCount - 1; i2 >= 0; i2--) {
          const child = node.namedChild(i2);
          if (child?.type === "type_identifier") {
            last = child;
            break;
          }
        }
        if (!last) return void 0;
        const name2 = this.text(last);
        const prefix = this.source.slice(node.startIndex, last.startIndex).replace(/\.\s*$/, "").trim();
        return { name: name2, nameNode: last, receiver: prefix ? firstLine(prefix, 80) : "" };
      }
      case "generic_type":
      case "annotated_type": {
        for (let i2 = 0; i2 < node.namedChildCount; i2++) {
          const child = node.namedChild(i2);
          if (!child) continue;
          if (child.type === "type_arguments" || child.type === "annotation" || child.type === "marker_annotation") continue;
          const info2 = this.typeInfo(child);
          if (info2) return info2;
        }
        return void 0;
      }
      default:
        return void 0;
    }
  }
  visitAnnotation(node) {
    const nameNode = node.childForFieldName("name");
    if (nameNode) {
      let simple = nameNode;
      while (simple.type === "scoped_identifier") {
        const inner = simple.childForFieldName("name");
        if (!inner) break;
        simple = inner;
      }
      const name2 = nameText(simple, this.source) ?? this.text(simple);
      if (name2) this.addRef(name2, "annotation", simple);
    }
    const args2 = node.childForFieldName("arguments");
    if (args2) this.visit(args2);
  }
  visitModifiers(node) {
    for (let i2 = 0; i2 < node.childCount; i2++) {
      const child = node.child(i2);
      if (child && (child.type === "annotation" || child.type === "marker_annotation")) this.visitAnnotation(child);
    }
  }
  visitFieldAccess(node) {
    const object = node.childForFieldName("object");
    if (object) this.visit(object);
  }
  visitLambda(node) {
    const parameters = node.childForFieldName("parameters");
    if (parameters) {
      if (parameters.type === "identifier") {
        this.bindLocal(this.text(parameters));
      } else if (parameters.type === "inferred_parameters") {
        for (let i2 = 0; i2 < parameters.namedChildCount; i2++) {
          const child = parameters.namedChild(i2);
          if (child?.type === "identifier") this.bindLocal(this.text(child));
        }
      } else {
        this.visit(parameters);
      }
    }
    const body2 = node.childForFieldName("body");
    if (body2) {
      this.functionDepth++;
      this.visit(body2);
      this.functionDepth--;
    }
  }
  declaredType(node) {
    const type = node && this.typeInfo(node);
    return type && !type.receiver.endsWith("…") ? [type.receiver, type.name].filter(Boolean).join(".") : void 0;
  }
  bindLocal(name2, node) {
    this.localNames.add(name2);
    this.scopes.at(-1)?.set(name2, node ? this.declaredType(node.childForFieldName("type")) ?? "" : "");
  }
  visitLocalVariableDeclaration(node) {
    for (const declarator of childrenByType(node, "variable_declarator")) {
      const name2 = nameText(declarator.childForFieldName("name"), this.source);
      if (name2) this.bindLocal(name2, node);
    }
    this.visitChildren(node);
  }
  visitFormalParameter(node) {
    const name2 = nameText(node.childForFieldName("name"), this.source);
    if (name2) this.bindLocal(name2, node);
    this.visitChildren(node);
  }
  visitSpreadParameter(node) {
    const declarator = childrenByType(node, "variable_declarator")[0];
    const name2 = nameText(declarator?.childForFieldName("name"), this.source);
    if (name2) this.bindLocal(name2);
    this.visitChildren(node);
  }
  visitCatchParameter(node) {
    const name2 = nameText(node.childForFieldName("name"), this.source);
    if (name2) this.bindLocal(name2);
    this.visitChildren(node);
  }
  visitEnhancedFor(node) {
    const name2 = nameText(node.childForFieldName("name"), this.source);
    if (name2) this.bindLocal(name2, node);
    this.visitChildren(node);
  }
  visitResource(node) {
    const name2 = nameText(node.childForFieldName("name"), this.source);
    if (name2) this.bindLocal(name2, node);
    this.visitChildren(node);
  }
  visitInstanceof(node) {
    const name2 = nameText(node.childForFieldName("name"), this.source);
    if (name2) this.localNames.add(name2);
    this.visitChildren(node);
  }
  visitIdentifier(node) {
    if (isFieldOfParent(node, "name") || isFieldOfParent(node, "field") || isFieldOfParent(node, "label") || isFieldOfParent(node, "alias") || node.parent?.type === "element_value_pair" && isFieldOfParent(node, "key")) {
      return;
    }
    this.pendingValueRefs.push({
      name: this.text(node),
      kind: "value",
      range: rangeOf(node),
      receiver: "",
      container: this.sink.container
    });
  }
  visitChildren(node, except) {
    for (let i2 = 0; i2 < node.childCount; i2++) {
      const child = node.child(i2);
      if (child && child.id !== except?.id) this.visit(child);
    }
  }
  canRecord() {
    return this.functionDepth === 0 && this.anonymousDepth === 0;
  }
  text(node) {
    return textOf(this.source, node);
  }
  lastSegment(qualified) {
    if (!qualified) return void 0;
    const dot = qualified.lastIndexOf(".");
    return dot >= 0 ? qualified.slice(dot + 1) : qualified;
  }
  addRef(name2, kind, node, receiver = "", localReceiverType) {
    this.refs.push({ name: name2, kind, range: rangeOf(node), receiver, container: this.sink.container, localReceiverType });
  }
  doc(node) {
    return docCommentAbove(node, this.source);
  }
  modifiers(node) {
    const modifiersNode = childrenByType(node, "modifiers")[0];
    if (!modifiersNode) return [];
    const result = [];
    for (let i2 = 0; i2 < modifiersNode.childCount; i2++) {
      const child = modifiersNode.child(i2);
      if (child && JAVA_MODIFIERS.has(child.type)) result.push(child.type);
    }
    return result;
  }
  /** Declaration text up to the body, i.e. modifiers + name + parameters / type. */
  signatureBeforeBody(node) {
    const body2 = node.childForFieldName("body");
    return firstLine(this.source.slice(node.startIndex, body2 ? body2.startIndex : node.endIndex));
  }
  fieldSignature(node) {
    return firstLine(this.text(node).replace(/;\s*$/, "").trim());
  }
};
var javaExtractor = {
  lang: "java",
  extensions: ["java"],
  grammarFile: "tree-sitter-java.wasm",
  extract: (tree, source) => new JavaExtractor(source).run(tree)
};

// src/extract/languages/kotlin.ts
var NON_VALUE_KINDS2 = /* @__PURE__ */ new Set(["method", "constructor", "property", "field", "variable"]);
var ALLOWED_MODIFIERS = /* @__PURE__ */ new Set(["private", "protected", "public", "abstract", "final"]);
var COMMENT_TYPES2 = /* @__PURE__ */ new Set(["comment", "line_comment", "block_comment", "multiline_comment", "doc_comment"]);
function docSentence(raw) {
  const text = raw.replace(/\/\*\*|\*\//g, "").replace(/^\s*[*/#]+\s?/gm, "").replace(/"""+|'''+/g, "").trim();
  if (!text || /^(eslint-disable|@ts-|noinspection|region|prettier-ignore)/i.test(text)) return void 0;
  const first = text.split(/\n|(?<=[.!?。！？])\s/)[0]?.replace(/\s+/g, " ").trim();
  return first ? firstLine(first, 200) : void 0;
}
var KotlinExtractor = class {
  constructor(source) {
    this.source = source;
  }
  source;
  sink = new SymbolSink();
  refs = [];
  imports = [];
  pendingValueRefs = [];
  importedLocals = /* @__PURE__ */ new Set();
  /** Names bound by parameters or function-local declarations somewhere in the file. */
  localNames = /* @__PURE__ */ new Set();
  /** > 0 inside a function body, initializer or lambda (bindings are not navigable declarations). */
  localScopeDepth = 0;
  /** > 0 inside an object expression / enum entry body (members are not declarations of their own). */
  anonymousDepth = 0;
  packageName = "";
  run(tree) {
    this.visit(tree.rootNode);
    const candidates = new Set(this.importedLocals);
    for (const symbol of this.sink.symbols) {
      if (!NON_VALUE_KINDS2.has(symbol.kind)) candidates.add(symbol.name);
    }
    for (const ref of this.pendingValueRefs) {
      if (candidates.has(ref.name) && !this.localNames.has(ref.name)) this.refs.push(ref);
    }
    this.applyPackage();
    return { lang: "kotlin", package: this.packageName, symbols: this.sink.symbols, refs: this.refs, imports: this.imports };
  }
  /** Prefixes declaration containers and qualified names with the declared package. */
  applyPackage() {
    if (!this.packageName) return;
    const prefix = this.packageName;
    for (const symbol of this.sink.symbols) {
      symbol.container = symbol.container ? `${prefix}.${symbol.container}` : prefix;
      symbol.qualifiedName = `${prefix}.${symbol.qualifiedName}`;
    }
    for (const ref of this.refs) {
      if (ref.container) ref.container = `${prefix}.${ref.container}`;
    }
  }
  visit(node) {
    switch (node.type) {
      case "package_header":
        this.visitPackage(node);
        return;
      case "import_header":
        this.visitImport(node);
        return;
      case "class_declaration":
        return this.visitClassDeclaration(node);
      case "object_declaration":
        return this.visitObjectDeclaration(node);
      case "companion_object":
        return this.visitCompanionObject(node);
      case "object_literal":
        return this.visitObjectLiteral(node);
      case "enum_entry":
        return this.visitEnumEntry(node);
      case "type_alias":
        return this.visitTypeAlias(node);
      case "function_declaration":
        return this.visitFunction(node);
      case "property_declaration":
        return this.visitProperty(node);
      case "secondary_constructor":
        return this.visitSecondaryConstructor(node);
      case "class_parameter":
        return this.visitClassParameter(node, false);
      case "parameter":
        return this.visitParameter(node);
      case "parameter_with_optional_type":
        return this.visitParameterWithOptionalType(node);
      case "lambda_parameters":
        return this.visitLambdaParameters(node);
      case "lambda_literal":
        return this.visitLambdaLiteral(node);
      case "function_body":
        this.localScopeDepth++;
        this.visitChildren(node);
        this.localScopeDepth--;
        return;
      case "anonymous_initializer":
        this.localScopeDepth++;
        this.visitChildren(node);
        this.localScopeDepth--;
        return;
      case "call_expression":
        return this.visitCall(node);
      case "navigation_expression":
        return this.visitNavigation(node);
      case "constructor_invocation":
        return this.visitConstructorInvocation(node);
      case "delegation_specifier":
        return this.visitDelegationSpecifier(node);
      case "constructor_delegation_call":
        return this.visitConstructorDelegationCall(node);
      case "annotation":
        return this.visitAnnotation(node);
      case "modifiers":
        return this.visitModifiers(node);
      case "user_type":
        this.visitUserType(node);
        return;
      case "type_identifier":
        this.visitTypeIdentifier(node);
        return;
      case "type_parameters":
        this.visitTypeParameters(node);
        return;
      case "type_parameter":
        this.visitTypeParameter(node);
        return;
      case "type_constraint":
        this.visitTypeConstraint(node);
        return;
      case "this_expression":
        return;
      case "super_expression":
        this.visitChildren(node);
        return;
      case "simple_identifier":
        this.visitSimpleIdentifier(node);
        return;
      default:
        break;
    }
    this.visitChildren(node);
  }
  visitPackage(node) {
    const identifier = childrenByType(node, "identifier")[0];
    if (identifier) this.packageName = this.text(identifier).trim();
  }
  visitImport(node) {
    const identifier = childrenByType(node, "identifier")[0];
    if (!identifier) return;
    const full = this.text(identifier).trim();
    const wildcard = childrenByType(node, "wildcard_import")[0];
    const aliasNode = childrenByType(node, "import_alias")[0];
    let module2 = full;
    const items = [];
    if (wildcard) {
      items.push("*");
    } else {
      const dot = full.lastIndexOf(".");
      const imported = dot >= 0 ? full.slice(dot + 1) : full;
      module2 = dot >= 0 ? full.slice(0, dot) : "";
      if (imported) items.push(imported);
      let local = imported;
      if (aliasNode) {
        let alias;
        for (let i2 = 0; i2 < aliasNode.childCount; i2++) {
          const child = aliasNode.child(i2);
          if (child?.type === "type_identifier") {
            alias = child;
            break;
          }
        }
        if (alias) local = this.text(alias).trim();
      }
      if (local) this.importedLocals.add(local);
    }
    let endNode = node;
    for (let i2 = node.namedChildCount - 1; i2 >= 0; i2--) {
      const child = node.namedChild(i2);
      if (child && !COMMENT_TYPES2.has(child.type)) {
        endNode = child;
        break;
      }
    }
    this.imports.push({
      module: module2,
      items,
      range: { start: positionOf(node.startPosition), end: positionOf(endNode.endPosition) }
    });
  }
  visitClassDeclaration(node) {
    const nameNode = this.directTypeIdentifier(node);
    const name2 = nameNode ? this.text(nameNode) : void 0;
    const body2 = this.directChildOfType(node, "class_body", "enum_class_body");
    const kind = this.classKind(node);
    const record2 = this.canRecord(node) && name2 !== void 0;
    if (record2 && name2) {
      this.sink.open({
        name: name2,
        kind,
        range: rangeOf(node),
        signature: this.signatureBeforeBody(node, body2),
        doc: this.doc(node),
        modifiers: this.modifiers(node)
      });
    } else if (name2 && this.localScopeDepth > 0 && this.anonymousDepth === 0) {
      this.localNames.add(name2);
    }
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (!child) continue;
      if (child.id === nameNode?.id) continue;
      if (child.type === "primary_constructor") {
        this.visitPrimaryConstructor(child, record2);
        continue;
      }
      this.visit(child);
    }
    if (record2) this.sink.leave();
  }
  visitPrimaryConstructor(node, recordClass) {
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (!child) continue;
      if (child.type === "class_parameter") this.visitClassParameter(child, recordClass);
      else this.visit(child);
    }
  }
  visitClassParameter(node, recordClass) {
    const nameNode = this.directSimpleIdentifier(node);
    const name2 = nameNode ? this.text(nameNode) : void 0;
    if (name2) this.localNames.add(name2);
    const binding = childrenByType(node, "binding_pattern_kind")[0];
    const record2 = recordClass && binding !== void 0 && name2 !== void 0;
    if (record2 && name2) {
      this.sink.open({
        name: name2,
        kind: "property",
        range: rangeOf(node),
        signature: firstLine(this.text(node)),
        doc: this.doc(node),
        modifiers: this.modifiers(node)
      });
    }
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (!child || child.id === nameNode?.id) continue;
      this.visit(child);
    }
    if (record2) this.sink.leave();
  }
  visitObjectDeclaration(node) {
    const nameNode = this.directTypeIdentifier(node);
    const name2 = nameNode ? this.text(nameNode) : void 0;
    const body2 = this.directChildOfType(node, "class_body");
    const record2 = this.canRecord(node) && name2 !== void 0;
    if (record2 && name2) {
      this.sink.open({
        name: name2,
        kind: "object",
        range: rangeOf(node),
        signature: this.signatureBeforeBody(node, body2),
        doc: this.doc(node),
        modifiers: this.modifiers(node)
      });
    } else if (name2 && this.localScopeDepth > 0 && this.anonymousDepth === 0) {
      this.localNames.add(name2);
    }
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (!child || child.id === nameNode?.id) continue;
      this.visit(child);
    }
    if (record2) this.sink.leave();
  }
  visitCompanionObject(node) {
    const nameNode = this.directTypeIdentifier(node);
    const name2 = nameNode ? this.text(nameNode) : "Companion";
    const body2 = this.directChildOfType(node, "class_body");
    const record2 = this.canRecord(node);
    if (record2) {
      this.sink.open({
        name: name2,
        kind: "object",
        range: rangeOf(node),
        signature: this.signatureBeforeBody(node, body2),
        doc: this.doc(node),
        modifiers: this.modifiers(node)
      });
    }
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (!child || child.id === nameNode?.id) continue;
      this.visit(child);
    }
    if (record2) this.sink.leave();
  }
  visitObjectLiteral(node) {
    this.anonymousDepth++;
    this.visitChildren(node);
    this.anonymousDepth--;
  }
  visitEnumEntry(node) {
    const nameNode = this.directSimpleIdentifier(node);
    const name2 = nameNode ? this.text(nameNode) : void 0;
    const body2 = this.directChildOfType(node, "class_body");
    const record2 = this.canRecord(node) && name2 !== void 0;
    if (record2 && name2) {
      this.sink.open({
        name: name2,
        kind: "field",
        range: rangeOf(node),
        signature: name2,
        doc: this.doc(node),
        modifiers: ["static", "final"]
      });
    }
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (!child || child.id === nameNode?.id) continue;
      if (body2 && child.id === body2.id) {
        this.anonymousDepth++;
        this.visit(child);
        this.anonymousDepth--;
      } else {
        this.visit(child);
      }
    }
    if (record2) this.sink.leave();
  }
  visitTypeAlias(node) {
    const nameNode = this.directTypeIdentifier(node);
    const name2 = nameNode ? this.text(nameNode) : void 0;
    const record2 = this.canRecord(node) && name2 !== void 0;
    if (record2 && name2) {
      this.sink.open({
        name: name2,
        kind: "type_alias",
        range: rangeOf(node),
        signature: firstLine(this.text(node)),
        doc: this.doc(node),
        modifiers: this.modifiers(node)
      });
    } else if (name2 && this.localScopeDepth > 0 && this.anonymousDepth === 0) {
      this.localNames.add(name2);
    }
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (!child || child.id === nameNode?.id) continue;
      this.visit(child);
    }
    if (record2) this.sink.leave();
  }
  visitFunction(node) {
    const nameNode = this.directSimpleIdentifier(node);
    const name2 = nameNode ? this.text(nameNode) : void 0;
    const body2 = this.directChildOfType(node, "function_body");
    const record2 = this.canRecord(node) && name2 !== void 0;
    if (record2 && name2) {
      this.sink.open({
        name: name2,
        kind: "function",
        hasBody: node.hasError ? void 0 : !!body2,
        range: rangeOf(node),
        signature: this.signatureBeforeBody(node, body2),
        doc: this.doc(node),
        modifiers: this.modifiers(node)
      });
    } else if (name2 && this.localScopeDepth > 0 && this.anonymousDepth === 0) {
      this.localNames.add(name2);
    }
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (!child || child.id === nameNode?.id) continue;
      this.visit(child);
    }
    if (record2) this.sink.leave();
  }
  visitProperty(node) {
    const binding = childrenByType(node, "binding_pattern_kind")[0];
    const variableDecl = childrenByType(node, "variable_declaration")[0];
    const nameNode = variableDecl ? this.directSimpleIdentifier(variableDecl) : void 0;
    const name2 = nameNode ? this.text(nameNode) : void 0;
    const rawTokens = this.modifierInfo(node).raw;
    const isConstant = rawTokens.includes("const") || binding !== void 0 && this.text(binding).trim() === "val";
    const record2 = this.canRecord(node) && name2 !== void 0;
    if (record2 && name2) {
      this.sink.open({
        name: name2,
        kind: isConstant ? "constant" : "variable",
        range: rangeOf(node),
        signature: this.propertySignature(node, variableDecl),
        doc: this.doc(node),
        modifiers: this.modifiers(node)
      });
    } else if (this.localScopeDepth > 0 && this.anonymousDepth === 0) {
      if (name2) this.localNames.add(name2);
      for (const multi of childrenByType(node, "multi_variable_declaration")) {
        for (const declarator of childrenByType(multi, "variable_declaration")) {
          const bound = this.directSimpleIdentifier(declarator);
          if (bound) this.localNames.add(this.text(bound));
        }
      }
    }
    this.visitChildren(node);
    if (record2) this.sink.leave();
  }
  visitSecondaryConstructor(node) {
    const name2 = this.lastSegment(this.sink.container) ?? "constructor";
    const delegation = childrenByType(node, "constructor_delegation_call")[0];
    const body2 = childrenByType(node, "function_body")[0] ?? (() => {
      for (let i2 = 0; i2 < node.childCount; i2++) {
        const child = node.child(i2);
        if (child?.type === "{") return child;
      }
      return void 0;
    })();
    const endNode = delegation ?? body2;
    const end = endNode ? endNode.startIndex : node.endIndex;
    const record2 = this.canRecord(node);
    if (record2) {
      this.sink.open({
        name: name2,
        kind: "constructor",
        range: rangeOf(node),
        signature: firstLine(this.source.slice(node.startIndex, end).replace(/:\s*$/, "").trim()),
        doc: this.doc(node),
        modifiers: this.modifiers(node)
      });
    }
    this.visitChildren(node);
    if (record2) this.sink.leave();
  }
  visitParameter(node) {
    const nameNode = this.directSimpleIdentifier(node);
    if (nameNode) this.localNames.add(this.text(nameNode));
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (!child || child.id === nameNode?.id) continue;
      this.visit(child);
    }
  }
  visitParameterWithOptionalType(node) {
    const nameNode = this.directSimpleIdentifier(node);
    if (nameNode) this.localNames.add(this.text(nameNode));
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (!child || child.id === nameNode?.id) continue;
      this.visit(child);
    }
  }
  visitLambdaParameters(node) {
    for (const declarator of childrenByType(node, "variable_declaration")) {
      const nameNode = this.directSimpleIdentifier(declarator);
      if (nameNode) this.localNames.add(this.text(nameNode));
    }
    this.visitChildren(node);
  }
  visitLambdaLiteral(node) {
    this.localScopeDepth++;
    this.visitChildren(node);
    this.localScopeDepth--;
  }
  visitCall(node) {
    const callee = node.namedChild(0) ?? null;
    let consumedCallee = false;
    if (callee?.type === "simple_identifier") {
      const name2 = this.text(callee);
      const kind = this.looksLikeType(name2) ? "new" : "call";
      this.addRef(name2, kind, callee, "");
      consumedCallee = true;
    } else if (callee?.type === "navigation_expression") {
      this.visitNavigationCall(callee);
      consumedCallee = true;
    }
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (!child) continue;
      if (consumedCallee && callee && child.id === callee.id) continue;
      this.visit(child);
    }
  }
  /** Handles a member call `receiver.name(...)`, emitting one ref and visiting the receiver. */
  visitNavigationCall(nav) {
    const suffix = nav.namedChildCount > 0 ? nav.namedChild(nav.namedChildCount - 1) : null;
    if (suffix?.type === "navigation_suffix") {
      const nameNode = this.directSimpleIdentifier(suffix);
      const receiverNode = nav.namedChild(0) ?? null;
      if (nameNode) {
        const name2 = this.text(nameNode);
        const receiver = receiverNode ? firstLine(this.text(receiverNode), 80) : "";
        const kind = this.looksLikeType(name2) ? "new" : "call";
        this.addRef(name2, kind, nameNode, receiver);
        if (receiverNode) this.visit(receiverNode);
        for (let i2 = 0; i2 < suffix.namedChildCount; i2++) {
          const child = suffix.namedChild(i2);
          if (!child || child.id === nameNode.id) continue;
          this.visit(child);
        }
        return;
      }
    }
    this.visitNavigation(nav);
  }
  /** Handles a non-call member access; the member name is not a standalone value reference. */
  visitNavigation(node) {
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (!child) continue;
      if (child.type === "navigation_suffix") {
        for (let j = 0; j < child.namedChildCount; j++) {
          const inner = child.namedChild(j);
          if (inner && inner.type !== "simple_identifier") this.visit(inner);
        }
      } else {
        this.visit(child);
      }
    }
  }
  visitConstructorInvocation(node) {
    const typeNode = this.directChildOfType(node, "user_type");
    if (typeNode) {
      const info2 = this.userTypeInfo(typeNode);
      if (info2) this.addRef(info2.name, "new", info2.nameNode, info2.receiver);
    }
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (!child || typeNode && child.id === typeNode.id) continue;
      this.visit(child);
    }
  }
  visitDelegationSpecifier(node) {
    const invocation = childrenByType(node, "constructor_invocation")[0];
    if (invocation) {
      const typeNode2 = this.directChildOfType(invocation, "user_type");
      if (typeNode2) {
        const info2 = this.userTypeInfo(typeNode2);
        if (info2) {
          this.addRef(info2.name, "extends", info2.nameNode, info2.receiver);
          this.addRef(info2.name, "new", info2.nameNode, info2.receiver);
        }
        for (let i2 = 0; i2 < typeNode2.namedChildCount; i2++) {
          const child = typeNode2.namedChild(i2);
          if (child?.type === "type_arguments") this.visit(child);
        }
        for (let i2 = 0; i2 < invocation.namedChildCount; i2++) {
          const child = invocation.namedChild(i2);
          if (!child || child.id === typeNode2.id) continue;
          this.visit(child);
        }
      } else {
        this.visitChildren(invocation);
      }
      return;
    }
    const typeNode = this.directChildOfType(node, "user_type");
    if (typeNode) {
      const info2 = this.userTypeInfo(typeNode);
      if (info2) this.addRef(info2.name, "extends", info2.nameNode, info2.receiver);
      for (let i2 = 0; i2 < typeNode.namedChildCount; i2++) {
        const child = typeNode.namedChild(i2);
        if (child?.type === "type_arguments") this.visit(child);
      }
    }
  }
  visitConstructorDelegationCall(node) {
    const token = childrenByType(node, "super", "this")[0];
    if (token) {
      const name2 = this.text(token);
      this.addRef(name2, "call", token, name2);
    }
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (child) this.visit(child);
    }
  }
  visitAnnotation(node) {
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (!child) continue;
      if (child.type === "constructor_invocation") {
        const typeNode = this.directChildOfType(child, "user_type");
        if (typeNode) this.addAnnotationName(typeNode);
        for (let j = 0; j < child.namedChildCount; j++) {
          const inner = child.namedChild(j);
          if (!inner || typeNode && inner.id === typeNode.id) continue;
          this.visit(inner);
        }
      } else if (child.type === "user_type") {
        this.addAnnotationName(child);
      } else if (child.type !== "use_site_target") {
        this.visit(child);
      }
    }
  }
  addAnnotationName(typeNode) {
    let last;
    for (let i2 = typeNode.childCount - 1; i2 >= 0; i2--) {
      const child = typeNode.child(i2);
      if (child?.type === "type_identifier") {
        last = child;
        break;
      }
    }
    if (!last) return;
    const name2 = this.text(last);
    if (name2) this.addRef(name2, "annotation", last);
  }
  visitModifiers(node) {
    for (let i2 = 0; i2 < node.childCount; i2++) {
      const child = node.child(i2);
      if (child?.type === "annotation") this.visitAnnotation(child);
    }
  }
  visitUserType(node) {
    const info2 = this.userTypeInfo(node);
    if (info2) this.addRef(info2.name, "type", info2.nameNode, info2.receiver);
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (!child || child.type === "type_identifier") continue;
      this.visit(child);
    }
  }
  userTypeInfo(node) {
    let last;
    let segments = 0;
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (child?.type === "type_identifier") {
        segments++;
        last = child;
      }
    }
    if (!last) return void 0;
    const name2 = this.text(last);
    let receiver = "";
    if (segments > 1) {
      const prefix = this.source.slice(node.startIndex, last.startIndex).replace(/[.\s]+$/, "").trim();
      if (prefix) receiver = firstLine(prefix, 80);
    }
    return { name: name2, nameNode: last, receiver };
  }
  visitTypeIdentifier(node) {
    const parent = node.parent?.type;
    if (parent === "user_type" || parent === "type_parameter" || parent === "class_declaration" || parent === "object_declaration" || parent === "companion_object" || parent === "type_alias" || parent === "import_alias" || parent === "this_expression" || parent === "callable_reference" || parent === "type_constraint") {
      return;
    }
    const name2 = this.text(node);
    if (name2) this.addRef(name2, "type", node);
  }
  visitTypeParameters(node) {
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (!child) continue;
      if (child.type === "type_parameter") this.visitTypeParameter(child);
      else this.visit(child);
    }
  }
  visitTypeParameter(node) {
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (!child || child.type === "type_identifier") continue;
      this.visit(child);
    }
  }
  visitTypeConstraint(node) {
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (!child || child.type === "type_identifier") continue;
      this.visit(child);
    }
  }
  visitSimpleIdentifier(node) {
    const parent = node.parent;
    if (parent) {
      switch (parent.type) {
        case "variable_declaration":
        case "function_declaration":
        case "parameter":
        case "parameter_with_optional_type":
        case "class_parameter":
        case "enum_entry":
        case "navigation_suffix":
        case "call_expression":
        case "import_header":
        case "package_header":
        case "modifiers":
          return;
        case "value_argument":
          if (this.isNamedArgumentName(node)) return;
          break;
        default:
          break;
      }
    }
    this.pendingValueRefs.push({
      name: this.text(node),
      kind: "value",
      range: rangeOf(node),
      receiver: "",
      container: this.sink.container
    });
  }
  isNamedArgumentName(node) {
    const parent = node.parent;
    if (!parent || parent.type !== "value_argument") return false;
    if (parent.child(0)?.id !== node.id) return false;
    return parent.child(1)?.type === "=";
  }
  visitChildren(node, except) {
    for (let i2 = 0; i2 < node.childCount; i2++) {
      const child = node.child(i2);
      if (child && child.id !== except?.id) this.visit(child);
    }
  }
  canRecord(node) {
    if (this.localScopeDepth > 0 || this.anonymousDepth > 0) return false;
    const parent = node.parent?.type;
    return parent === "source_file" || parent === "class_body" || parent === "enum_class_body";
  }
  classKind(node) {
    for (let i2 = 0; i2 < node.childCount; i2++) {
      const child = node.child(i2);
      if (child?.type === "interface") return "interface";
      if (child?.type === "enum") return "enum";
    }
    if (this.modifierInfo(node).raw.includes("annotation")) return "annotation";
    return "class";
  }
  directTypeIdentifier(node) {
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (child?.type === "type_identifier") return child;
    }
    return void 0;
  }
  directSimpleIdentifier(node) {
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (child?.type === "simple_identifier") return child;
    }
    return void 0;
  }
  directChildOfType(node, ...types) {
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (child && types.includes(child.type)) return child;
    }
    return void 0;
  }
  text(node) {
    return textOf(this.source, node);
  }
  lastSegment(qualified) {
    if (!qualified) return void 0;
    const dot = qualified.lastIndexOf(".");
    return dot >= 0 ? qualified.slice(dot + 1) : qualified;
  }
  addRef(name2, kind, node, receiver = "") {
    this.refs.push({ name: name2, kind, range: rangeOf(node), receiver, container: this.sink.container });
  }
  doc(node) {
    const direct = docCommentAbove(node, this.source);
    if (direct) return direct;
    const previous = node.previousNamedSibling;
    if (!previous) return void 0;
    let best;
    const walk2 = (current) => {
      if (COMMENT_TYPES2.has(current.type)) {
        if (current.endIndex <= node.startIndex && (!best || current.endIndex > best.endIndex)) best = current;
        return;
      }
      for (let i2 = 0; i2 < current.namedChildCount; i2++) {
        const child = current.namedChild(i2);
        if (child) walk2(child);
      }
    };
    walk2(previous);
    if (!best) return void 0;
    if (this.source.slice(best.endIndex, node.startIndex).trim() !== "") return void 0;
    return docSentence(this.text(best));
  }
  modifierInfo(node) {
    const allowed = [];
    const raw = [];
    const modifiersNode = childrenByType(node, "modifiers")[0];
    if (!modifiersNode) return { allowed, raw };
    const seen = /* @__PURE__ */ new Set();
    for (let i2 = 0; i2 < modifiersNode.childCount; i2++) {
      const child = modifiersNode.child(i2);
      if (!child || child.type === "annotation") continue;
      const token = this.text(child).trim();
      if (!token) continue;
      raw.push(token);
      const mapped = token === "const" ? "final" : token;
      if (ALLOWED_MODIFIERS.has(mapped) && !seen.has(mapped)) {
        seen.add(mapped);
        allowed.push(mapped);
      }
    }
    return { allowed, raw };
  }
  modifiers(node) {
    return this.modifierInfo(node).allowed;
  }
  looksLikeType(name2) {
    const first = name2.charAt(0);
    return first >= "A" && first <= "Z";
  }
  signatureBeforeBody(node, body2) {
    return firstLine(this.source.slice(node.startIndex, body2 ? body2.startIndex : node.endIndex));
  }
  propertySignature(node, variableDecl) {
    if (variableDecl) return firstLine(this.source.slice(node.startIndex, variableDecl.endIndex));
    return firstLine(this.text(node));
  }
};
var kotlinExtractor = {
  lang: "kotlin",
  extensions: ["kt", "kts"],
  grammarFile: "tree-sitter-kotlin.wasm",
  extract: (tree, source) => new KotlinExtractor(source).run(tree)
};

// src/extract/languages/python.ts
var CLASS_CONSTANT = /^[A-Z][A-Z0-9_]*$/;
var MODULE_CONSTANT = /^[A-Z][A-Z0-9_]*$|^[A-Z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+$/;
var pythonExtractor = {
  lang: "python",
  extensions: ["py", "pyi"],
  grammarFile: "tree-sitter-python.wasm",
  extract: (tree, source) => new PyExtractor(source).run(tree)
};
var PyExtractor = class {
  constructor(source) {
    this.source = source;
  }
  source;
  sink = new SymbolSink();
  refs = [];
  imports = [];
  pendingValueRefs = [];
  importedLocals = /* @__PURE__ */ new Set();
  /** Names bound by parameters or function-local declarations somewhere in the file. */
  localNames = /* @__PURE__ */ new Set();
  scopes = ["module"];
  run(tree) {
    this.visit(tree.rootNode);
    const candidates = new Set(this.importedLocals);
    for (const symbol of this.sink.symbols) candidates.add(symbol.name);
    for (const ref of this.pendingValueRefs) {
      if (candidates.has(ref.name) && !this.localNames.has(ref.name)) this.refs.push(ref);
    }
    return { lang: "python", package: "", symbols: this.sink.symbols, refs: this.refs, imports: this.imports };
  }
  visit(node) {
    switch (node.type) {
      case "class_definition":
        return this.visitClass(node);
      case "function_definition":
        return this.visitFunction(node);
      case "decorated_definition":
        return this.visitDecorated(node);
      case "decorator":
        return this.visitDecorator(node);
      case "assignment":
        return this.visitAssignment(node);
      case "augmented_assignment":
        if (this.inFunction()) this.addBoundNames(node.childForFieldName("left"));
        return this.visitChildren(node);
      case "named_expression": {
        if (this.inFunction()) this.addBoundNames(node.childForFieldName("name"));
        return this.visitChildren(node);
      }
      case "for_statement":
      case "for_in_clause":
        if (this.inFunction()) this.addBoundNames(node.childForFieldName("left"));
        return this.visitChildren(node);
      case "as_pattern_target":
        if (this.inFunction()) this.addBoundNames(node);
        return this.visitChildren(node);
      case "global_statement":
      case "nonlocal_statement":
        return;
      case "lambda":
        return this.visitLambda(node);
      case "import_statement":
        return this.visitImportStatement(node);
      case "import_from_statement":
        return this.visitImportFrom(node);
      case "future_import_statement":
        return this.visitFutureImport(node);
      case "call":
        return this.visitCall(node);
      case "type":
        return this.visitType(node);
      case "identifier":
        return this.visitIdentifier(node);
      case "comment":
        return;
      default:
        break;
    }
    this.visitChildren(node);
  }
  visitClass(node) {
    const nameNode = node.childForFieldName("name");
    const body2 = node.childForFieldName("body");
    const superclasses = node.childForFieldName("superclasses");
    const typeParameters = node.childForFieldName("type_parameters");
    const name2 = nameNode ? this.text(nameNode) : void 0;
    if (!name2) {
      this.visitChildren(node);
      return;
    }
    this.sink.open({
      name: name2,
      kind: "class",
      range: rangeOf(node),
      signature: this.signatureBeforeBody(node),
      doc: this.docstring(body2),
      modifiers: []
    });
    if (superclasses) this.visitHeritage(superclasses);
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (!child) continue;
      if (child.id === nameNode?.id || child.id === body2?.id || child.id === superclasses?.id) continue;
      if (child.id === typeParameters?.id) continue;
      this.visit(child);
    }
    this.visitBlock(body2, "class");
    this.sink.leave();
  }
  visitHeritage(superclasses) {
    for (let i2 = 0; i2 < superclasses.namedChildCount; i2++) {
      const base = superclasses.namedChild(i2);
      if (!base || base.type === "keyword_argument") continue;
      this.visitBaseClass(base);
    }
  }
  visitBaseClass(node) {
    let current = node;
    while (current && (current.type === "subscript" || current.type === "parenthesized_expression")) {
      current = current.childForFieldName("value") ?? current.namedChild(0);
    }
    if (!current) return;
    if (current.type === "identifier") {
      this.addRef(this.text(current), "extends", current);
      return;
    }
    if (current.type === "attribute") {
      const attribute = current.childForFieldName("attribute");
      const object = current.childForFieldName("object");
      if (attribute && attribute.type === "identifier") {
        this.addRef(this.text(attribute), "extends", attribute, object ? firstLine(this.text(object), 80) : "");
      }
    }
  }
  visitFunction(node) {
    const nameNode = node.childForFieldName("name");
    const body2 = node.childForFieldName("body");
    const parameters = node.childForFieldName("parameters");
    const returnType = node.childForFieldName("return_type");
    const name2 = nameNode ? this.text(nameNode) : void 0;
    if (name2) {
      this.sink.open({
        name: name2,
        kind: "function",
        range: rangeOf(node),
        signature: this.signatureBeforeBody(node),
        doc: this.docstring(body2),
        modifiers: this.hasAsync(node) ? ["async"] : []
      });
    }
    this.collectParameterNames(parameters);
    if (parameters) this.visit(parameters);
    if (returnType) this.visit(returnType);
    this.visitBlock(body2, "function");
    if (name2) this.sink.leave();
  }
  visitDecorated(node) {
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (child?.type === "decorator") this.visit(child);
    }
    const definition = node.childForFieldName("definition");
    if (definition) this.visit(definition);
  }
  visitDecorator(node) {
    const expression = node.namedChild(0);
    if (expression) this.addAnnotation(expression);
    this.visitChildren(node);
  }
  addAnnotation(expression) {
    let current = expression;
    while (current) {
      if (current.type === "call") {
        current = current.childForFieldName("function");
        continue;
      }
      if (current.type === "attribute") {
        const attribute = current.childForFieldName("attribute");
        const object = current.childForFieldName("object");
        if (attribute && attribute.type === "identifier") {
          this.addRef(this.text(attribute), "annotation", attribute, object ? firstLine(this.text(object), 80) : "");
        }
        return;
      }
      if (current.type === "identifier") {
        this.addRef(this.text(current), "annotation", current);
        return;
      }
      return;
    }
  }
  visitAssignment(node) {
    const left = node.childForFieldName("left");
    const right = node.childForFieldName("right");
    const typeNode = node.childForFieldName("type");
    if (this.inFunction()) {
      this.addBoundNames(left);
      if (left && left.type !== "identifier") this.visit(left);
      if (typeNode) this.visit(typeNode);
      if (right) this.visit(right);
      return;
    }
    if (left && left.type === "identifier") {
      const name2 = this.text(left);
      const isClassScope = this.currentScope() === "class";
      let kind;
      let modifiers;
      if (isClassScope) {
        kind = CLASS_CONSTANT.test(name2) ? "constant" : "field";
        modifiers = ["static"];
      } else if (MODULE_CONSTANT.test(name2)) {
        kind = "constant";
        modifiers = ["final"];
      } else {
        kind = "variable";
        modifiers = [];
      }
      this.sink.add({
        name: name2,
        kind,
        range: rangeOf(node),
        signature: firstLine(this.text(node)),
        modifiers
      });
      if (typeNode) this.visit(typeNode);
      if (right) this.visit(right);
      return;
    }
    if (left) this.visit(left);
    if (typeNode) this.visit(typeNode);
    if (right) this.visit(right);
  }
  visitLambda(node) {
    const parameters = node.childForFieldName("parameters");
    const body2 = node.childForFieldName("body");
    this.collectParameterNames(parameters);
    if (parameters) this.visit(parameters);
    this.visitBlock(body2, "function");
  }
  visitCall(node) {
    const callee = node.childForFieldName("function");
    if (callee) this.visitCallee(callee);
    const argumentsNode = node.childForFieldName("arguments");
    if (argumentsNode) this.visit(argumentsNode);
  }
  visitCallee(callee) {
    if (callee.type === "identifier") {
      const name2 = this.text(callee);
      this.addRef(name2, "call", callee);
      if (/^[A-Z]/.test(name2)) this.addRef(name2, "new", callee);
      return;
    }
    if (callee.type === "attribute") {
      const attribute = callee.childForFieldName("attribute");
      const object = callee.childForFieldName("object");
      if (attribute && attribute.type === "identifier") {
        const name2 = this.text(attribute);
        const receiver = object ? firstLine(this.text(object), 80) : "";
        this.addRef(name2, "call", attribute, receiver);
        if (/^[A-Z]/.test(name2)) this.addRef(name2, "new", attribute, receiver);
        if (object) this.visit(object);
        return;
      }
    }
    this.visit(callee);
  }
  visitType(node) {
    if (node.type === "identifier") {
      this.addRef(this.text(node), "type", node);
      return;
    }
    if (node.type === "attribute") {
      const attribute = node.childForFieldName("attribute");
      const object = node.childForFieldName("object");
      if (attribute && attribute.type === "identifier") {
        this.addRef(this.text(attribute), "type", attribute, object ? firstLine(this.text(object), 80) : "");
      }
      return;
    }
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (child) this.visitType(child);
    }
  }
  visitImportStatement(node) {
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (!child) continue;
      if (child.type === "dotted_name") {
        const module2 = this.text(child);
        this.imports.push({ module: module2, items: ["*"], range: rangeOf(node) });
        const first = child.namedChild(0);
        if (first && first.type === "identifier") this.importedLocals.add(this.text(first));
      } else if (child.type === "aliased_import") {
        const nameNode = child.childForFieldName("name");
        const aliasNode = child.childForFieldName("alias");
        if (!nameNode) continue;
        const module2 = this.text(nameNode);
        this.imports.push({ module: module2, items: ["*"], range: rangeOf(node) });
        const local = aliasNode && aliasNode.type === "identifier" ? this.text(aliasNode) : this.firstDottedSegment(nameNode);
        if (local) this.importedLocals.add(local);
      }
    }
  }
  visitImportFrom(node) {
    const moduleNode = node.childForFieldName("module_name");
    const module2 = moduleNode ? this.text(moduleNode) : "";
    const items = [];
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (!child || child.id === moduleNode?.id) continue;
      if (child.type === "wildcard_import") {
        items.push("*");
      } else if (child.type === "aliased_import") {
        const nameNode = child.childForFieldName("name");
        const aliasNode = child.childForFieldName("alias");
        if (!nameNode) continue;
        const imported = this.text(nameNode);
        items.push(imported);
        this.importedLocals.add(aliasNode && aliasNode.type === "identifier" ? this.text(aliasNode) : imported);
      } else if (child.type === "dotted_name" || child.type === "identifier") {
        const imported = this.text(child);
        items.push(imported);
        this.importedLocals.add(imported);
      }
    }
    this.imports.push({
      module: module2,
      items: items.length > 0 ? [...new Set(items)] : ["*"],
      range: rangeOf(node)
    });
  }
  visitFutureImport(node) {
    const items = [];
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (!child) continue;
      if (child.type === "aliased_import") {
        const nameNode = child.childForFieldName("name");
        const aliasNode = child.childForFieldName("alias");
        if (!nameNode) continue;
        const imported = this.text(nameNode);
        items.push(imported);
        this.importedLocals.add(aliasNode && aliasNode.type === "identifier" ? this.text(aliasNode) : imported);
      } else if (child.type === "dotted_name" || child.type === "identifier") {
        const imported = this.text(child);
        items.push(imported);
        this.importedLocals.add(imported);
      }
    }
    this.imports.push({
      module: "__future__",
      items: items.length > 0 ? [...new Set(items)] : ["*"],
      range: rangeOf(node)
    });
  }
  visitIdentifier(node) {
    if (isFieldOfParent(node, "name") || isFieldOfParent(node, "alias") || isFieldOfParent(node, "attribute") || isFieldOfParent(node, "key") || isFieldOfParent(node, "property") || isFieldOfParent(node, "label")) {
      return;
    }
    this.pendingValueRefs.push({
      name: this.text(node),
      kind: "value",
      range: rangeOf(node),
      receiver: "",
      container: this.sink.container
    });
  }
  visitBlock(body2, scope) {
    if (!body2) return;
    this.scopes.push(scope);
    this.visit(body2);
    this.scopes.pop();
  }
  visitChildren(node, except) {
    for (let i2 = 0; i2 < node.childCount; i2++) {
      const child = node.child(i2);
      if (child && child.id !== except?.id) this.visit(child);
    }
  }
  text(node) {
    return textOf(this.source, node);
  }
  currentScope() {
    return this.scopes.at(-1) ?? "module";
  }
  inFunction() {
    return this.currentScope() === "function";
  }
  firstDottedSegment(node) {
    return this.text(node).split(".")[0] ?? "";
  }
  addBoundNames(node) {
    if (!node) return;
    if (node.type === "identifier") {
      this.localNames.add(this.text(node));
      return;
    }
    if (node.type === "attribute" || node.type === "subscript" || node.type === "call") return;
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (child) this.addBoundNames(child);
    }
  }
  collectParameterNames(parameters) {
    if (!parameters) return;
    for (let i2 = 0; i2 < parameters.namedChildCount; i2++) {
      const parameter = parameters.namedChild(i2);
      if (!parameter) continue;
      for (const nameNode of this.parameterBindingNodes(parameter)) {
        this.localNames.add(this.text(nameNode));
      }
    }
  }
  parameterBindingNodes(parameter) {
    if (parameter.type === "identifier") return [parameter];
    if (parameter.type === "list_splat_pattern" || parameter.type === "dictionary_splat_pattern") {
      return this.childIdentifiers(parameter);
    }
    const nameNode = parameter.childForFieldName("name");
    if (nameNode && nameNode.type === "identifier") return [nameNode];
    if (parameter.type === "typed_parameter") {
      const first = parameter.namedChild(0);
      if (!first) return [];
      if (first.type === "identifier") return [first];
      if (first.type === "list_splat_pattern" || first.type === "dictionary_splat_pattern") {
        return this.childIdentifiers(first);
      }
    }
    return [];
  }
  childIdentifiers(node) {
    const result = [];
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (child?.type === "identifier") result.push(child);
    }
    return result;
  }
  hasAsync(node) {
    for (let i2 = 0; i2 < node.childCount; i2++) {
      if (node.child(i2)?.type === "async") return true;
    }
    return false;
  }
  docstring(body2) {
    if (!body2) return void 0;
    for (let i2 = 0; i2 < body2.namedChildCount; i2++) {
      const statement = body2.namedChild(i2);
      if (!statement) continue;
      if (statement.type === "comment") continue;
      if (statement.type !== "expression_statement") return void 0;
      const inner = statement.namedChild(0);
      if (!inner || inner.type !== "string") return void 0;
      return this.cleanDocstring(this.text(inner));
    }
    return void 0;
  }
  cleanDocstring(raw) {
    const withoutPrefix = raw.replace(/^[a-zA-Z]*/, "");
    const quoteMatch = /^("""|'''|"|')/.exec(withoutPrefix);
    if (!quoteMatch) return void 0;
    const quote = quoteMatch[1] ?? "";
    let content = withoutPrefix.slice(quote.length);
    if (content.endsWith(quote)) content = content.slice(0, -quote.length);
    const paragraph = content.split(/\r?\n\s*\r?\n/)[0] ?? "";
    const flat = paragraph.replace(/\s+/g, " ").trim();
    return flat ? firstLine(flat, 200) : void 0;
  }
  addRef(name2, kind, node, receiver = "") {
    this.refs.push({ name: name2, kind, range: rangeOf(node), receiver, container: this.sink.container });
  }
  /** Declaration text up to the body, dropping the trailing `:`. */
  signatureBeforeBody(node) {
    const body2 = node.childForFieldName("body");
    const raw = this.source.slice(node.startIndex, body2 ? body2.startIndex : node.endIndex);
    return firstLine(raw.replace(/:\s*$/, ""));
  }
};

// src/extract/languages/typescript.ts
var TYPE_DECLARATIONS = /* @__PURE__ */ new Map([
  ["class_declaration", "class"],
  ["abstract_class_declaration", "class"],
  ["interface_declaration", "interface"],
  ["enum_declaration", "enum"],
  ["type_alias_declaration", "type_alias"],
  ["internal_module", "namespace"],
  ["module", "namespace"]
]);
var FUNCTION_VALUES = /* @__PURE__ */ new Set(["arrow_function", "function_expression", "function"]);
var IDENTIFIER = /^(?:[a-z_]*_)?identifier$/;
var NON_VALUE_KINDS3 = /* @__PURE__ */ new Set(["method", "constructor", "property", "field", "variable"]);
var MODIFIER_WORDS = [
  "export",
  "abstract",
  "static",
  "async",
  "public",
  "protected",
  "private",
  "readonly",
  "declare",
  "override",
  "get",
  "set"
];
function createTypescriptExtractor(lang, extensions, grammarFile) {
  return {
    lang,
    extensions,
    grammarFile,
    extract: (tree, source) => new TsExtractor(source, lang).run(tree)
  };
}
var TsExtractor = class {
  constructor(source, lang) {
    this.source = source;
    this.lang = lang;
  }
  source;
  lang;
  sink = new SymbolSink();
  refs = [];
  imports = [];
  pendingValueRefs = [];
  importedLocals = /* @__PURE__ */ new Set();
  /** Names bound by parameters or function-local declarations somewhere in the file. */
  localNames = /* @__PURE__ */ new Set();
  /** > 0 inside a function body, where bindings are not navigable across files. */
  functionDepth = 0;
  /** qualifiedNames of the functions whose bodies are being visited; refs inside belong to the innermost one. */
  refContainers = [];
  run(tree) {
    this.visit(tree.rootNode);
    const candidates = new Set(this.importedLocals);
    for (const symbol of this.sink.symbols) {
      if (!NON_VALUE_KINDS3.has(symbol.kind)) candidates.add(symbol.name);
    }
    for (const ref of this.pendingValueRefs) {
      if (candidates.has(ref.name) && !this.localNames.has(ref.name)) this.refs.push(ref);
    }
    return { lang: this.lang, package: "", symbols: this.sink.symbols, refs: this.refs, imports: this.imports };
  }
  visit(node) {
    switch (node.type) {
      case "class_declaration":
      case "abstract_class_declaration":
      case "interface_declaration":
      case "enum_declaration":
      case "type_alias_declaration":
      case "internal_module":
      case "module":
        return this.visitTypeDeclaration(node);
      case "function_declaration":
      case "generator_function_declaration":
        return this.visitFunction(node);
      case "method_definition":
      case "abstract_method_signature":
      case "method_signature":
        return this.visitMethod(node);
      case "function_signature":
        return this.visitFunction(node);
      case "public_field_definition":
        return this.visitField(node);
      case "lexical_declaration":
      case "variable_declaration":
        return this.visitLexicalDeclaration(node);
      case "import_statement":
        this.visitImport(node);
        return;
      case "export_statement":
        if (!this.visitImport(node)) this.visitChildren(node);
        return;
      case "call_expression":
        return this.visitCall(node);
      case "new_expression": {
        const constructor = node.childForFieldName("constructor");
        if (constructor) this.visitCallee(constructor, "new");
        const argumentsNode = node.childForFieldName("arguments");
        if (argumentsNode) this.visit(argumentsNode);
        return;
      }
      case "extends_clause":
      case "implements_clause":
        return this.visitHeritage(node);
      case "decorator": {
        for (const identifier of childrenByType(node, "identifier")) {
          this.addRef(this.text(identifier), "annotation", identifier);
        }
        return this.visitChildren(node);
      }
      case "type_identifier": {
        const parent = node.parent;
        if (parent && isFieldOfParent(node, "name") && (TYPE_DECLARATIONS.has(parent.type) || parent.type === "type_parameter")) {
          return;
        }
        this.addRef(this.text(node), "type", node);
        return;
      }
      case "nested_type_identifier": {
        const name2 = node.childForFieldName("name");
        const module2 = node.childForFieldName("module");
        if (name2) this.addRef(this.text(name2), "type", name2, module2 ? firstLine(this.text(module2), 80) : "");
        return;
      }
      case "identifier":
      case "shorthand_property_identifier":
        return this.visitIdentifier(node);
      case "arrow_function":
      case "function_expression":
      case "function":
        return this.visitFunctionRest(node, void 0);
      default:
        break;
    }
    this.visitChildren(node);
  }
  visitTypeDeclaration(node) {
    const name2 = nameText(node.childForFieldName("name"), this.source);
    const kind = TYPE_DECLARATIONS.get(node.type);
    if (!name2 || !kind) return this.visitChildren(node);
    this.sink.open({
      name: name2,
      kind,
      range: rangeOf(node),
      signature: this.signatureBeforeBody(node),
      doc: this.doc(node),
      modifiers: this.modifiers(node)
    });
    const body2 = node.childForFieldName("body");
    this.visitChildren(node, body2);
    if (body2) {
      if (kind === "enum") this.visitEnumBody(body2);
      this.visit(body2);
    }
    this.sink.leave();
  }
  visitEnumBody(body2) {
    for (let i2 = 0; i2 < body2.namedChildCount; i2++) {
      const member = body2.namedChild(i2);
      const name2 = nameText(member?.childForFieldName("name") ?? member, this.source);
      if (member && name2) this.sink.add({ name: name2, kind: "field", range: rangeOf(member), signature: name2, modifiers: ["static", "final"] });
    }
  }
  visitFunction(node) {
    const name2 = nameText(node.childForFieldName("name"), this.source);
    if (name2) {
      this.sink.add({
        name: name2,
        kind: "function",
        hasBody: node.hasError ? void 0 : !!node.childForFieldName("body"),
        range: rangeOf(node),
        signature: this.signatureBeforeBody(node),
        doc: this.doc(node),
        modifiers: this.modifiers(node)
      });
    }
    this.visitFunctionRest(node, name2 ? this.childQualifiedName(name2) : void 0);
  }
  visitMethod(node) {
    const name2 = nameText(node.childForFieldName("name"), this.source);
    const modifiers = this.modifiers(node);
    const isAccessor = modifiers.includes("get") || modifiers.includes("set");
    if (name2 && node.parent?.type !== "object") {
      this.sink.add({
        name: name2,
        kind: name2 === "constructor" ? "constructor" : isAccessor ? "property" : "method",
        hasBody: node.hasError || isAccessor ? void 0 : !!node.childForFieldName("body"),
        range: rangeOf(node),
        signature: this.signatureBeforeBody(node),
        doc: this.doc(node),
        modifiers: modifiers.filter((modifier) => modifier !== "get" && modifier !== "set")
      });
    }
    this.visitFunctionRest(node, name2 ? this.childQualifiedName(name2) : void 0);
  }
  visitField(node) {
    const name2 = nameText(node.childForFieldName("name"), this.source);
    if (name2) {
      this.sink.add({
        name: name2,
        kind: "property",
        range: rangeOf(node),
        signature: firstLine(this.text(node)),
        doc: this.doc(node),
        modifiers: this.modifiers(node)
      });
    }
    this.visitChildren(node, node.childForFieldName("value"));
    const value = node.childForFieldName("value");
    if (value) this.visitFunctionValue(value, name2 ? this.childQualifiedName(name2) : void 0);
  }
  /** Visits an initializer; arrow functions and function expressions take the declarer's name as their ref container. */
  visitFunctionValue(value, container) {
    if (container && (value.type === "arrow_function" || value.type === "function_expression" || value.type === "function")) {
      this.visitFunctionRest(value, container);
      return;
    }
    this.visit(value);
  }
  visitLexicalDeclaration(node) {
    const keyword = node.childForFieldName("kind")?.text ?? "";
    for (const declarator of childrenByType(node, "variable_declarator")) {
      const value = declarator.childForFieldName("value");
      const kind = value && FUNCTION_VALUES.has(value.type) ? "function" : keyword === "const" ? "constant" : "variable";
      const bound = this.boundNames(declarator).map((nameNode) => nameText(nameNode, this.source)).filter((name2) => Boolean(name2));
      if (this.functionDepth === 0) {
        for (const name2 of bound) {
          this.sink.add({
            name: name2,
            kind,
            range: rangeOf(declarator),
            signature: firstLine(this.text(declarator)),
            doc: this.doc(node),
            modifiers: keyword === "const" ? ["final"] : []
          });
        }
      } else {
        for (const name2 of bound) this.localNames.add(name2);
      }
      const type = declarator.childForFieldName("type");
      if (type) this.visit(type);
      if (value) this.visitFunctionValue(value, bound.length === 1 ? this.childQualifiedName(bound[0]) : void 0);
    }
  }
  boundNames(declarator) {
    const nameNode = declarator.childForFieldName("name");
    if (!nameNode) return [];
    if (IDENTIFIER.test(nameNode.type)) return [nameNode];
    return descendantsByType(nameNode, "identifier", "shorthand_property_identifier");
  }
  /** Visits parameters and return type in the enclosing scope, then the body as a function scope named by `container`. */
  visitFunctionRest(node, container) {
    const body2 = node.childForFieldName("body");
    const parameters = node.childForFieldName("parameters");
    if (parameters) {
      for (const parameter of descendantsByType(parameters, "required_parameter", "optional_parameter", "rest_pattern")) {
        const pattern = parameter.childForFieldName("pattern");
        if (!pattern) continue;
        const names = IDENTIFIER.test(pattern.type) ? [pattern] : descendantsByType(pattern, "identifier", "shorthand_property_identifier");
        for (const nameNode of names) this.localNames.add(this.text(nameNode));
      }
    }
    this.visitChildren(node, body2);
    if (!body2) return;
    this.functionDepth++;
    if (container) this.refContainers.push(container);
    this.visit(body2);
    if (container) this.refContainers.pop();
    this.functionDepth--;
  }
  visitCall(node) {
    const callee = node.childForFieldName("function");
    if (callee) this.visitCallee(callee, "call");
    const argumentsNode = node.childForFieldName("arguments");
    if (argumentsNode) this.visit(argumentsNode);
  }
  visitCallee(callee, kind) {
    if (callee.type === "member_expression") {
      const object = callee.childForFieldName("object");
      const property = callee.childForFieldName("property");
      const name3 = this.refName(property);
      if (name3 && property) {
        const receiver = object?.type === "super" ? "super" : object ? firstLine(this.text(object), 80) : "";
        this.addRef(name3, kind, property, receiver);
      } else if (property) {
        this.visit(property);
      }
      if (object && object.type === "identifier") this.visitIdentifier(object);
      else if (object && object.type !== "super" && object.type !== "this") this.visit(object);
      return;
    }
    const name2 = this.refName(callee);
    if (name2) {
      this.addRef(name2, kind, callee);
      return;
    }
    this.visit(callee);
  }
  /** Handles `import ... from`, `export ... from` and side-effect imports. Returns false for plain exports. */
  visitImport(node) {
    const sourceNode = node.childForFieldName("source");
    if (!sourceNode) return false;
    const items = [];
    if (node.type === "import_statement") {
      const clause = childrenByType(node, "import_clause")[0];
      if (clause) {
        for (const identifier of childrenByType(clause, "identifier")) {
          items.push(this.text(identifier));
          this.importedLocals.add(this.text(identifier));
        }
        for (const specifier of descendantsByType(clause, "import_specifier")) {
          const imported = nameText(specifier.childForFieldName("name"), this.source);
          const alias = specifier.childForFieldName("alias");
          if (!imported) continue;
          items.push(imported);
          this.importedLocals.add(alias ? this.text(alias) : imported);
        }
        for (const namespaceImport of descendantsByType(clause, "namespace_import")) {
          const alias = namespaceImport.childForFieldName("alias") ?? childrenByType(namespaceImport, "identifier")[0];
          items.push("*");
          if (alias) this.importedLocals.add(this.text(alias));
        }
      } else {
        items.push("*");
      }
    } else {
      for (const specifier of descendantsByType(node, "export_specifier")) {
        const name2 = nameText(specifier.childForFieldName("name"), this.source);
        if (name2) items.push(name2);
      }
      if (items.length === 0) items.push("*");
    }
    this.imports.push({
      module: unquote(this.text(sourceNode)),
      items: [...new Set(items)],
      range: rangeOf(node)
    });
    return true;
  }
  visitHeritage(node) {
    const kind = node.type === "extends_clause" ? "extends" : "implements";
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (!child) continue;
      const nameNode = child.type === "generic_type" ? child.childForFieldName("name") : child.type === "nested_type_identifier" ? child.childForFieldName("name") : child;
      const module2 = child.type === "nested_type_identifier" ? child.childForFieldName("module") : void 0;
      if (nameNode && this.refName(nameNode)) {
        this.addRef(this.text(nameNode), kind, nameNode, module2 ? firstLine(this.text(module2), 80) : "");
      }
    }
  }
  visitIdentifier(node) {
    if (isFieldOfParent(node, "name") || isFieldOfParent(node, "alias") || isFieldOfParent(node, "property") || isFieldOfParent(node, "label")) {
      return;
    }
    this.pendingValueRefs.push({
      name: this.text(node),
      kind: "value",
      range: rangeOf(node),
      receiver: "",
      container: this.refContainer()
    });
  }
  visitChildren(node, except) {
    for (let i2 = 0; i2 < node.childCount; i2++) {
      const child = node.child(i2);
      if (child && child.id !== except?.id) this.visit(child);
    }
  }
  text(node) {
    return textOf(this.source, node);
  }
  refName(node) {
    return node && IDENTIFIER.test(node.type) ? this.text(node).replace(/^#/, "") : void 0;
  }
  addRef(name2, kind, node, receiver = "") {
    this.refs.push({ name: name2, kind, range: rangeOf(node), receiver, container: this.refContainer() });
  }
  /** The innermost declaration a reference sits in: a function body when inside one, else the enclosing type. */
  refContainer() {
    return this.refContainers.at(-1) ?? this.sink.container;
  }
  /** Qualified name a function would have at the current position (`Foo.run`, or `run`). */
  childQualifiedName(name2) {
    const container = this.sink.container;
    return container ? `${container}.${name2}` : name2;
  }
  /** Doc comment above `node`, looking above the wrapping `export` statement when there is one. */
  doc(node) {
    const parent = node.parent;
    const wrapped = parent?.type === "export_statement" && parent.childForFieldName("declaration")?.id === node.id;
    return docCommentAbove(wrapped ? parent : node, this.source);
  }
  modifiers(node) {
    const name2 = node.childForFieldName("name");
    const head = this.source.slice(node.startIndex, name2?.startIndex ?? node.endIndex);
    const found = /* @__PURE__ */ new Set();
    for (const modifier of MODIFIER_WORDS) {
      if (new RegExp(`(^|[^\\w$])${modifier}(?![\\w$])`).test(head)) found.add(modifier);
    }
    const parent = node.parent;
    if (parent?.type === "export_statement" && parent.childForFieldName("declaration")?.id === node.id) {
      found.add("export");
    }
    return [...found];
  }
  /** Declaration text up to the body, i.e. modifiers + name + parameters / type. */
  signatureBeforeBody(node) {
    const body2 = node.childForFieldName("body");
    return firstLine(this.source.slice(node.startIndex, body2 ? body2.startIndex : node.endIndex));
  }
};
var typescriptExtractor = createTypescriptExtractor(
  "typescript",
  ["ts", "mts", "cts", "js", "mjs", "cjs"],
  "tree-sitter-typescript.wasm"
);
var tsxExtractor = createTypescriptExtractor("tsx", ["tsx", "jsx"], "tree-sitter-tsx.wasm");

// src/extract/languages/vue.ts
var TS_GRAMMAR = "tree-sitter-typescript.wasm";
var TSX_GRAMMAR = "tree-sitter-tsx.wasm";
function readTagName(source, start2) {
  let i2 = start2;
  while (i2 < source.length && /[A-Za-z0-9_:.-]/.test(source[i2])) i2++;
  return i2;
}
function parseTag(source, lt, limit) {
  let i2 = lt + 1;
  if (i2 >= limit || !/[A-Za-z]/.test(source[i2])) return void 0;
  const nameStart = i2;
  i2 = readTagName(source, i2);
  if (i2 >= limit) return void 0;
  const name2 = source.slice(nameStart, i2);
  const attrs = [];
  while (i2 < limit) {
    while (i2 < limit && /\s/.test(source[i2])) i2++;
    if (i2 >= limit) return void 0;
    if (source[i2] === ">") return { name: name2, nameStart, end: i2 + 1, selfClosing: false, attrs };
    if (source[i2] === "/" && source[i2 + 1] === ">") return { name: name2, nameStart, end: i2 + 2, selfClosing: true, attrs };
    const attrStart = i2;
    while (i2 < limit && !/[\s=>]/.test(source[i2])) {
      if (source[i2] === "/" && source[i2 + 1] === ">") break;
      i2++;
    }
    if (i2 === attrStart) {
      i2++;
      continue;
    }
    const attrName = source.slice(attrStart, i2);
    let j = i2;
    while (j < limit && /\s/.test(source[j])) j++;
    if (source[j] === "=") {
      j++;
      while (j < limit && /\s/.test(source[j])) j++;
      if (source[j] === '"' || source[j] === "'") {
        const quote = source[j];
        const valueStart = j + 1;
        const close = source.indexOf(quote, valueStart);
        if (close < 0 || close >= limit) {
          attrs.push({ name: attrName, nameStart: attrStart, value: source.slice(valueStart, limit), valueStart });
          return void 0;
        }
        attrs.push({ name: attrName, nameStart: attrStart, value: source.slice(valueStart, close), valueStart });
        i2 = close + 1;
      } else {
        const valueStart = j;
        while (j < limit && !/[\s>]/.test(source[j])) {
          if (source[j] === "/" && source[j + 1] === ">") break;
          j++;
        }
        attrs.push({ name: attrName, nameStart: attrStart, value: source.slice(valueStart, j), valueStart });
        i2 = j;
      }
    } else {
      attrs.push({ name: attrName, nameStart: attrStart });
    }
  }
  return void 0;
}
function findClosingTag(source, from, tag) {
  let pos = from;
  while (pos < source.length) {
    const lt = source.indexOf("</", pos);
    if (lt < 0) break;
    const nameEnd = readTagName(source, lt + 2);
    if (source.slice(lt + 2, nameEnd).toLowerCase() === tag && (nameEnd >= source.length || /[\s>]/.test(source[nameEnd]))) {
      const gt = source.indexOf(">", nameEnd);
      if (gt >= 0) return { contentEnd: lt, tagEnd: gt + 1 };
      break;
    }
    pos = lt + 2;
  }
  return { contentEnd: source.length, tagEnd: source.length };
}
function findTemplateClose(source, from) {
  let depth = 1;
  let i2 = from;
  while (i2 < source.length) {
    const lt = source.indexOf("<", i2);
    if (lt < 0) break;
    if (source.startsWith("<!--", lt)) {
      const end = source.indexOf("-->", lt + 4);
      i2 = end < 0 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith("<![CDATA[", lt)) {
      const end = source.indexOf("]]>", lt + 9);
      i2 = end < 0 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith("<!", lt) || source.startsWith("<?", lt)) {
      const gt = source.indexOf(">", lt + 2);
      i2 = gt < 0 ? source.length : gt + 1;
      continue;
    }
    if (source.startsWith("</", lt)) {
      const nameEnd = readTagName(source, lt + 2);
      const name2 = source.slice(lt + 2, nameEnd).toLowerCase();
      const gt = source.indexOf(">", nameEnd);
      if (gt < 0) break;
      if (name2 === "template") {
        depth--;
        if (depth === 0) return { contentEnd: lt, tagEnd: gt + 1 };
      }
      i2 = gt + 1;
      continue;
    }
    const tag = parseTag(source, lt, source.length);
    if (!tag) {
      i2 = lt + 1;
      continue;
    }
    if (tag.name.toLowerCase() === "template" && !tag.selfClosing) depth++;
    i2 = tag.end;
  }
  return { contentEnd: source.length, tagEnd: source.length };
}
function parseSfc(source) {
  const blocks = [];
  let i2 = 0;
  while (i2 < source.length) {
    const lt = source.indexOf("<", i2);
    if (lt < 0) break;
    if (source.startsWith("<!--", lt)) {
      const end = source.indexOf("-->", lt + 4);
      i2 = end < 0 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith("<!", lt) || source.startsWith("<?", lt)) {
      const gt = source.indexOf(">", lt + 2);
      i2 = gt < 0 ? source.length : gt + 1;
      continue;
    }
    if (source.startsWith("</", lt)) {
      const gt = source.indexOf(">", lt + 2);
      i2 = gt < 0 ? source.length : gt + 1;
      continue;
    }
    const tag = parseTag(source, lt, source.length);
    if (!tag) {
      i2 = lt + 1;
      continue;
    }
    const name2 = tag.name.toLowerCase();
    if (tag.selfClosing) {
      blocks.push({ tag: name2, attrs: tag.attrs, tagStart: lt, contentStart: tag.end, contentEnd: tag.end, tagEnd: tag.end, selfClosing: true });
      i2 = tag.end;
      continue;
    }
    const close = name2 === "template" ? findTemplateClose(source, tag.end) : findClosingTag(source, tag.end, name2);
    blocks.push({ tag: name2, attrs: tag.attrs, tagStart: lt, contentStart: tag.end, contentEnd: close.contentEnd, tagEnd: close.tagEnd, selfClosing: false });
    i2 = close.tagEnd;
  }
  const scripts = blocks.filter((block) => block.tag === "script" && !block.selfClosing);
  const template = blocks.find((block) => block.tag === "template" && !block.selfClosing);
  return { scripts, template };
}
function attrValue(block, name2) {
  const attr = block.attrs.find((candidate) => candidate.name.toLowerCase() === name2);
  return attr?.value;
}
function scriptUsesTsx(sfc) {
  return sfc.scripts.some((block) => {
    const lang = (attrValue(block, "lang") ?? "").toLowerCase();
    return lang === "tsx" || lang === "jsx";
  });
}
var maskOutside = (text) => text.replace(/[^\n]/g, " ");
function maskScripts(source, scripts) {
  const parts2 = [];
  let cursor = 0;
  for (const block of scripts) {
    if (block.contentStart < cursor) continue;
    parts2.push(maskOutside(source.slice(cursor, block.contentStart)));
    parts2.push(source.slice(block.contentStart, block.contentEnd));
    cursor = block.contentEnd;
  }
  parts2.push(maskOutside(source.slice(cursor)));
  return parts2.join("");
}
var FUNCTION_LIKE = /* @__PURE__ */ new Set(["method_definition", "arrow_function", "function_expression", "function", "function_declaration", "generator_function"]);
var FUNCTION_VALUES2 = /* @__PURE__ */ new Set(["arrow_function", "function_expression", "function", "method_definition"]);
function keyName(node, source) {
  if (!node) return void 0;
  if (node.type === "property_identifier" || node.type === "identifier" || node.type === "shorthand_property_identifier" || node.type === "private_property_identifier") {
    return source.slice(node.startIndex, node.endIndex);
  }
  if (node.type === "string") return stringValue(node, source);
  if (node.type === "number") return source.slice(node.startIndex, node.endIndex);
  return void 0;
}
function stringValue(node, source) {
  if (!node || node.type !== "string") return void 0;
  const raw = source.slice(node.startIndex, node.endIndex);
  if (!/^["']/.test(raw)) return void 0;
  const fragment = node.namedChild(0);
  if (fragment?.type === "string_fragment") return source.slice(fragment.startIndex, fragment.endIndex);
  return unquote(raw);
}
function objectMembers(object, source) {
  const members = [];
  for (let i2 = 0; i2 < object.namedChildCount; i2++) {
    const child = object.namedChild(i2);
    if (!child) continue;
    if (child.type === "pair") {
      const key = child.childForFieldName("key");
      const value = child.childForFieldName("value");
      const name2 = keyName(key, source);
      if (name2 && value) members.push({ name: name2, keyNode: key ?? child, memberNode: child, valueNode: value, isMethod: false });
    } else if (child.type === "method_definition") {
      const nameNode = child.childForFieldName("name");
      const name2 = keyName(nameNode, source);
      if (name2) members.push({ name: name2, keyNode: nameNode ?? child, memberNode: child, valueNode: child, isMethod: true });
    } else if (child.type === "shorthand_property_identifier") {
      const name2 = source.slice(child.startIndex, child.endIndex);
      members.push({ name: name2, keyNode: child, memberNode: child, valueNode: child, isMethod: false });
    }
  }
  return members;
}
function unwrapParens(node) {
  let current = node;
  while (current.type === "parenthesized_expression") {
    const inner = current.namedChild(0);
    if (!inner) break;
    current = inner;
  }
  return current;
}
function functionBodyOf(node) {
  if (!node || !FUNCTION_LIKE.has(node.type)) return void 0;
  return node.childForFieldName("body") ?? void 0;
}
function memberSignature(member, source) {
  const body2 = functionBodyOf(member.valueNode);
  const end = body2?.startIndex ?? member.memberNode.endIndex;
  return firstLine(source.slice(member.memberNode.startIndex, end));
}
function defaultExportValue(root) {
  for (let i2 = 0; i2 < root.namedChildCount; i2++) {
    const child = root.namedChild(i2);
    if (child?.type === "export_statement") {
      const value = child.childForFieldName("value");
      if (value) return value;
    }
  }
  return void 0;
}
function optionsObjectOf(value, source) {
  const inner = unwrapParens(value);
  if (inner.type === "object") return inner;
  if (inner.type === "as_expression" || inner.type === "satisfies_expression") {
    const expression = inner.childForFieldName("expression") ?? inner.namedChild(0);
    return expression && expression.id !== inner.id ? optionsObjectOf(expression, source) : void 0;
  }
  if (inner.type === "call_expression") {
    const callee = inner.childForFieldName("function");
    const name2 = callee ? source.slice(callee.startIndex, callee.endIndex).trim() : "";
    if (!/(?:^|\.)(defineComponent|extend)$/.test(name2)) return void 0;
    const args2 = inner.childForFieldName("arguments");
    if (!args2) return void 0;
    for (let i2 = 0; i2 < args2.namedChildCount; i2++) {
      const arg = args2.namedChild(i2);
      if (!arg) continue;
      const unwrapped = unwrapParens(arg);
      if (unwrapped.type === "object") return unwrapped;
    }
  }
  return void 0;
}
function returnedObjects(fn) {
  const body2 = functionBodyOf(fn);
  if (!body2) return [];
  const direct = unwrapParens(body2);
  if (direct.type === "object") return [direct];
  if (body2.type !== "statement_block") return [];
  const objects = [];
  const visit = (node) => {
    if (node.type === "return_statement") {
      const arg = node.namedChild(0);
      if (arg) {
        const unwrapped = unwrapParens(arg);
        if (unwrapped.type === "object") objects.push(unwrapped);
      }
      return;
    }
    if (FUNCTION_LIKE.has(node.type)) return;
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (child) visit(child);
    }
  };
  visit(body2);
  return objects;
}
function returnedDecls(fn, source) {
  const decls = [];
  for (const object of returnedObjects(fn)) {
    for (const member of objectMembers(object, source)) {
      const isFunction = member.isMethod || member.valueNode !== void 0 && FUNCTION_VALUES2.has(member.valueNode.type);
      decls.push({
        name: member.name,
        kind: isFunction ? "method" : "property",
        range: rangeOf(member.memberNode),
        signature: memberSignature(member, source),
        doc: docCommentAbove(member.memberNode, source)
      });
    }
  }
  return decls;
}
function collectOptions(root, source) {
  const result = { members: [] };
  const exported = defaultExportValue(root);
  if (!exported) return result;
  const object = optionsObjectOf(exported, source);
  if (!object) return result;
  for (const entry of objectMembers(object, source)) {
    switch (entry.name) {
      case "name": {
        const name2 = stringValue(entry.valueNode, source);
        if (name2) result.name = name2;
        break;
      }
      case "methods": {
        const obj = entry.valueNode ? unwrapParens(entry.valueNode) : void 0;
        if (obj?.type !== "object") break;
        for (const member of objectMembers(obj, source)) {
          result.members.push({
            name: member.name,
            kind: "method",
            range: rangeOf(member.memberNode),
            signature: memberSignature(member, source),
            doc: docCommentAbove(member.memberNode, source)
          });
        }
        break;
      }
      case "computed": {
        const obj = entry.valueNode ? unwrapParens(entry.valueNode) : void 0;
        if (obj?.type !== "object") break;
        for (const member of objectMembers(obj, source)) {
          result.members.push({
            name: member.name,
            kind: "property",
            range: rangeOf(member.memberNode),
            signature: memberSignature(member, source),
            doc: docCommentAbove(member.memberNode, source)
          });
        }
        break;
      }
      case "props": {
        const value = entry.valueNode ? unwrapParens(entry.valueNode) : void 0;
        if (!value) break;
        if (value.type === "array") {
          for (let i2 = 0; i2 < value.namedChildCount; i2++) {
            const item = value.namedChild(i2);
            if (item?.type !== "string") continue;
            const name2 = stringValue(item, source);
            if (name2) {
              result.members.push({
                name: name2,
                kind: "property",
                range: rangeOf(item),
                signature: firstLine(source.slice(item.startIndex, item.endIndex))
              });
            }
          }
        } else if (value.type === "object") {
          for (const member of objectMembers(value, source)) {
            result.members.push({
              name: member.name,
              kind: "property",
              range: rangeOf(member.memberNode),
              signature: memberSignature(member, source),
              doc: docCommentAbove(member.memberNode, source)
            });
          }
        }
        break;
      }
      case "data":
      case "setup": {
        if (entry.valueNode) result.members.push(...returnedDecls(entry.valueNode, source));
        break;
      }
      default:
        break;
    }
  }
  return result;
}
function collectMacros(root, source) {
  const result = { props: [] };
  const seen = /* @__PURE__ */ new Set();
  const localTypes = /* @__PURE__ */ new Map();
  const visitTypes = (node) => {
    if (node.type === "interface_declaration" || node.type === "type_alias_declaration") {
      const nameNode = node.childForFieldName("name");
      const container = node.type === "interface_declaration" ? node.childForFieldName("body") : node.childForFieldName("value");
      const name2 = nameNode ? source.slice(nameNode.startIndex, nameNode.endIndex) : "";
      if (name2 && container && (container.type === "interface_body" || container.type === "object_type")) {
        const members = [];
        for (let i2 = 0; i2 < container.namedChildCount; i2++) {
          const member = container.namedChild(i2);
          if (member?.type === "property_signature") members.push(member);
        }
        localTypes.set(name2, members);
      }
    }
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (child) visitTypes(child);
    }
  };
  visitTypes(root);
  const visit = (node) => {
    if (node.type === "call_expression") {
      const callee = node.childForFieldName("function");
      const calleeName = callee ? source.slice(callee.startIndex, callee.endIndex).trim() : "";
      const last = calleeName.split(".").at(-1) ?? "";
      if (last === "defineProps") collectDefineProps(node, source, result.props, seen, localTypes);
      else if (last === "defineOptions") collectDefineOptions(node, source, result);
    }
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (child) visit(child);
    }
  };
  visit(root);
  return result;
}
function collectDefineProps(call, source, props, seen, localTypes) {
  const add2 = (name2, node, signature) => {
    if (!name2 || seen.has(name2)) return;
    seen.add(name2);
    props.push({
      name: name2,
      kind: "property",
      range: rangeOf(node),
      signature: signature ?? firstLine(source.slice(node.startIndex, node.endIndex))
    });
  };
  const addObjectType = (type) => {
    for (let j = 0; j < type.namedChildCount; j++) {
      const member = type.namedChild(j);
      if (member?.type !== "property_signature") continue;
      add2(keyName(member.childForFieldName("name"), source), member, firstLine(source.slice(member.startIndex, member.endIndex)));
    }
  };
  const typeArgs = call.childForFieldName("type_arguments");
  if (typeArgs) {
    for (let i2 = 0; i2 < typeArgs.namedChildCount; i2++) {
      const type = typeArgs.namedChild(i2);
      if (!type) continue;
      if (type.type === "object_type") {
        addObjectType(type);
        continue;
      }
      const reference = type.type === "generic_type" ? type.childForFieldName("name") : type;
      if (reference?.type === "type_identifier") {
        const name2 = source.slice(reference.startIndex, reference.endIndex);
        for (const member of localTypes.get(name2) ?? []) {
          add2(keyName(member.childForFieldName("name"), source), member, firstLine(source.slice(member.startIndex, member.endIndex)));
        }
      }
    }
  }
  const args2 = call.childForFieldName("arguments");
  if (args2) {
    for (let i2 = 0; i2 < args2.namedChildCount; i2++) {
      const arg = args2.namedChild(i2);
      if (!arg) continue;
      if (arg.type === "array") {
        for (let j = 0; j < arg.namedChildCount; j++) {
          const item = arg.namedChild(j);
          if (item?.type !== "string") continue;
          add2(stringValue(item, source), item, firstLine(source.slice(item.startIndex, item.endIndex)));
        }
      } else if (arg.type === "object") {
        for (const member of objectMembers(arg, source)) {
          add2(member.name, member.memberNode, memberSignature(member, source));
        }
      }
    }
  }
}
function collectDefineOptions(call, source, result) {
  const args2 = call.childForFieldName("arguments");
  if (!args2) return;
  for (let i2 = 0; i2 < args2.namedChildCount; i2++) {
    const arg = args2.namedChild(i2);
    if (arg?.type !== "object") continue;
    for (const member of objectMembers(arg, source)) {
      if (member.name !== "name") continue;
      const name2 = stringValue(member.valueNode, source);
      if (name2) result.name ??= name2;
    }
  }
}
function pascalCase(value) {
  return value.split(/[^A-Za-z0-9$]+/).filter(Boolean).map((part) => part[0].toUpperCase() + part.slice(1)).join("");
}
function resolveComponentName(explicit, path) {
  const cleaned = explicit?.trim();
  if (cleaned) {
    if (/^[A-Za-z_$][\w$]*$/.test(cleaned)) return cleaned;
    const pascal = pascalCase(cleaned);
    if (/^[A-Za-z_$][\w$]*$/.test(pascal)) return pascal;
  }
  if (!path) return void 0;
  const parts2 = path.split(/[\\/]/).filter(Boolean);
  const base = parts2[parts2.length - 1] ?? "";
  const stem = base.replace(/\.[^.]+$/, "");
  let raw = stem;
  if (stem.toLowerCase() === "index" && parts2.length >= 2) raw = parts2[parts2.length - 2];
  const name2 = pascalCase(raw);
  return /^[A-Za-z_$][\w$]*$/.test(name2) ? name2 : void 0;
}
function fileEnd(source) {
  let line = 1;
  let lineStart = 0;
  for (let i2 = 0; i2 < source.length; i2++) {
    if (source[i2] === "\n") {
      line++;
      lineStart = i2 + 1;
    }
  }
  return { line, column: source.slice(lineStart).replace(/\r$/, "").length + 1 };
}
function componentSymbol(name2, source) {
  return {
    name: name2,
    kind: "object",
    container: "",
    qualifiedName: name2,
    range: { start: { line: 1, column: 1 }, end: fileEnd(source) },
    signature: `component ${name2}`,
    modifiers: []
  };
}
function collectImportBindings(root, source) {
  const names = /* @__PURE__ */ new Set();
  const collectClause = (node) => {
    if (node.type === "identifier") {
      names.add(source.slice(node.startIndex, node.endIndex));
      return;
    }
    if (node.type === "namespace_import") {
      for (let i2 = 0; i2 < node.namedChildCount; i2++) {
        const child = node.namedChild(i2);
        if (child?.type === "identifier") names.add(source.slice(child.startIndex, child.endIndex));
      }
      return;
    }
    if (node.type === "import_specifier") {
      const binding = node.childForFieldName("alias") ?? node.childForFieldName("name");
      if (binding?.type === "identifier") names.add(source.slice(binding.startIndex, binding.endIndex));
      return;
    }
    if (node.type === "import_clause" || node.type === "named_imports") {
      for (let i2 = 0; i2 < node.namedChildCount; i2++) {
        const child = node.namedChild(i2);
        if (child) collectClause(child);
      }
    }
  };
  const visit = (node) => {
    if (node.type === "import_statement") {
      for (let i2 = 0; i2 < node.namedChildCount; i2++) {
        const child = node.namedChild(i2);
        if (child?.type === "import_clause") collectClause(child);
      }
      return;
    }
    for (let i2 = 0; i2 < node.namedChildCount; i2++) {
      const child = node.namedChild(i2);
      if (child) visit(child);
    }
  };
  visit(root);
  return names;
}
function rangeContains(outer, point) {
  const afterStart = point.line > outer.start.line || point.line === outer.start.line && point.column >= outer.start.column;
  const beforeEnd = point.line < outer.end.line || point.line === outer.end.line && point.column < outer.end.column;
  return afterStart && beforeEnd;
}
function rangeSpan(range) {
  return range.end.line - range.start.line;
}
function attributeMemberRefs(refs, members, container) {
  if (members.length === 0) return;
  const ordered = [...members].sort((a, b) => rangeSpan(a.range) - rangeSpan(b.range));
  for (const ref of refs) {
    if (ref.container !== container) continue;
    if (ref.kind !== "call" && ref.kind !== "new" && ref.kind !== "value") continue;
    const owner = ordered.find((member) => rangeContains(member.range, ref.range.start));
    if (owner) ref.container = owner.qualifiedName;
  }
}
var JS_KEYWORDS = /* @__PURE__ */ new Set([
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "import",
  "in",
  "instanceof",
  "let",
  "new",
  "null",
  "return",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "yield"
]);
var VALUE_END_KEYWORDS = /* @__PURE__ */ new Set(["this", "true", "false", "null"]);
var VOID_ELEMENTS = /* @__PURE__ */ new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
var NON_COMPONENT_HYPHENS = /* @__PURE__ */ new Set([
  "annotation-xml",
  "color-profile",
  "font-face",
  "font-face-format",
  "font-face-name",
  "font-face-src",
  "font-face-uri",
  "missing-glyph"
]);
function componentRefName(tag) {
  if (/^[A-Z]/.test(tag)) return tag;
  if (tag.includes("-") && !NON_COMPONENT_HYPHENS.has(tag.toLowerCase())) {
    const name2 = tag.split("-").filter(Boolean).map((part) => part[0].toUpperCase() + part.slice(1)).join("");
    return /^[A-Za-z_$][\w$]*$/.test(name2) ? name2 : void 0;
  }
  return void 0;
}
function isIdentStart(ch) {
  return /[A-Za-z_$]/.test(ch);
}
function isIdentPart(ch) {
  return /[\w$]/.test(ch);
}
function skipQuoted(expr, start2, quote) {
  let i2 = start2 + 1;
  while (i2 < expr.length) {
    const ch = expr[i2];
    if (ch === "\\") i2 += 2;
    else if (ch === quote) return i2 + 1;
    else i2++;
  }
  return expr.length;
}
function skipRegex(expr, start2) {
  let i2 = start2 + 1;
  let inClass = false;
  while (i2 < expr.length) {
    const ch = expr[i2];
    if (ch === "\\") i2 += 2;
    else if (ch === "[") {
      inClass = true;
      i2++;
    } else if (ch === "]") {
      inClass = false;
      i2++;
    } else if (ch === "/" && !inClass) {
      i2++;
      while (i2 < expr.length && /[a-z]/i.test(expr[i2])) i2++;
      return i2;
    } else i2++;
  }
  return expr.length;
}
function findMatchingBrace(expr, open2) {
  let depth = 1;
  let i2 = open2 + 1;
  while (i2 < expr.length) {
    const ch = expr[i2];
    if (ch === "'" || ch === '"') {
      i2 = skipQuoted(expr, i2, ch);
      continue;
    }
    if (ch === "`") {
      i2 = skipTemplateRaw(expr, i2);
      continue;
    }
    if (ch === "/" && expr[i2 + 1] === "/") {
      const nl = expr.indexOf("\n", i2 + 2);
      i2 = nl < 0 ? expr.length : nl + 1;
      continue;
    }
    if (ch === "/" && expr[i2 + 1] === "*") {
      const end = expr.indexOf("*/", i2 + 2);
      i2 = end < 0 ? expr.length : end + 2;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i2;
    }
    i2++;
  }
  return -1;
}
function skipTemplateRaw(expr, start2) {
  let i2 = start2 + 1;
  while (i2 < expr.length) {
    const ch = expr[i2];
    if (ch === "\\") i2 += 2;
    else if (ch === "`") return i2 + 1;
    else if (ch === "$" && expr[i2 + 1] === "{") {
      const close = findMatchingBrace(expr, i2 + 1);
      if (close < 0) return expr.length;
      i2 = close + 1;
    } else i2++;
  }
  return expr.length;
}
function memberReceiver(expr, identStart) {
  let end = identStart - 1;
  while (end >= 0 && /\s/.test(expr[end])) end--;
  if (expr[end] !== ".") return "";
  const cursor = end;
  let start2 = end;
  let dot = cursor;
  while (true) {
    let j = dot - 1;
    if (j >= 0 && expr[j] === "?") j--;
    while (j >= 0 && /\s/.test(expr[j])) j--;
    const segEnd = j + 1;
    while (j >= 0 && /[\w$]/.test(expr[j])) j--;
    const segStart = j + 1;
    if (segStart === segEnd) break;
    start2 = segStart;
    let k = j;
    while (k >= 0 && /\s/.test(expr[k])) k--;
    if (k >= 0 && expr[k] === ".") {
      dot = k;
      continue;
    }
    break;
  }
  return expr.slice(start2, end).replace(/[\s?]+/g, "");
}
function scanJsExpression(expr, absStart, emit, isLocal) {
  const n = expr.length;
  let i2 = 0;
  let braceDepth = 0;
  let prevSig = "";
  let regexAllowed = true;
  const emitIdent = (name2, kind, start2, length, receiver = "") => {
    if (isLocal(name2)) return;
    emit(name2, kind, absStart + start2, absStart + start2 + length, receiver);
  };
  while (i2 < n) {
    const ch = expr[i2];
    if (/\s/.test(ch)) {
      i2++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      i2 = skipQuoted(expr, i2, ch);
      prevSig = "v";
      regexAllowed = false;
      continue;
    }
    if (ch === "`") {
      i2 = skipTemplate(expr, i2, absStart, emit, isLocal);
      prevSig = "v";
      regexAllowed = false;
      continue;
    }
    if (ch === "/") {
      const next = expr[i2 + 1];
      if (next === "/") {
        const nl = expr.indexOf("\n", i2 + 2);
        i2 = nl < 0 ? n : nl + 1;
        continue;
      }
      if (next === "*") {
        const end = expr.indexOf("*/", i2 + 2);
        i2 = end < 0 ? n : end + 2;
        continue;
      }
      if (regexAllowed) {
        i2 = skipRegex(expr, i2);
        prevSig = "v";
        regexAllowed = false;
        continue;
      }
      i2++;
      prevSig = "/";
      regexAllowed = true;
      continue;
    }
    if (/[0-9]/.test(ch) || ch === "." && /[0-9]/.test(expr[i2 + 1] ?? "")) {
      i2++;
      while (i2 < n && /[0-9a-fA-FxXoObBn_.]/.test(expr[i2])) i2++;
      while (i2 < n && /[eE]/.test(expr[i2 - 1]) && /[+-]/.test(expr[i2])) {
        i2++;
        while (i2 < n && /[0-9]/.test(expr[i2])) i2++;
      }
      prevSig = "v";
      regexAllowed = false;
      continue;
    }
    if (isIdentStart(ch)) {
      let j = i2 + 1;
      while (j < n && isIdentPart(expr[j])) j++;
      const word = expr.slice(i2, j);
      const prev = prevSig;
      let k = j;
      while (k < n && /\s/.test(expr[k])) k++;
      const nextChar = expr[k] ?? "";
      if (prev === ".") {
        if (nextChar === "(") {
          const receiver = memberReceiver(expr, i2);
          if (receiver) emitIdent(word, "call", i2, word.length, receiver);
        }
        prevSig = "v";
        regexAllowed = false;
        i2 = j;
        continue;
      }
      if (JS_KEYWORDS.has(word)) {
        prevSig = "k";
        regexAllowed = !VALUE_END_KEYWORDS.has(word);
        i2 = j;
        continue;
      }
      const isKey = braceDepth > 0 && (prev === "{" || prev === ",") && nextChar === ":";
      if (isKey) {
        prevSig = "v";
        regexAllowed = false;
        i2 = j;
        continue;
      }
      emitIdent(word, nextChar === "(" ? "call" : "value", i2, word.length);
      prevSig = "v";
      regexAllowed = false;
      i2 = j;
      continue;
    }
    if (ch === "{") {
      braceDepth++;
      prevSig = "{";
      regexAllowed = true;
      i2++;
      continue;
    }
    if (ch === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
      prevSig = "v";
      regexAllowed = false;
      i2++;
      continue;
    }
    if (ch === ")" || ch === "]") {
      prevSig = "v";
      regexAllowed = false;
      i2++;
      continue;
    }
    if (ch === "?") {
      if (expr[i2 + 1] === ".") {
        prevSig = ".";
        i2 += 2;
        regexAllowed = true;
        continue;
      }
      prevSig = "?";
      regexAllowed = true;
      i2++;
      continue;
    }
    if (ch === ".") {
      if (expr[i2 + 1] === "." && expr[i2 + 2] === ".") {
        i2 += 3;
        regexAllowed = true;
        continue;
      }
      prevSig = ".";
      regexAllowed = true;
      i2++;
      continue;
    }
    prevSig = ch;
    regexAllowed = !/[)\]}v]/.test(ch);
    i2++;
  }
}
function skipTemplate(expr, start2, absStart, emit, isLocal) {
  let i2 = start2 + 1;
  while (i2 < expr.length) {
    const ch = expr[i2];
    if (ch === "\\") i2 += 2;
    else if (ch === "`") return i2 + 1;
    else if (ch === "$" && expr[i2 + 1] === "{") {
      const close = findMatchingBrace(expr, i2 + 1);
      if (close < 0) return expr.length;
      scanJsExpression(expr.slice(i2 + 2, close), absStart + i2 + 2, emit, isLocal);
      i2 = close + 1;
    } else i2++;
  }
  return expr.length;
}
function splitTopLevel(text, separator) {
  const parts2 = [];
  let depth = 0;
  let start2 = 0;
  let i2 = 0;
  while (i2 < text.length) {
    const ch = text[i2];
    if (ch === "'" || ch === '"' || ch === "`") {
      i2 = skipQuoted(text, i2, ch);
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth = Math.max(0, depth - 1);
    else if (ch === separator && depth === 0) {
      parts2.push(text.slice(start2, i2));
      start2 = i2 + 1;
    }
    i2++;
  }
  parts2.push(text.slice(start2));
  return parts2;
}
function findTopLevelChar(text, target) {
  let depth = 0;
  let i2 = 0;
  while (i2 < text.length) {
    const ch = text[i2];
    if (ch === "'" || ch === '"' || ch === "`") {
      i2 = skipQuoted(text, i2, ch);
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth = Math.max(0, depth - 1);
    else if (ch === target && depth === 0) return i2;
    i2++;
  }
  return -1;
}
function parseBindingPattern(text, out2) {
  const trimmed = text.trim();
  if (!trimmed) return;
  if (trimmed.startsWith("...")) return parseBindingPattern(trimmed.slice(3), out2);
  for (const part of splitTopLevel(trimmed, ",")) {
    const piece = part.trim();
    if (!piece) continue;
    if (piece.startsWith("(") && piece.endsWith(")") || piece.startsWith("[") && piece.endsWith("]")) {
      parseBindingPattern(piece.slice(1, -1), out2);
    } else if (piece.startsWith("{") && piece.endsWith("}")) {
      for (const rawEntry of splitTopLevel(piece.slice(1, -1), ",")) {
        const entry = rawEntry.trim();
        if (!entry) continue;
        if (entry.startsWith("...")) {
          parseBindingPattern(entry.slice(3), out2);
          continue;
        }
        const colon = findTopLevelChar(entry, ":");
        if (colon >= 0) {
          const target = entry.slice(colon + 1);
          const eq = findTopLevelChar(target, "=");
          parseBindingPattern(eq >= 0 ? target.slice(0, eq) : target, out2);
        } else {
          const eq = findTopLevelChar(entry, "=");
          parseBindingPattern(eq >= 0 ? entry.slice(0, eq) : entry, out2);
        }
      }
    } else {
      const eq = findTopLevelChar(piece, "=");
      const name2 = (eq >= 0 ? piece.slice(0, eq) : piece).trim();
      if (/^[A-Za-z_$][\w$]*$/.test(name2) && !JS_KEYWORDS.has(name2)) out2.push(name2);
    }
  }
}
function parseVFor(value) {
  const match = /\s+(?:in|of)\s+/.exec(value);
  if (!match) return void 0;
  const locals = [];
  parseBindingPattern(value.slice(0, match.index), locals);
  return { locals, rhsStart: match.index + match[0].length };
}
function scanEventHandler(value, valueStart, emit, isLocal) {
  const lead = value.length - value.trimStart().length;
  const trimmed = value.trim();
  if (!trimmed) return;
  if (/^[A-Za-z_$][\w$]*(?:\s*\??\.\s*[A-Za-z_$][\w$]*)*$/.test(trimmed)) {
    const ids = [...trimmed.matchAll(/[A-Za-z_$][\w$]*/g)];
    const first = ids[0];
    const last = ids[ids.length - 1];
    if (!first || !last) return;
    const base = valueStart + lead;
    if (ids.length > 1) {
      const name3 = first[0];
      if (!isLocal(name3)) emit(name3, "value", base + (first.index ?? 0), base + (first.index ?? 0) + name3.length);
    }
    const name2 = last[0];
    const receiver = ids.length > 1 ? trimmed.slice(0, last.index).replace(/\s+/g, "").replace(/[?.]+$/, "") : "";
    if (!isLocal(name2)) emit(name2, "call", base + (last.index ?? 0), base + (last.index ?? 0) + name2.length, receiver);
    return;
  }
  scanJsExpression(value, valueStart, emit, isLocal);
}
function isExpressionAttrName(name2) {
  if (name2.startsWith(":") || name2.startsWith(".")) return true;
  const lower = name2.toLowerCase();
  if (!lower.startsWith("v-")) return false;
  if (lower === "v-for" || lower === "v-slot" || lower.startsWith("v-slot:") || lower === "v-pre" || lower === "v-once" || lower === "v-cloak" || lower === "v-else") {
    return false;
  }
  return true;
}
function scanTemplate(source, block) {
  const drafts = [];
  const frames = [];
  const end = block.contentEnd;
  const isLocal = (name2) => frames.some((frame) => frame.names.includes(name2));
  const emit = (name2, kind, start2, finish, receiver = "") => {
    if (isLocal(name2)) return;
    drafts.push({ name: name2, kind, start: start2, end: finish, receiver });
  };
  const popFrames = (tag) => {
    while (frames.length > 0) {
      const frame = frames.pop();
      if (frame.tag === tag) break;
    }
  };
  let pos = block.contentStart;
  while (pos < end) {
    const ch = source[pos];
    if (ch === "<") {
      if (source.startsWith("<!--", pos)) {
        const close = source.indexOf("-->", pos + 4);
        pos = close < 0 || close + 3 > end ? end : close + 3;
        continue;
      }
      if (source.startsWith("</", pos)) {
        const nameStart = pos + 2;
        const nameEnd = readTagName(source, nameStart);
        const tag2 = source.slice(nameStart, nameEnd).toLowerCase();
        const gt = source.indexOf(">", nameEnd);
        pos = gt < 0 || gt >= end ? end : gt + 1;
        popFrames(tag2);
        continue;
      }
      const tag = parseTag(source, pos, end);
      if (!tag) {
        pos++;
        continue;
      }
      const lower = tag.name.toLowerCase();
      const component = componentRefName(tag.name);
      if (component) emit(component, "value", tag.nameStart, tag.nameStart + tag.name.length);
      const declared = [];
      for (const attr of tag.attrs) {
        const attrLower = attr.name.toLowerCase();
        if (attrLower === "v-for" && attr.value !== void 0 && attr.valueStart !== void 0) {
          const parsed = parseVFor(attr.value);
          if (parsed) {
            declared.push(...parsed.locals);
            scanJsExpression(attr.value.slice(parsed.rhsStart), attr.valueStart + parsed.rhsStart, emit, isLocal);
          } else {
            scanJsExpression(attr.value, attr.valueStart, emit, isLocal);
          }
        } else if ((attrLower === "v-slot" || attrLower.startsWith("v-slot:") || attr.name.startsWith("#")) && attr.value !== void 0) {
          parseBindingPattern(attr.value, declared);
        }
      }
      const closesOnSelf = tag.selfClosing || VOID_ELEMENTS.has(lower);
      frames.push({ tag: lower, names: declared });
      for (const attr of tag.attrs) {
        const name2 = attr.name;
        const attrLower = name2.toLowerCase();
        const bracket = /\[([^\]]+)\]/.exec(name2);
        if (bracket) {
          const inner = bracket[1];
          const offset = attr.nameStart + bracket.index + 1;
          scanJsExpression(inner, offset, emit, isLocal);
        }
        if (attrLower === "v-for" || attrLower === "v-slot" || attrLower.startsWith("v-slot:") || name2.startsWith("#")) continue;
        if (attr.value === void 0 || attr.valueStart === void 0) continue;
        if (name2.startsWith("@") || attrLower.startsWith("v-on:")) {
          scanEventHandler(attr.value, attr.valueStart, emit, isLocal);
        } else if (isExpressionAttrName(name2)) {
          scanJsExpression(attr.value, attr.valueStart, emit, isLocal);
        }
      }
      if (closesOnSelf) frames.pop();
      pos = tag.end;
      continue;
    }
    if (ch === "{" && source[pos + 1] === "{") {
      const close = source.indexOf("}}", pos + 2);
      if (close < 0 || close > end) {
        pos += 2;
        continue;
      }
      scanJsExpression(source.slice(pos + 2, close), pos + 2, emit, isLocal);
      pos = close + 2;
      continue;
    }
    pos++;
  }
  return drafts;
}
function buildLineStarts(source) {
  const starts = [0];
  for (let i2 = 0; i2 < source.length; i2++) {
    if (source[i2] === "\n") starts.push(i2 + 1);
  }
  return starts;
}
function positionAt(starts, index) {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (starts[mid] <= index) low = mid;
    else high = mid - 1;
  }
  return { line: low + 1, column: index - starts[low] + 1 };
}
function extractVue(tree, source, path) {
  const sfc = parseSfc(source);
  const base = (scriptUsesTsx(sfc) ? tsxExtractor : typescriptExtractor).extract(tree, source);
  const root = tree.rootNode;
  const options = collectOptions(root, source);
  const macros = collectMacros(root, source);
  const componentName = resolveComponentName(macros.name ?? options.name, path);
  let symbols = base.symbols;
  let refs = base.refs;
  let componentQName = "";
  if (componentName) {
    componentQName = componentName;
    const existing = symbols.find((symbol) => symbol.container === "" && symbol.name.toLowerCase() === componentName.toLowerCase());
    if (existing) {
      componentQName = existing.qualifiedName;
      const existingQ = existing.qualifiedName;
      const mapped = /* @__PURE__ */ new Map();
      symbols = symbols.map((symbol) => {
        if (symbol === existing || symbol.container === existingQ || symbol.container.startsWith(`${existingQ}.`)) {
          mapped.set(symbol.qualifiedName, symbol.qualifiedName);
          return symbol;
        }
        const qualifiedName = `${componentQName}.${symbol.qualifiedName}`;
        mapped.set(symbol.qualifiedName, qualifiedName);
        return { ...symbol, container: symbol.container ? `${componentQName}.${symbol.container}` : componentQName, qualifiedName };
      });
      refs = refs.map((ref) => ({
        ...ref,
        container: remapContainer(ref.container, mapped, componentQName, existingQ)
      }));
    } else {
      const mapped = /* @__PURE__ */ new Map();
      const remapped = symbols.map((symbol) => {
        const qualifiedName = `${componentQName}.${symbol.qualifiedName}`;
        mapped.set(symbol.qualifiedName, qualifiedName);
        return { ...symbol, container: symbol.container ? `${componentQName}.${symbol.container}` : componentQName, qualifiedName };
      });
      symbols = [componentSymbol(componentQName, source), ...remapped];
      refs = refs.map((ref) => ({
        ...ref,
        container: remapContainer(ref.container, mapped, componentQName)
      }));
    }
  }
  const added = [];
  const seen = new Set(symbols.map((symbol) => `${symbol.container.toLowerCase()}\0${symbol.name.toLowerCase()}`));
  const addMember = (decl) => {
    const key = `${componentQName.toLowerCase()}\0${decl.name.toLowerCase()}`;
    if (!decl.name || seen.has(key)) return;
    seen.add(key);
    const symbol = {
      name: decl.name,
      kind: decl.kind,
      container: componentQName,
      qualifiedName: componentQName ? `${componentQName}.${decl.name}` : decl.name,
      range: decl.range,
      signature: decl.signature,
      ...decl.doc ? { doc: decl.doc } : {},
      modifiers: decl.modifiers ?? []
    };
    symbols.push(symbol);
    added.push(symbol);
  };
  for (const member of options.members) addMember(member);
  for (const prop of macros.props) addMember(prop);
  attributeMemberRefs(refs, added, componentQName);
  const templateRefs = [];
  if (sfc.template) {
    const candidates = /* @__PURE__ */ new Set();
    for (const symbol of symbols) candidates.add(symbol.name);
    if (componentName) candidates.add(componentName);
    if (componentQName) candidates.add(componentQName);
    for (const binding of collectImportBindings(root, source)) candidates.add(binding);
    const lineStarts = buildLineStarts(source);
    for (const draft of scanTemplate(source, sfc.template)) {
      if (!candidates.has(draft.name)) continue;
      templateRefs.push({
        name: draft.name,
        kind: draft.kind,
        range: { start: positionAt(lineStarts, draft.start), end: positionAt(lineStarts, draft.end) },
        receiver: draft.receiver,
        container: componentQName
      });
    }
  }
  return { lang: "vue", package: "", symbols, refs: [...refs, ...templateRefs], imports: base.imports };
}
function remapContainer(container, mapped, componentQName, existingQ) {
  if (container === "") return componentQName;
  const known = mapped.get(container);
  if (known !== void 0) return known;
  if (existingQ && container === existingQ) return existingQ;
  return `${componentQName}.${container}`;
}
var vueExtractor = {
  lang: "vue",
  extensions: ["vue"],
  grammarFile: TS_GRAMMAR,
  prepare(source) {
    const sfc = parseSfc(source);
    return { source: maskScripts(source, sfc.scripts), grammarFile: scriptUsesTsx(sfc) ? TSX_GRAMMAR : TS_GRAMMAR };
  },
  extract(tree, source, path) {
    return extractVue(tree, source, path);
  }
};

// src/extract/languages/index.ts
var EXTRACTORS = [typescriptExtractor, tsxExtractor, vueExtractor, javaExtractor, kotlinExtractor, pythonExtractor, goExtractor];

// src/extract/runtime.ts
function resolveWasmLocation(override) {
  const here = dirname3(fileURLToPath(import.meta.url));
  const repo = resolve2(here, "..", "..");
  const pluginGrammars = join4(repo, "plugins", "zcode-code-index", "grammars");
  const candidates = [];
  if (override) candidates.push({ coreWasm: join4(override, "tree-sitter.wasm"), grammarDir: override });
  candidates.push({ coreWasm: join4(here, "grammars", "tree-sitter.wasm"), grammarDir: join4(here, "grammars") });
  candidates.push({ coreWasm: join4(pluginGrammars, "tree-sitter.wasm"), grammarDir: pluginGrammars });
  candidates.push({
    coreWasm: join4(repo, "node_modules", "web-tree-sitter", "tree-sitter.wasm"),
    grammarDir: join4(repo, "node_modules", "tree-sitter-wasms", "out")
  });
  const usable = candidates.find(
    (candidate) => existsSync(candidate.coreWasm) && existsSync(join4(candidate.grammarDir, "tree-sitter-typescript.wasm"))
  );
  if (!usable) {
    throw new Error(
      `tree-sitter WASM assets not found (looked in: ${candidates.map((candidate) => candidate.grammarDir).join(", ")}). Run \`npm run build\` or \`npm install\`.`
    );
  }
  return usable;
}
var parserInit;
async function initParserModule(location) {
  parserInit ??= Parser.init({
    locateFile: (file, directory) => /\.wasm$/.test(file) ? location.coreWasm : join4(directory, file)
  });
  await parserInit;
}
var ExtractRuntime = class _ExtractRuntime {
  constructor(location) {
    this.location = location;
  }
  location;
  parser = new Parser();
  languages = /* @__PURE__ */ new Map();
  static async create(options = {}) {
    const location = resolveWasmLocation(options.wasmDir);
    await initParserModule(location);
    return new _ExtractRuntime(location);
  }
  async language(grammarFile) {
    let language = this.languages.get(grammarFile);
    if (!language) {
      language = await Language.load(join4(this.location.grammarDir, grammarFile));
      this.languages.set(grammarFile, language);
    }
    return language;
  }
  async parse(extractor, source, grammarFile = extractor.grammarFile) {
    this.parser.setLanguage(await this.language(grammarFile));
    const tree = this.parser.parse(source);
    if (!tree) throw new Error(`tree-sitter could not parse ${extractor.lang} source`);
    return tree;
  }
  /**
   * Never throws on malformed sources: tree-sitter always produces a tree, with ERROR nodes where needed.
   * The tree lives in WASM memory and must be freed explicitly: trees that are never deleted grow the
   * heap by roughly 30x the source size until the module aborts (every later parse then fails).
   */
  async indexSource(extractor, source, path) {
    const prepared = extractor.prepare?.(source);
    const tree = await this.parse(extractor, prepared?.source ?? source, prepared?.grammarFile);
    try {
      return extractor.extract(tree, source, path);
    } finally {
      tree.delete();
    }
  }
};
function extractorFor(filePath) {
  const dot = filePath.lastIndexOf(".");
  const slash = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  if (dot <= slash || dot === filePath.length - 1) return void 0;
  const extension = filePath.slice(dot + 1).toLowerCase();
  return EXTRACTORS.find((extractor) => extractor.extensions.includes(extension));
}
function indexableLangFor(filePath) {
  return extractorFor(filePath)?.lang ?? docLangFor(filePath);
}

// src/index/store.ts
import { DatabaseSync } from "node:sqlite";
var INDEX_VERSION = "4";
var SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS files (
  id INTEGER PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  lang TEXT NOT NULL,
  package TEXT NOT NULL DEFAULT '',
  size INTEGER NOT NULL,
  mtime_ms INTEGER NOT NULL,
  content_hash TEXT,
  status TEXT NOT NULL,
  error TEXT,
  indexed_at INTEGER
);
CREATE TABLE IF NOT EXISTS symbols (
  id INTEGER PRIMARY KEY,
  file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  name_lower TEXT NOT NULL,
  kind TEXT NOT NULL,
  container TEXT NOT NULL,
  qualified_name TEXT NOT NULL,
  line INTEGER NOT NULL,
  col INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  end_col INTEGER NOT NULL,
  signature TEXT NOT NULL,
  doc TEXT,
  modifiers TEXT NOT NULL,
  has_body INTEGER
);
CREATE INDEX IF NOT EXISTS symbols_name ON symbols(name_lower, name);
CREATE INDEX IF NOT EXISTS symbols_qualified ON symbols(qualified_name);
CREATE INDEX IF NOT EXISTS symbols_file ON symbols(file_id, line);
CREATE TABLE IF NOT EXISTS java_types (
  file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  line INTEGER NOT NULL,
  col INTEGER NOT NULL,
  declared_type TEXT NOT NULL,
  PRIMARY KEY (file_id, line, col)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS refs (
  id INTEGER PRIMARY KEY,
  file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  name_lower TEXT NOT NULL,
  kind TEXT NOT NULL,
  line INTEGER NOT NULL,
  col INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  end_col INTEGER NOT NULL,
  receiver TEXT NOT NULL,
  container TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS refs_name ON refs(name_lower, kind);
CREATE INDEX IF NOT EXISTS refs_file ON refs(file_id, line);
CREATE TABLE IF NOT EXISTS type_uses (
  file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  name_lower TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (file_id, name_lower)
);
CREATE INDEX IF NOT EXISTS type_uses_name ON type_uses(name_lower);
CREATE TABLE IF NOT EXISTS imports (
  file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  module TEXT NOT NULL,
  items TEXT NOT NULL,
  PRIMARY KEY (file_id, module)
);
CREATE TABLE IF NOT EXISTS doc_sections (
  id INTEGER PRIMARY KEY,
  file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  level INTEGER NOT NULL,
  title TEXT NOT NULL,
  title_lower TEXT NOT NULL,
  path TEXT NOT NULL,
  path_lower TEXT NOT NULL,
  line INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  content_start_line INTEGER NOT NULL,
  content TEXT NOT NULL,
  content_lower TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS doc_sections_file ON doc_sections(file_id, line);
`;
var IndexStore = class {
  db;
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA busy_timeout = 5000");
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec("PRAGMA synchronous = NORMAL");
    this.db.exec("PRAGMA wal_autocheckpoint = 0");
    this.db.exec("PRAGMA journal_size_limit = 268435456");
    this.db.exec("PRAGMA foreign_keys = ON");
    this.db.exec("PRAGMA temp_store = MEMORY");
    this.db.exec("PRAGMA cache_size = -65536");
    this.db.exec(SCHEMA);
    const needsBodyColumn = () => !this.db.prepare("PRAGMA table_info(symbols)").all().some((row) => row.name === "has_body");
    if (needsBodyColumn()) {
      this.transaction(() => {
        if (needsBodyColumn()) this.db.exec("ALTER TABLE symbols ADD COLUMN has_body INTEGER");
      });
    }
  }
  close() {
    this.checkpoint();
    this.db.close();
  }
  /** Changes only when another SQLite connection commits to this database. */
  dataVersion() {
    return Number(this.db.prepare("PRAGMA data_version").get().data_version);
  }
  /** Folds the WAL back into the database file; a busy result (other process reading) is fine, the next run retries. */
  checkpoint() {
    try {
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } catch {
    }
  }
  /** Folds as much of the WAL back as possible without blocking readers (used periodically while indexing). */
  checkpointPassive() {
    try {
      this.db.exec("PRAGMA wal_checkpoint(PASSIVE)");
    } catch {
    }
  }
  transaction(work) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  getMeta(key) {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
    return row?.value;
  }
  setMeta(key, value) {
    this.db.prepare("INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }
  /** Drops every row while keeping the database file (used on version mismatch). */
  clear() {
    this.transaction(() => {
      for (const table of ["symbols", "refs", "type_uses", "imports", "doc_sections", "files"]) this.db.exec(`DELETE FROM ${table}`);
    });
  }
  upsertFile(file) {
    const result = this.db.prepare(
      `INSERT INTO files(path, lang, size, mtime_ms, content_hash, status) VALUES(?, ?, ?, ?, ?, 'pending')
         ON CONFLICT(path) DO UPDATE SET
           lang = excluded.lang, size = excluded.size, mtime_ms = excluded.mtime_ms,
           content_hash = excluded.content_hash, status = 'pending', error = NULL
         RETURNING id`
    ).get(file.path, file.lang, file.size, file.mtimeMs, file.contentHash ?? null);
    return result.id;
  }
  fileStamp(path) {
    const row = this.db.prepare("SELECT id, path, lang, size, mtime_ms, content_hash, status FROM files WHERE path = ?").get(path);
    return row ? toStamp(row) : void 0;
  }
  fileStamps() {
    const result = /* @__PURE__ */ new Map();
    const stmt = this.db.prepare("SELECT id, path, lang, size, mtime_ms, content_hash, status FROM files");
    for (const row of stmt.iterate()) {
      result.set(String(row.path), toStamp(row));
    }
    return result;
  }
  filePathsById() {
    const result = /* @__PURE__ */ new Map();
    for (const row of this.db.prepare("SELECT id, path FROM files").iterate()) {
      result.set(Number(row.id), String(row.path));
    }
    return result;
  }
  fileInfo(fileId) {
    return this.db.prepare("SELECT path, package, lang FROM files WHERE id = ?").get(fileId);
  }
  /** Declarations with that qualified name in a file whose range covers the line (overloads share names). */
  symbolCovering(fileId, qualifiedName, line) {
    return this.mapSymbols(
      this.db.prepare(`${SYMBOL_SELECT} WHERE s.file_id = ? AND s.qualified_name = ? AND s.line <= ? AND s.end_line >= ? ORDER BY s.end_line - s.line LIMIT 1`).all(fileId, qualifiedName, line, line)
    )[0];
  }
  fileByPath(path) {
    return this.db.prepare("SELECT id, package, lang, status FROM files WHERE path = ?").get(path);
  }
  /** Deletes files and their data; returns how many symbols/refs/sections went with them. */
  removeFiles(ids) {
    if (ids.length === 0) return { symbols: 0, refs: 0, sections: 0 };
    const placeholders = ids.map(() => "?").join(", ");
    const symbols = this.db.prepare(`SELECT COUNT(*) AS n FROM symbols WHERE file_id IN (${placeholders})`).get(...ids).n;
    const refs = this.db.prepare(`SELECT COUNT(*) AS n FROM refs WHERE file_id IN (${placeholders})`).get(...ids).n;
    const sections = this.db.prepare(`SELECT COUNT(*) AS n FROM doc_sections WHERE file_id IN (${placeholders})`).get(...ids).n;
    const stmt = this.db.prepare("DELETE FROM files WHERE id = ?");
    for (const id of ids) stmt.run(id);
    return { symbols: Number(symbols), refs: Number(refs), sections: Number(sections) };
  }
  pendingCount() {
    return this.db.prepare("SELECT COUNT(*) AS n FROM files WHERE status = 'pending'").get().n;
  }
  /** Pending files, the prioritized paths first, then the rest in path order. */
  pendingFiles(limit, prioritize) {
    const rows = [];
    if (prioritize.length > 0) {
      const placeholders = prioritize.map(() => "?").join(", ");
      const statement = this.db.prepare(`SELECT id, path, lang FROM files WHERE status = 'pending' AND path IN (${placeholders}) LIMIT ?`);
      for (const row of statement.all(...prioritize, limit)) {
        rows.push({ fileId: Number(row.id), path: String(row.path), lang: String(row.lang) });
      }
    }
    if (rows.length < limit) {
      const exclude = rows.map((row) => row.path);
      const placeholders = exclude.map(() => "?").join(", ");
      const statement = this.db.prepare(
        `SELECT id, path, lang FROM files WHERE status = 'pending'${exclude.length > 0 ? ` AND path NOT IN (${placeholders})` : ""} ORDER BY path LIMIT ?`
      );
      for (const row of statement.all(...exclude, limit - rows.length)) {
        rows.push({ fileId: Number(row.id), path: String(row.path), lang: String(row.lang) });
      }
    }
    return rows;
  }
  fileStatus(id) {
    const row = this.db.prepare("SELECT status FROM files WHERE id = ?").get(id);
    return row?.status;
  }
  markFile(id, status, error) {
    this.db.prepare("UPDATE files SET status = ?, error = ?, indexed_at = ? WHERE id = ?").run(status, error ?? null, Date.now(), id);
  }
  /** Puts files that failed in an earlier process back in the queue; each process retries them once. */
  requeueFailed() {
    return Number(this.db.prepare("UPDATE files SET status = 'pending' WHERE status = 'error'").run().changes);
  }
  /** Replaces everything indexed for one file and reports the row deltas. Caller wraps in a transaction. */
  replaceFileData(fileId, data, contentHash) {
    const symbolsBefore = this.db.prepare("SELECT COUNT(*) AS n FROM symbols WHERE file_id = ?").get(fileId).n;
    const refsBefore = this.db.prepare("SELECT COUNT(*) AS n FROM refs WHERE file_id = ?").get(fileId).n;
    const sectionsBefore = this.db.prepare("SELECT COUNT(*) AS n FROM doc_sections WHERE file_id = ?").get(fileId).n;
    const deleteSymbols = this.db.prepare("DELETE FROM symbols WHERE file_id = ?");
    const deleteRefs = this.db.prepare("DELETE FROM refs WHERE file_id = ?");
    const deleteTypeUses = this.db.prepare("DELETE FROM type_uses WHERE file_id = ?");
    const deleteImports = this.db.prepare("DELETE FROM imports WHERE file_id = ?");
    const deleteSections = this.db.prepare("DELETE FROM doc_sections WHERE file_id = ?");
    deleteSymbols.run(fileId);
    this.db.prepare("DELETE FROM java_types WHERE file_id = ?").run(fileId);
    deleteRefs.run(fileId);
    deleteTypeUses.run(fileId);
    deleteImports.run(fileId);
    deleteSections.run(fileId);
    const insertSymbol = this.db.prepare(
      `INSERT INTO symbols(file_id, name, name_lower, kind, container, qualified_name, line, col, end_line, end_col, signature, doc, modifiers, has_body)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insertType = this.db.prepare("INSERT OR REPLACE INTO java_types(file_id, line, col, declared_type) VALUES(?, ?, ?, ?)");
    for (const symbol of data.symbols) {
      insertSymbol.run(
        fileId,
        symbol.name,
        symbol.name.toLowerCase(),
        symbol.kind,
        symbol.container,
        symbol.qualifiedName,
        symbol.range.start.line,
        symbol.range.start.column,
        symbol.range.end.line,
        symbol.range.end.column,
        symbol.signature,
        symbol.doc ?? null,
        symbol.modifiers.join(","),
        symbol.hasBody === void 0 ? null : Number(symbol.hasBody)
      );
      if (symbol.declaredType) insertType.run(fileId, symbol.range.start.line, symbol.range.start.column, symbol.declaredType);
    }
    const insertRef = this.db.prepare(
      `INSERT INTO refs(file_id, name, name_lower, kind, line, col, end_line, end_col, receiver, container)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const typeUses = /* @__PURE__ */ new Map();
    let insertedRefs = 0;
    for (const ref of data.refs) {
      if (ref.kind === "type") {
        const key = ref.name.toLowerCase();
        const entry = typeUses.get(key);
        if (entry) entry.count++;
        else typeUses.set(key, { name: ref.name, count: 1 });
        continue;
      }
      insertedRefs++;
      if (ref.localReceiverType !== void 0) insertType.run(fileId, ref.range.start.line, ref.range.start.column, ref.localReceiverType);
      insertRef.run(
        fileId,
        ref.name,
        ref.name.toLowerCase(),
        ref.kind,
        ref.range.start.line,
        ref.range.start.column,
        ref.range.end.line,
        ref.range.end.column,
        ref.receiver,
        ref.container
      );
    }
    const insertTypeUse = this.db.prepare("INSERT INTO type_uses(file_id, name, name_lower, count) VALUES(?, ?, ?, ?)");
    for (const [nameLower, { name: name2, count }] of typeUses) insertTypeUse.run(fileId, name2, nameLower, count);
    const imported = /* @__PURE__ */ new Map();
    for (const imp of data.imports) {
      const items = imported.get(imp.module) ?? /* @__PURE__ */ new Set();
      for (const item of imp.items) items.add(item);
      imported.set(imp.module, items);
    }
    const insertImport = this.db.prepare("INSERT INTO imports(file_id, module, items) VALUES(?, ?, ?)");
    for (const [module2, items] of imported) insertImport.run(fileId, module2, JSON.stringify([...items]));
    const insertSection = this.db.prepare(
      `INSERT INTO doc_sections(file_id, ordinal, level, title, title_lower, path, path_lower, line, end_line, content_start_line, content, content_lower)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const sections = data.sections ?? [];
    for (let index = 0; index < sections.length; index++) {
      const section = sections[index];
      insertSection.run(
        fileId,
        index,
        section.level,
        section.title,
        section.title.toLowerCase(),
        section.path,
        section.path.toLowerCase(),
        section.line,
        section.endLine,
        section.contentStartLine,
        section.content,
        section.content.toLowerCase()
      );
    }
    this.db.prepare("UPDATE files SET package = ?, content_hash = ?, status = 'indexed', error = NULL, indexed_at = ? WHERE id = ?").run(
      data.package ?? "",
      contentHash,
      Date.now(),
      fileId
    );
    return {
      symbols: data.symbols.length - Number(symbolsBefore),
      refs: insertedRefs - Number(refsBefore),
      sections: sections.length - Number(sectionsBefore)
    };
  }
  counts() {
    const files = this.db.prepare(
      `SELECT COUNT(*) AS total,
                SUM(status = 'indexed') AS indexed,
                SUM(status = 'pending') AS pending,
                SUM(status = 'error') AS failed
         FROM files`
    ).get();
    const symbols = this.db.prepare("SELECT COUNT(*) AS n FROM symbols").get().n;
    const refs = this.db.prepare("SELECT COUNT(*) AS n FROM refs").get().n;
    const sections = this.db.prepare("SELECT COUNT(*) AS n FROM doc_sections").get().n;
    return {
      files: Number(files.total),
      indexed: Number(files.indexed ?? 0),
      pending: Number(files.pending ?? 0),
      failed: Number(files.failed ?? 0),
      symbols,
      refs,
      sections
    };
  }
  /** Every section of one documentation file, in document order. */
  docSectionsInFile(fileId) {
    return this.mapDocSections(
      this.db.prepare(`${DOC_SECTION_SELECT} WHERE s.file_id = ? ORDER BY s.line, s.ordinal`).all(fileId)
    );
  }
  /**
   * Sections whose title, heading breadcrumb or body contains the given terms
   * (terms must already be lower-cased). `match: "all"` requires every term,
   * `match: "any"` returns sections containing at least one. Optional path
   * prefixes narrow in SQL.
   */
  searchDocSections(termsLower, prefixes = [], match = "all") {
    if (termsLower.length === 0) return [];
    const conditions = termsLower.map(() => "(instr(s.title_lower, ?) > 0 OR instr(s.path_lower, ?) > 0 OR instr(s.content_lower, ?) > 0)").join(match === "any" ? " OR " : " AND ");
    const parameters = termsLower.flatMap((term) => [term, term, term]);
    let filter = "";
    if (prefixes.length > 0) {
      filter = ` AND (${prefixes.map(() => "(f.path = ? OR f.path LIKE ? ESCAPE '\\')").join(" OR ")})`;
      for (const prefix of prefixes) parameters.push(prefix, `${escapeLike(prefix)}/%`);
    }
    return this.mapDocSections(
      this.db.prepare(`${DOC_SECTION_SELECT} WHERE (${conditions})${filter} ORDER BY f.path, s.line, s.ordinal`).all(...parameters)
    );
  }
  symbolsByNameLower(nameLower) {
    return this.mapSymbols(this.db.prepare(`${SYMBOL_SELECT} WHERE s.name_lower = ? ORDER BY length(s.name), s.qualified_name`).all(nameLower));
  }
  symbolsByNamePrefix(prefixLower, limit) {
    return this.mapSymbols(
      this.db.prepare(`${SYMBOL_SELECT} WHERE s.name_lower >= ? AND s.name_lower < ? ORDER BY s.name_lower, length(s.name), s.qualified_name LIMIT ?`).all(prefixLower, prefixLower + "￿", limit)
    );
  }
  symbolsByNameInfix(infixLower, limit) {
    return this.mapSymbols(
      this.db.prepare(`${SYMBOL_SELECT} WHERE instr(s.name_lower, ?) > 0 ORDER BY length(s.name), s.qualified_name LIMIT ?`).all(infixLower, limit)
    );
  }
  symbolsInFile(fileId) {
    return this.mapSymbols(this.db.prepare(`${SYMBOL_SELECT} WHERE s.file_id = ? ORDER BY s.line, s.col`).all(fileId));
  }
  symbolById(id) {
    return this.mapSymbols(this.db.prepare(`${SYMBOL_SELECT} WHERE s.id = ?`).all(id))[0];
  }
  symbolsByQualifiedName(qualifiedName) {
    return this.mapSymbols(this.db.prepare(`${SYMBOL_SELECT} WHERE s.qualified_name = ?`).all(qualifiedName));
  }
  javaTypeAt(position) {
    return this.db.prepare("SELECT declared_type FROM java_types WHERE file_id = ? AND line = ? AND col = ?").get(position.fileId, position.line, position.column)?.declared_type;
  }
  heritageOf(type) {
    return this.mapRefs(this.db.prepare(
      `${REF_SELECT} WHERE r.file_id = ? AND r.container = ? AND r.kind IN ('extends', 'implements')`
    ).all(type.fileId, type.qualifiedName));
  }
  refsByName(nameLower, kinds) {
    if (kinds.length === 0) return [];
    const placeholders = kinds.map(() => "?").join(", ");
    return this.mapRefs(
      this.db.prepare(`${REF_SELECT} WHERE r.name_lower = ? AND r.kind IN (${placeholders}) ORDER BY r.file_id, r.line`).all(nameLower, ...kinds)
    );
  }
  refsInFileRange(fileId, startLine, endLine) {
    return this.mapRefs(
      this.db.prepare(`${REF_SELECT} WHERE r.file_id = ? AND r.line >= ? AND r.line <= ? ORDER BY r.line, r.col`).all(fileId, startLine, endLine)
    );
  }
  /** Filter before limiting: overloads may share both a qualified name and a line. */
  outgoingCallSites(symbol, limit = -1) {
    return this.mapRefs(this.db.prepare(
      `${REF_SELECT} WHERE r.file_id = ? AND r.container = ? AND r.kind IN ('call', 'new')
        AND (r.line, r.col) >= (?, ?) AND (r.line, r.col) < (?, ?)
        ORDER BY r.line, r.col LIMIT ?`
    ).all(symbol.fileId, symbol.qualifiedName, symbol.line, symbol.column, symbol.endLine, symbol.endColumn, limit));
  }
  refsInFile(fileId) {
    return this.mapRefs(this.db.prepare(`${REF_SELECT} WHERE r.file_id = ? ORDER BY r.line, r.col`).all(fileId));
  }
  typeUsesByName(nameLower) {
    return this.db.prepare("SELECT t.file_id, f.path AS file, t.count FROM type_uses t JOIN files f ON f.id = t.file_id WHERE t.name_lower = ? ORDER BY t.count DESC").all(nameLower).map((row) => ({ fileId: Number(row.file_id), file: row.file, count: Number(row.count) }));
  }
  importsOfFile(fileId) {
    const rows = this.db.prepare("SELECT module, items FROM imports WHERE file_id = ?").all(fileId);
    return rows.map((row) => {
      let items = [];
      try {
        const parsed = JSON.parse(row.items);
        if (Array.isArray(parsed)) items = parsed.filter((item) => typeof item === "string");
      } catch {
        items = [];
      }
      return { module: row.module, items };
    });
  }
  /** Files whose relative path starts with one of the prefixes (posix separators). */
  filePaths(prefixes) {
    if (prefixes.length === 0) return [];
    const rows = this.db.prepare(`SELECT path FROM files WHERE ${prefixes.map(() => "path LIKE ? ESCAPE '\\'").join(" OR ")} ORDER BY path`).all(...prefixes.map((prefix) => `${escapeLike(prefix)}%`));
    return rows.map((row) => row.path);
  }
  mapSymbols(statements) {
    return statements.map((row) => ({
      id: Number(row.id),
      fileId: Number(row.file_id),
      file: String(row.file),
      name: String(row.name),
      kind: row.kind,
      container: String(row.container),
      qualifiedName: String(row.qualified_name),
      line: Number(row.line),
      column: Number(row.col),
      endLine: Number(row.end_line),
      endColumn: Number(row.end_col),
      signature: String(row.signature),
      hasBody: row.has_body == null ? void 0 : row.has_body === 1,
      doc: row.doc ?? null,
      modifiers: String(row.modifiers).split(",").filter(Boolean)
    }));
  }
  mapRefs(statements) {
    return statements.map((row) => ({
      fileId: Number(row.file_id),
      file: String(row.file),
      name: String(row.name),
      kind: row.kind,
      line: Number(row.line),
      column: Number(row.col),
      endLine: Number(row.end_line),
      endColumn: Number(row.end_col),
      receiver: String(row.receiver),
      container: String(row.container)
    }));
  }
  mapDocSections(statements) {
    return statements.map((row) => ({
      id: Number(row.id),
      fileId: Number(row.file_id),
      file: String(row.file),
      ordinal: Number(row.ordinal),
      level: Number(row.level),
      title: String(row.title),
      path: String(row.path),
      line: Number(row.line),
      endLine: Number(row.end_line),
      contentStartLine: Number(row.content_start_line),
      content: String(row.content)
    }));
  }
};
var SYMBOL_SELECT = `SELECT s.id, s.file_id, f.path AS file, s.name, s.kind, s.container, s.qualified_name, s.line, s.col, s.end_line, s.end_col, s.signature, s.doc, s.modifiers, s.has_body
                       FROM symbols s JOIN files f ON f.id = s.file_id`;
var REF_SELECT = `SELECT r.file_id, f.path AS file, r.name, r.kind, r.line, r.col, r.end_line, r.end_col, r.receiver, r.container
                    FROM refs r JOIN files f ON f.id = r.file_id`;
var DOC_SECTION_SELECT = `SELECT s.id, s.file_id, f.path AS file, s.ordinal, s.level, s.title, s.path, s.line, s.end_line, s.content_start_line, s.content
                            FROM doc_sections s JOIN files f ON f.id = s.file_id`;
function escapeLike(text) {
  return text.replace(/[\\%_]/g, (character) => `\\${character}`);
}
function toStamp(row) {
  return {
    id: Number(row.id),
    path: String(row.path),
    lang: String(row.lang),
    size: Number(row.size),
    mtimeMs: Number(row.mtime_ms),
    contentHash: row.content_hash ?? null,
    status: row.status
  };
}

// src/index/summary.ts
import { existsSync as existsSync2, readFileSync as readFileSync3, statSync } from "node:fs";
import { join as join5 } from "node:path";
import { DatabaseSync as DatabaseSync2 } from "node:sqlite";
function projectDirOf(dataDir, key) {
  return join5(dataDir, "projects", key);
}
function indexDbPath(projectDir) {
  return join5(projectDir, "index.sqlite");
}
function summaryCachePath(projectDir) {
  return join5(projectDir, "summary.json");
}
function indexStorageBytes(projectDir) {
  const dbPath = indexDbPath(projectDir);
  let bytes = 0;
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      bytes += statSync(`${dbPath}${suffix}`).size;
    } catch {
    }
  }
  return bytes;
}
function emptySummary(exists) {
  return {
    exists,
    filesTotal: 0,
    filesIndexed: 0,
    filesPending: 0,
    filesFailed: 0,
    symbols: 0,
    refs: 0,
    docSections: 0,
    indexedAt: null,
    indexVersion: null,
    projectRoot: null,
    projectRoots: [],
    bytes: 0
  };
}
function statEntry(path) {
  try {
    const stat2 = statSync(path);
    if (stat2.size === 0) return { size: 0, mtimeMs: 0 };
    return { size: stat2.size, mtimeMs: stat2.mtimeMs };
  } catch {
    return { size: 0, mtimeMs: 0 };
  }
}
function captureIndexStamp(projectDir) {
  const dbPath = indexDbPath(projectDir);
  const db = statEntry(dbPath);
  const wal = statEntry(`${dbPath}-wal`);
  return { dbSize: db.size, dbMtimeMs: db.mtimeMs, walSize: wal.size, walMtimeMs: wal.mtimeMs };
}
var indexStamp = captureIndexStamp;
function sameStamp(a, b) {
  return a.dbSize === b.dbSize && a.dbMtimeMs === b.dbMtimeMs && a.walSize === b.walSize && a.walMtimeMs === b.walMtimeMs;
}
function isIndexSummary(value) {
  if (typeof value !== "object" || value === null) return false;
  const record2 = value;
  return typeof record2.exists === "boolean" && typeof record2.filesTotal === "number" && typeof record2.filesIndexed === "number" && typeof record2.symbols === "number" && typeof record2.refs === "number" && typeof record2.docSections === "number";
}
function readSummaryCache(projectDir) {
  const dbPath = indexDbPath(projectDir);
  if (!existsSync2(dbPath)) return void 0;
  let raw;
  try {
    raw = readFileSync3(summaryCachePath(projectDir), "utf8");
  } catch {
    return void 0;
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.version !== 1 || !parsed.stamp || !isIndexSummary(parsed.summary)) return void 0;
    if (!sameStamp(parsed.stamp, indexStamp(projectDir))) return void 0;
    return { ...emptySummary(true), ...parsed.summary, statsPending: false };
  } catch {
    return void 0;
  }
}
function writeSummaryCache(projectDir, summary, stamp = captureIndexStamp(projectDir)) {
  try {
    if (!existsSync2(indexDbPath(projectDir))) return;
    const clean = { ...summary, statsPending: false };
    delete clean.error;
    const payload = { version: 1, stamp, summary: clean };
    writeFileAtomicSync(summaryCachePath(projectDir), `${JSON.stringify(payload)}
`);
  } catch {
  }
}
function summarizeIndex(projectDir) {
  const dbPath = indexDbPath(projectDir);
  if (!existsSync2(dbPath)) return emptySummary(false);
  const bytes = indexStorageBytes(projectDir);
  const summary = { ...emptySummary(true), bytes };
  let db;
  try {
    try {
      db = new DatabaseSync2(dbPath, { readOnly: true });
    } catch {
      db = new DatabaseSync2(dbPath);
    }
    db.exec("PRAGMA busy_timeout = 400");
    const meta = /* @__PURE__ */ new Map();
    for (const row of db.prepare("SELECT key, value FROM meta").iterate()) {
      meta.set(String(row.key), String(row.value));
    }
    const files = db.prepare(
      `SELECT COUNT(*) AS total,
                SUM(status = 'indexed') AS indexed,
                SUM(status = 'pending') AS pending,
                SUM(status = 'error') AS failed
         FROM files`
    ).get();
    const symbols = db.prepare("SELECT COUNT(*) AS n FROM symbols").get().n;
    const refs = db.prepare("SELECT COUNT(*) AS n FROM refs").get().n;
    let docSections = 0;
    try {
      docSections = db.prepare("SELECT COUNT(*) AS n FROM doc_sections").get().n;
    } catch {
    }
    const indexedAtMs = Number(meta.get("indexed_at"));
    let projectRoots = [];
    try {
      const parsed = JSON.parse(meta.get("project_roots") ?? "[]");
      if (Array.isArray(parsed)) projectRoots = parsed.filter((entry) => typeof entry === "string");
    } catch {
      projectRoots = [];
    }
    return {
      ...summary,
      filesTotal: Number(files.total ?? 0),
      filesIndexed: Number(files.indexed ?? 0),
      filesPending: Number(files.pending ?? 0),
      filesFailed: Number(files.failed ?? 0),
      symbols: Number(symbols),
      refs: Number(refs),
      docSections: Number(docSections),
      indexedAt: Number.isFinite(indexedAtMs) && indexedAtMs > 0 ? new Date(indexedAtMs).toISOString() : null,
      indexVersion: meta.get("index_version") ?? null,
      projectRoot: meta.get("project_root") ?? null,
      projectRoots
    };
  } catch (error) {
    return { ...summary, error: describe(error) };
  } finally {
    try {
      db?.close();
    } catch {
    }
  }
}
var SUMMARY_SYNC_MAX_BYTES = 64 * 1024 * 1024;
function readIndexSummary(projectDir, options = {}) {
  const dbPath = indexDbPath(projectDir);
  if (!existsSync2(dbPath)) return emptySummary(false);
  const cached = readSummaryCache(projectDir);
  if (cached) return cached;
  const bytes = indexStorageBytes(projectDir);
  const maxBytes = options.syncMaxBytes ?? SUMMARY_SYNC_MAX_BYTES;
  const dbInfo = statEntry(dbPath);
  const walInfo = statEntry(`${dbPath}-wal`);
  if (dbInfo.size + walInfo.size <= maxBytes) {
    const before = captureIndexStamp(projectDir);
    const summary = summarizeIndex(projectDir);
    if (!summary.error) writeSummaryCache(projectDir, summary, before);
    return summary;
  }
  return { ...emptySummary(true), bytes, statsPending: true };
}
function describe(error) {
  return error instanceof Error ? error.message : String(error);
}

// src/index/file-set.ts
import { execFile } from "node:child_process";
import { lstat, readdir } from "node:fs/promises";
import { join as join6 } from "node:path";
var DEFAULT_WALK_IGNORES = /* @__PURE__ */ new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "bower_components",
  "dist",
  "build",
  "out",
  "target",
  "bin",
  "obj",
  ".idea",
  ".vs",
  ".gradle",
  ".cache",
  ".next",
  ".nuxt",
  ".turbo",
  ".venv",
  "venv",
  "__pycache__",
  "coverage",
  ".pytest_cache",
  ".dart_tool",
  "DerivedData"
]);
var STAT_CONCURRENCY = 128;
async function scanFileSet(options) {
  const started = Date.now();
  const listed = await listThroughGit(options.root);
  const via = listed ? "git" : "walk";
  const paths = listed ?? await walk(options.root, /* @__PURE__ */ new Set([...DEFAULT_WALK_IGNORES, ...options.exclude ?? []]), []);
  const candidates = [];
  const others = [];
  for (const path of paths) {
    if (indexableLangFor(path)) candidates.push(path);
    else others.push(path);
  }
  const files = [];
  let tooLarge = 0;
  let cursor = 0;
  const statOne = async () => {
    while (cursor < candidates.length) {
      const path = candidates[cursor++];
      const absPath = join6(options.root, path);
      try {
        const info2 = await lstat(absPath);
        if (!info2.isFile()) continue;
        if (info2.size > options.maxFileSizeBytes) {
          tooLarge++;
          continue;
        }
        files.push({ path, absPath, lang: indexableLangFor(path), size: info2.size, mtimeMs: Math.trunc(info2.mtimeMs) });
      } catch {
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(STAT_CONCURRENCY, candidates.length) }, statOne));
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { files, others, tooLarge, via, durationMs: Date.now() - started };
}
async function listThroughGit(root) {
  try {
    const stdout = await new Promise((resolve3, reject) => {
      execFile(
        "git",
        // tracked files + untracked-but-not-ignored files, NUL separated so odd names survive
        ["-C", root, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "."],
        { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, windowsHide: true },
        (error, out2) => error ? reject(error) : resolve3(out2)
      );
    });
    return stdout.split("\0").filter(Boolean).map(toPosix);
  } catch {
    return void 0;
  }
}
async function walk(root, ignores, prefix) {
  let entries;
  try {
    entries = await readdir(join6(root, ...prefix), { withFileTypes: true });
  } catch {
    return [];
  }
  const result = [];
  for (const entry of entries) {
    if (ignores.has(entry.name)) continue;
    const relative3 = [...prefix, entry.name].join("/");
    if (entry.isDirectory()) {
      if (entry.name.startsWith(".") && entry.name !== ".github") continue;
      result.push(...await walk(root, ignores, [...prefix, entry.name]));
    } else if (entry.isFile()) {
      result.push(toPosix(relative3));
    }
  }
  return result;
}

// src/index/pool.ts
import { existsSync as existsSync3 } from "node:fs";
import { dirname as dirname4, join as join8 } from "node:path";
import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import { fileURLToPath as fileURLToPath2 } from "node:url";

// src/index/index-file.ts
import { createHash as createHash2 } from "node:crypto";

// src/index/source-file.ts
import { constants, realpathSync } from "node:fs";
import { lstat as lstat2, open, realpath } from "node:fs/promises";
import { isAbsolute as isAbsolute2, join as join7, relative as relative2, sep as sep2 } from "node:path";
function canonicalRoots(roots) {
  const result = /* @__PURE__ */ new Map();
  for (const root of roots) {
    try {
      result.set(root, realpathSync.native(root));
    } catch {
    }
  }
  return result;
}
function expectedPath(roots, absolute) {
  for (const [root, canonical] of roots) {
    const path = relative2(root, absolute);
    if (path && !isAbsolute2(path) && path !== ".." && !path.startsWith(`..${sep2}`)) return join7(canonical, path);
  }
  return void 0;
}
async function readSourceFile(path, expected, maxBytes) {
  if (!expected) return { skipped: "unsafe" };
  try {
    const before = await lstat2(path);
    if (!before.isFile() || relative2(expected, await realpath(path)) !== "") return { skipped: "unsafe" };
    if (before.size > maxBytes) return { skipped: "tooLarge" };
    const handle2 = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const stat2 = await handle2.stat();
      if (!stat2.isFile() || stat2.dev !== before.dev || stat2.ino !== before.ino || stat2.size !== before.size) return { skipped: "changed" };
      const raw = Buffer.allocUnsafe(stat2.size);
      let offset = 0;
      while (offset < raw.length) {
        const { bytesRead } = await handle2.read(raw, offset, raw.length - offset, offset);
        if (!bytesRead) return { skipped: "changed" };
        offset += bytesRead;
      }
      const after = await handle2.stat();
      if (stat2.size !== after.size || stat2.mtimeMs !== after.mtimeMs || stat2.ctimeMs !== after.ctimeMs) return { skipped: "changed" };
      return { raw };
    } finally {
      await handle2.close();
    }
  } catch {
    return { skipped: "unavailable" };
  }
}

// src/index/index-file.ts
var MAX_PARSE_BYTES = 20 * 1024 * 1024;
var extractors = new Map(EXTRACTORS.map((extractor) => [extractor.lang, extractor]));
var runtime;
async function engine() {
  runtime ??= await ExtractRuntime.create();
  return runtime;
}
async function indexFiles(files, engineFactory = engine) {
  const results = [];
  let treeSitter;
  let engineError;
  for (const file of files) {
    const started = performance.now();
    try {
      const read = await readSourceFile(file.absPath, file.expectedPath ?? file.absPath, Math.min(file.maxBytes ?? MAX_PARSE_BYTES, MAX_PARSE_BYTES));
      if ("skipped" in read) {
        if (read.skipped === "unavailable") throw new Error("File unavailable during indexing");
        results.push({ fileId: file.fileId, path: file.absPath, outcome: "skipped", bytes: 0, elapsedMs: 0 });
        continue;
      }
      const { raw } = read;
      const bytes = raw.byteLength;
      if (bytes > MAX_PARSE_BYTES || looksBinary(raw)) {
        results.push({ fileId: file.fileId, path: file.absPath, outcome: "skipped", bytes, elapsedMs: 0 });
        continue;
      }
      const source = raw.toString("utf8");
      const text = source.charCodeAt(0) === 65279 ? source.slice(1) : source;
      let data;
      if (isDocLang(file.lang)) {
        data = extractDocument(file.lang, text);
      } else {
        const extractor = extractors.get(file.lang);
        if (!extractor) throw new Error(`no extractor for language ${file.lang}`);
        if (!treeSitter) {
          if (engineError) throw new Error(engineError);
          try {
            treeSitter = await engineFactory();
          } catch (error) {
            engineError = describe2(error);
            throw error;
          }
        }
        data = await treeSitter.indexSource(extractor, text, file.absPath);
      }
      results.push({
        fileId: file.fileId,
        path: file.absPath,
        outcome: "indexed",
        data,
        contentHash: createHash2("sha1").update(raw).digest("hex"),
        bytes,
        elapsedMs: performance.now() - started
      });
    } catch (error) {
      results.push({
        fileId: file.fileId,
        path: file.absPath,
        outcome: "error",
        error: describe2(error),
        bytes: 0,
        elapsedMs: performance.now() - started
      });
    }
  }
  return results;
}
function looksBinary(raw) {
  return raw.subarray(0, 8192).includes(0);
}
function describe2(error) {
  return error instanceof Error ? error.message : String(error);
}

// src/index/pool.ts
var MAX_RESPAWNS = 100;
var WorkerPool = class _WorkerPool {
  constructor(workerPath, size, log) {
    this.workerPath = workerPath;
    this.size = size;
    this.log = log;
  }
  workerPath;
  size;
  log;
  slots = [];
  queue = [];
  mode = "workers";
  startedFlag = false;
  terminating = false;
  respawns = 0;
  respawning = 0;
  static defaultSize() {
    return Math.max(1, Math.min(8, availableParallelism() - 1));
  }
  static workerPathBeside(metaUrl) {
    return join8(dirname4(fileURLToPath2(metaUrl)), "index-worker.mjs");
  }
  get inline() {
    return this.mode === "inline";
  }
  /** True once `start()` decided between worker threads and inline indexing. */
  get started() {
    return this.startedFlag;
  }
  async start() {
    this.startedFlag = true;
    if (!existsSync3(this.workerPath)) {
      this.mode = "inline";
      return;
    }
    for (let index = 0; index < this.size; index++) {
      const slot = { worker: void 0, entry: void 0, postedAt: 0 };
      this.slots.push(slot);
      try {
        await this.spawn(slot);
      } catch (error) {
        this.log.warn("worker threads unavailable, indexing inline", { error: describe3(error) });
        this.mode = "inline";
        await this.terminate();
        return;
      }
    }
  }
  run(files) {
    const task = { type: "index", batchId: this.nextBatchId(), files };
    if (this.inline) {
      const started = performance.now();
      return indexFiles(files).then((results) => ({
        type: "result",
        batchId: task.batchId,
        results,
        batchMs: performance.now() - started,
        ipcMs: 0
      }));
    }
    return new Promise((resolve3, reject) => {
      this.queue.push({ task, resolve: resolve3, reject });
      this.pump();
    });
  }
  /** Stops idle workers; workers with a task in flight finish it first. */
  async terminate() {
    this.terminating = true;
    const busy = this.slots.filter((slot) => slot.entry);
    await Promise.all(
      busy.map(
        (slot) => new Promise((resolve3) => {
          const check = () => {
            if (slot.entry) setTimeout(check, 20);
            else resolve3();
          };
          check();
        })
      )
    );
    const workers = this.slots.map((slot) => slot.worker).filter((worker) => Boolean(worker));
    await Promise.all(workers.map((worker) => worker.terminate()));
    this.slots.length = 0;
  }
  nextBatchId() {
    return ++_WorkerPool.batchSequence;
  }
  static batchSequence = 0;
  async spawn(slot) {
    const worker = new Worker(this.workerPath, { stdout: true, stderr: true });
    worker.stdout.resume();
    worker.stderr.on("data", (chunk2) => process.stderr.write(chunk2));
    slot.worker = worker;
    await new Promise((resolve3, reject) => {
      worker.once("online", () => resolve3());
      worker.once("error", (error) => reject(error));
    });
    worker.unref();
    worker.on("message", (message) => {
      if (message.type === "log") {
        this.log[message.level](`[worker] ${message.message}`);
        return;
      }
      const entry = slot.entry;
      slot.entry = void 0;
      entry?.resolve({ ...message, ipcMs: performance.now() - slot.postedAt - message.batchMs });
      if (message.exiting) {
        slot.worker = void 0;
        this.replace(slot, "after a parser abort");
      }
      this.pump();
    });
    worker.on("exit", (code) => {
      if (slot.worker !== worker) return;
      slot.worker = void 0;
      const orphaned = slot.entry;
      slot.entry = void 0;
      orphaned?.reject(new Error(`index worker exited unexpectedly (code ${code})`));
      this.replace(slot, `unexpectedly (code ${code})`);
      this.pump();
    });
  }
  replace(slot, reason) {
    if (this.terminating || this.respawns >= MAX_RESPAWNS) return;
    this.respawns++;
    this.respawning++;
    this.log.info("index worker exited, starting a replacement", { reason, respawns: this.respawns });
    void this.spawn(slot).then(() => {
      if (this.terminating) void slot.worker?.terminate();
    }).catch((error) => this.log.warn("worker replacement failed", { error: describe3(error) })).finally(() => {
      this.respawning--;
      this.pump();
    });
  }
  pump() {
    while (this.queue.length > 0) {
      if (this.slots.every((slot2) => !slot2.worker) && this.respawning === 0) {
        this.mode = "inline";
        for (const entry2 of this.queue.splice(0)) {
          indexFiles(entry2.task.files).then(
            (results) => entry2.resolve({ type: "result", batchId: entry2.task.batchId, results, batchMs: 0, ipcMs: 0 }),
            (error) => entry2.reject(error instanceof Error ? error : new Error(String(error)))
          );
        }
        return;
      }
      const slot = this.slots.find((candidate) => candidate.worker && !candidate.entry);
      if (!slot) return;
      const entry = this.queue.shift();
      slot.entry = entry;
      slot.postedAt = performance.now();
      slot.worker.postMessage(entry.task);
    }
  }
};
function describe3(error) {
  return error instanceof Error ? error.message : String(error);
}

// src/util/log.ts
import { appendFile, mkdir, rename, rm, stat } from "node:fs/promises";
import { dirname as dirname5 } from "node:path";
var MAX_LOG_BYTES = 2 * 1024 * 1024;
function createLogger(logPath, scope = "index") {
  const debug = Boolean(process.env.ZCODE_CODE_INDEX_DEBUG);
  let queue = Promise.resolve();
  const write = (level, message, fields) => {
    const line = `${JSON.stringify({ time: (/* @__PURE__ */ new Date()).toISOString(), level, scope, message, ...fields })}
`;
    if (debug) process.stderr.write(`[code-index:${level}] ${message}${fields ? ` ${JSON.stringify(fields)}` : ""}
`);
    if (!logPath) return;
    queue = queue.then(async () => {
      try {
        const info2 = await stat(logPath).catch(() => void 0);
        if (info2 && info2.size > MAX_LOG_BYTES) {
          await rm(`${logPath}.1`, { force: true });
          await rename(logPath, `${logPath}.1`);
        }
        await mkdir(dirname5(logPath), { recursive: true });
        await appendFile(logPath, line, "utf8");
      } catch {
      }
    });
  };
  return {
    debug: (message, fields) => write("debug", message, fields),
    info: (message, fields) => write("info", message, fields),
    warn: (message, fields) => write("warn", message, fields),
    error: (message, fields) => write("error", message, fields)
  };
}
var noopLogger = {
  debug: () => void 0,
  info: () => void 0,
  warn: () => void 0,
  error: () => void 0
};

// src/index/pipeline.ts
var DEFAULT_MAX_FILE_BYTES = 25e5;
var DEFAULT_RESCAN_INTERVAL_MS = 2e4;
var RESCAN_WHILE_INDEXING_MS = 12e4;
var SYNC_UPDATE_THRESHOLD = 2e3;
var BATCH_SIZE = 24;
var LOCK_STALE_MS = 15 * 6e4;
var MAX_ROUNDS = 20;
var SUMMARY_PUBLISH_INTERVAL_MS = 2e3;
var CHECKPOINT_INTERVAL_MS = 3e4;
var IndexPipeline = class _IndexPipeline {
  store;
  root;
  roots;
  canonical;
  listed = /* @__PURE__ */ new Set();
  multiRoot;
  labelRoots;
  lockPath;
  storePath;
  maxFileSizeBytes;
  rescanIntervalMs;
  exclude;
  log;
  pool;
  workerCount;
  priority = [];
  scan;
  scanning = null;
  running = null;
  indexing = null;
  lockHeld = false;
  dataVersion;
  counters = { files: 0, indexed: 0, pending: 0, failed: 0, symbols: 0, refs: 0, sections: 0 };
  scannedAt = null;
  indexedAt = null;
  closed = false;
  fatalError = null;
  lastSummaryAt = 0;
  constructor(options) {
    this.root = normalizeRoot(options.root);
    this.roots = uniqueRoots([this.root, ...options.extraRoots ?? []]);
    this.canonical = canonicalRoots(this.roots);
    this.multiRoot = this.roots.length > 1;
    this.labelRoots = buildLabelRoots(this.roots);
    this.lockPath = options.lockPath;
    this.storePath = options.storePath;
    this.maxFileSizeBytes = options.maxFileSizeBytes ?? DEFAULT_MAX_FILE_BYTES;
    this.rescanIntervalMs = options.rescanIntervalMs ?? DEFAULT_RESCAN_INTERVAL_MS;
    this.exclude = options.exclude;
    this.log = options.log ?? noopLogger;
    this.store = new IndexStore(options.storePath);
    this.dataVersion = this.store.dataVersion();
    this.workerCount = options.workerCount ?? WorkerPool.defaultSize();
    this.pool = new WorkerPool(options.workerPath ?? WorkerPool.workerPathBeside(import.meta.url), this.workerCount, this.log);
    this.indexedAt = Number(this.store.getMeta("indexed_at")) || null;
  }
  static async open(options) {
    await mkdir2(dirname6(options.storePath), { recursive: true });
    const pipeline = new _IndexPipeline(options);
    const storedVersion = pipeline.store.getMeta("index_version");
    if (storedVersion !== INDEX_VERSION) {
      pipeline.log.info("index version changed, rebuilding", { from: storedVersion, to: INDEX_VERSION });
      pipeline.store.clear();
      pipeline.store.setMeta("index_version", INDEX_VERSION);
      pipeline.indexedAt = null;
    } else {
      const retried = pipeline.store.requeueFailed();
      if (retried > 0) pipeline.log.info("retrying files that failed in an earlier run", { count: retried });
      pipeline.loadCounters();
    }
    pipeline.store.setMeta("project_root", pipeline.root);
    pipeline.store.setMeta("project_roots", JSON.stringify(pipeline.roots));
    pipeline.publishSummary(true);
    pipeline.scheduleScan();
    return pipeline;
  }
  /**
   * Keeps the small summary cache in the project directory current so the Index
   * Manager panel can show statistics without ever opening the database itself.
   */
  publishSummary(force = false) {
    const now = Date.now();
    if (!force && now - this.lastSummaryAt < SUMMARY_PUBLISH_INTERVAL_MS) return;
    this.lastSummaryAt = now;
    const projectDir = dirname6(this.storePath);
    const summary = {
      exists: true,
      filesTotal: this.counters.files,
      filesIndexed: this.counters.indexed,
      filesPending: this.counters.pending,
      filesFailed: this.counters.failed,
      symbols: this.counters.symbols,
      refs: this.counters.refs,
      docSections: this.counters.sections,
      indexedAt: this.indexedAt ? new Date(this.indexedAt).toISOString() : null,
      indexVersion: INDEX_VERSION,
      projectRoot: this.root,
      projectRoots: [...this.roots],
      bytes: indexStorageBytes(projectDir)
    };
    writeSummaryCache(projectDir, summary);
  }
  status() {
    return {
      state: this.fatalError ? "error" : this.scanning ? "scanning" : this.indexing ? "indexing" : "ready",
      projectRoot: this.root,
      projectRoots: [...this.roots],
      indexVersion: INDEX_VERSION,
      filesDiscovered: this.scan?.files.length ?? this.counters.files,
      filesIndexed: this.counters.indexed,
      filesPending: this.counters.pending,
      filesFailed: this.counters.failed,
      filesTooLarge: this.scan?.tooLarge ?? 0,
      symbols: this.counters.symbols,
      refs: this.counters.refs,
      docSections: this.counters.sections,
      scannedAt: this.scannedAt,
      scanAgeMs: this.scannedAt ? Date.now() - this.scannedAt : null,
      indexedAt: this.indexedAt,
      indexing: this.indexing ? { ...this.indexing } : null,
      lock: this.lockHeld ? "self" : this.lockOwnerAlive() ? "other" : null,
      workerMode: this.pool.started ? this.pool.inline ? "inline" : "workers" : "none",
      error: this.fatalError
    };
  }
  /** Every file the last scan listed (indexed or not), for file search; empty before the first scan. */
  listFiles() {
    return [...this.listed].sort();
  }
  /** A bare relative path can name different files in different source roots. */
  isAmbiguousFile(input) {
    return this.multiRoot && this.expandPathPrefixes([input]).filter((file) => this.listed.has(file)).length > 1;
  }
  /** Stored keys from the most recent scan only, including unindexed text formats. */
  async readListedFile(stored, remainingBytes = this.maxFileSizeBytes) {
    if (this.closed) throw new Error("Project index closed during source query.");
    if (!this.listed.has(stored)) return { skipped: "unsafe" };
    const path = this.absolutePathOf(stored);
    return readSourceFile(path, expectedPath(this.canonical, path), Math.min(this.maxFileSizeBytes, remainingBytes));
  }
  get fileSizeLimit() {
    return this.maxFileSizeBytes;
  }
  /** Validate user-supplied paths before expanding filters or resolving file labels. */
  isProjectPath(input) {
    const path = input.trim();
    if (!path || path.includes("\0") || path.split(/[\\/]/).includes("..")) return false;
    if (!isAbsolutePath(path)) return !/^[a-z]:/i.test(path);
    const absolute = normalizeRoot(path);
    return this.canonical.has(absolute) || !!expectedPath(this.canonical, absolute);
  }
  /** Every source folder this pipeline covers, primary first. */
  get rootPaths() {
    return [...this.roots];
  }
  get isMultiRoot() {
    return this.multiRoot;
  }
  /**
   * Converts a caller-supplied path into the stored key: absolute paths stay
   * absolute for multi-root projects, while single-root projects keep the
   * historical project-relative form. Relative inputs resolve against the primary
   * root or a unique `<source folder name>/...` label.
   */
  normalizeFilePath(input) {
    const raw = input.trim();
    if (!raw) return "";
    const withoutDot = raw.replace(/^\.\//, "");
    if (isAbsolutePath(withoutDot)) {
      const normalized = normalizeRoot(withoutDot);
      if (!this.multiRoot) return toProjectPath(this.root, normalized).replace(/^\.\//, "");
      return toPosix(normalized);
    }
    if (!this.multiRoot) return toProjectPath(this.root, withoutDot).replace(/^\.\//, "");
    const segments = toPosix(withoutDot).split("/");
    const labelRoot = this.labelRoots.get(labelKey(segments[0] ?? ""));
    if (labelRoot) return toPosix(join9(labelRoot, ...segments.slice(1)));
    return toPosix(join9(this.root, ...segments));
  }
  /** Expands a `paths` filter into stored-key prefixes (relative filters apply to every source folder). */
  expandPathPrefixes(paths) {
    const result = [];
    for (const raw of paths) {
      const trimmed = raw.trim().replace(/^\.\//, "").replace(/\/+$/, "");
      if (!trimmed) continue;
      if (isAbsolutePath(trimmed)) {
        const normalized = normalizeRoot(trimmed);
        result.push((this.multiRoot ? toPosix(normalized) : toProjectPath(this.root, normalized)).replace(/\/+$/, ""));
        continue;
      }
      if (!this.multiRoot) {
        result.push(toProjectPath(this.root, trimmed).replace(/\/+$/, ""));
        continue;
      }
      const segments = toPosix(trimmed).split("/");
      const labelRoot = this.labelRoots.get(labelKey(segments[0] ?? ""));
      if (labelRoot) {
        result.push(toPosix(join9(labelRoot, ...segments.slice(1))).replace(/\/+$/, ""));
        continue;
      }
      for (const root of this.roots) result.push(toPosix(join9(root, ...segments)).replace(/\/+$/, ""));
    }
    return result;
  }
  absolutePathOf(stored) {
    if (this.multiRoot || isAbsolutePath(stored)) return stored;
    return join9(this.root, stored);
  }
  /** Paths the next queries depend on jump the indexing queue; their stamps are checked right away. */
  prioritize(paths, force = false) {
    const changed = [];
    for (const path of paths) {
      const relative3 = this.normalizeFilePath(path);
      if (!relative3) continue;
      if (!this.listed.has(relative3)) {
        this.scheduleScan();
        continue;
      }
      if (!this.priority.includes(relative3)) this.priority.push(relative3);
      const entry = this.changedOnDisk(relative3, force);
      if (entry) changed.push(entry);
    }
    if (changed.length > 0) {
      this.store.transaction(() => {
        for (const { file } of changed) this.store.upsertFile(file);
      });
      for (const { stamp } of changed) {
        if (!stamp) this.counters.files++;
        else if (stamp.status === "indexed") this.counters.indexed--;
        else if (stamp.status === "error") this.counters.failed--;
        else continue;
        this.counters.pending++;
      }
      this.log.debug("priority paths changed on disk", { files: changed.map(({ file }) => file.path) });
      this.publishSummary();
    }
    if (!this.priority.length) return;
    this.scheduleIndexing();
  }
  /** The file's scan data and stored stamp when it is new or its size/mtime differ from the stamp. */
  changedOnDisk(relative3, force) {
    const lang = indexableLangFor(relative3);
    if (!lang) return void 0;
    const absPath = this.absolutePathOf(relative3);
    let info2;
    try {
      info2 = statSync2(absPath);
    } catch {
      return void 0;
    }
    if (!info2.isFile() || info2.size > this.maxFileSizeBytes) return void 0;
    const stamp = this.store.fileStamp(relative3);
    const mtimeMs = Math.trunc(info2.mtimeMs);
    if (!force && stamp && stamp.lang === lang && stamp.size === info2.size && stamp.mtimeMs === mtimeMs) return void 0;
    return { file: { path: relative3, absPath, lang, size: info2.size, mtimeMs }, stamp };
  }
  /**
   * Brings the index up to date the way IDEs do before answering a query: a scan
   * runs when due, small update sets are applied before returning, large ones keep
   * running in the background while the caller sees a partial index.
   */
  async ensureFresh(options = {}) {
    const started = Date.now();
    const maxWaitMs = options.maxWaitMs ?? 5e3;
    this.refreshPeerProgress();
    if (this.scanDue()) this.scheduleScan();
    if (this.scanning) await this.scanning;
    if (this.counters.pending > 0 && this.counters.pending <= SYNC_UPDATE_THRESHOLD) {
      await this.waitUntilComplete(Math.max(0, maxWaitMs - (Date.now() - started)));
      this.refreshPeerProgress();
    }
    return this.status();
  }
  /**
   * Forces a scan right now (ignoring the rescan interval) and kicks indexing.
   * Resolves once the scan pass completed; indexing may still be running.
   */
  async rescanNow() {
    if (this.closed) return;
    this.scannedAt = null;
    if (this.scanning) await this.scanning;
    if (this.closed) return;
    this.scheduleScan();
    if (this.scanning) await this.scanning;
    this.pump();
  }
  /** Retries queued work when no indexing run is active (e.g. another process just released the lock). */
  pump() {
    if (this.closed || this.fatalError) return;
    if (this.store.pendingCount() > 0) this.scheduleIndexing();
  }
  /** Scans are due every `rescanIntervalMs`; while a long index runs they are spaced out (both share this thread). */
  scanDue() {
    if (this.scannedAt === null) return true;
    const interval = this.running ? Math.max(this.rescanIntervalMs, RESCAN_WHILE_INDEXING_MS) : this.rescanIntervalMs;
    return Date.now() - this.scannedAt > interval;
  }
  /** Resolves when no scan or indexing run is in flight in this process, or on timeout. */
  async waitUntilIdle(maxWaitMs) {
    const deadline = Date.now() + maxWaitMs;
    while (this.scanning || this.running) {
      if (Date.now() > deadline) return false;
      await sleep(25);
    }
    return true;
  }
  /** Resolves when the project has no pending file left (whoever indexes them), or on timeout. */
  async waitUntilComplete(maxWaitMs) {
    const deadline = Date.now() + maxWaitMs;
    for (; ; ) {
      await this.waitUntilIdle(Math.max(0, deadline - Date.now()));
      if (this.store.pendingCount() === 0 || Date.now() > deadline) return this.store.pendingCount() === 0;
      await sleep(100);
    }
  }
  /** Synchronous teardown for process exit: frees the lock and the database handle. No checkpoint here (exit must stay fast). */
  disposeSync() {
    this.closed = true;
    this.releaseLock();
    try {
      this.store.db.close();
    } catch {
    }
  }
  async close() {
    this.closed = true;
    await this.waitUntilIdle(15e3);
    await this.pool.terminate();
    this.releaseLock();
    this.refreshPeerProgress();
    this.store.close();
    this.publishSummary(true);
  }
  /** The extension and a session can warm the same index. Keep the local cache
   * in sync without recounting large tables on every query or closing over stale totals. */
  refreshPeerProgress() {
    const version = this.store.dataVersion();
    if (version === this.dataVersion) return;
    this.loadCounters();
    this.indexedAt = Number(this.store.getMeta("indexed_at")) || null;
    this.dataVersion = version;
    if (this.scan && this.scan.files.length !== this.counters.files) this.scannedAt = null;
  }
  loadCounters() {
    const counts = this.store.counts();
    this.counters = {
      files: counts.files,
      indexed: counts.indexed,
      pending: counts.pending,
      failed: counts.failed,
      symbols: counts.symbols,
      refs: counts.refs,
      sections: counts.sections
    };
  }
  fail(error, stage) {
    this.fatalError = describe4(error);
    this.log.error(`${stage} failed`, { error: this.fatalError });
  }
  scheduleScan() {
    if (this.scanning || this.closed) return;
    this.scanning = this.doScan().catch((error) => this.fail(error, "scan")).finally(() => {
      this.scanning = null;
    });
  }
  async doScan() {
    const started = Date.now();
    const scans = await Promise.all(
      this.roots.map((root) => scanFileSet({ root, maxFileSizeBytes: this.maxFileSizeBytes, exclude: this.exclude }))
    );
    const scan = mergeScans(scans, this.roots, this.multiRoot, started);
    this.scan = scan;
    this.listed = /* @__PURE__ */ new Set([...scan.files.map((file) => file.path), ...scan.others]);
    this.scannedAt = Date.now();
    const stamps = this.store.fileStamps();
    const removed = [];
    const dirty = [];
    let added = 0;
    let previouslyIndexed = 0;
    let previouslyFailed = 0;
    let removedIndexed = 0;
    let removedFailed = 0;
    const seen = /* @__PURE__ */ new Set();
    for (const file of scan.files) {
      seen.add(file.path);
      const stamp = stamps.get(file.path);
      if (stamp && stamp.lang === file.lang && stamp.size === file.size && stamp.mtimeMs === file.mtimeMs) {
        continue;
      }
      dirty.push(file);
      if (!stamp) added++;
      else if (stamp.status === "indexed") previouslyIndexed++;
      else if (stamp.status === "error") previouslyFailed++;
    }
    for (const [path, stamp] of stamps) {
      if (seen.has(path)) continue;
      removed.push(stamp.id);
      if (stamp.status === "indexed") removedIndexed++;
      else if (stamp.status === "error") removedFailed++;
    }
    let removedCounts = { symbols: 0, refs: 0, sections: 0 };
    if (removed.length > 0 || dirty.length > 0) {
      this.store.transaction(() => {
        removedCounts = this.store.removeFiles(removed);
        for (const file of dirty) this.store.upsertFile(file);
      });
    }
    this.counters.files += added - removed.length;
    this.counters.indexed -= previouslyIndexed + removedIndexed;
    this.counters.failed -= previouslyFailed + removedFailed;
    this.counters.symbols -= removedCounts.symbols;
    this.counters.refs -= removedCounts.refs;
    this.counters.sections -= removedCounts.sections;
    this.counters.pending = this.store.pendingCount();
    this.refreshPeerProgress();
    this.publishSummary(true);
    this.log.info("scan complete", {
      via: scan.via,
      files: scan.files.length,
      others: scan.others.length,
      tooLarge: scan.tooLarge,
      dirty: dirty.length,
      removed: removed.length,
      durationMs: Date.now() - started
    });
    this.scheduleIndexing();
  }
  scheduleIndexing() {
    if (this.running || this.closed || this.fatalError) return;
    if (this.store.pendingCount() === 0) return;
    if (!this.lockHeld && !this.acquireLock()) return;
    this.running = this.runIndexing().catch((error) => this.fail(error, "indexing")).finally(() => {
      this.running = null;
      this.indexing = null;
      if (this.store.pendingCount() === 0) this.releaseLock();
    });
  }
  async runIndexing() {
    await this.pool.start();
    const startedAt = Date.now();
    const total = this.store.pendingCount();
    this.indexing = { done: 0, total, startedAt, filesPerSecond: 0 };
    this.log.info("indexing started", { pending: total, mode: this.pool.inline ? "inline" : `${this.workerCount} workers` });
    const concurrency = this.pool.inline ? 1 : this.workerCount * 2;
    const timing = { bytes: 0, parseMs: 0, applyMs: 0, ipcMs: 0, rounds: 0 };
    let lastCheckpointAt = Date.now();
    for (let round = 0; round < MAX_ROUNDS && !this.closed; round++) {
      timing.rounds++;
      const pending = this.store.pendingFiles(Number.MAX_SAFE_INTEGER, this.priority.splice(0));
      if (pending.length === 0) break;
      const batches = chunk(pending, BATCH_SIZE);
      let next = 0;
      const inFlight = /* @__PURE__ */ new Set();
      const submit = () => {
        const batch = batches[next++];
        if (!batch) return;
        const task = batch.map((file) => {
          const absPath = this.absolutePathOf(file.path);
          const expected = this.listed.has(file.path) && expectedPath(this.canonical, absPath);
          return { fileId: file.fileId, absPath, lang: file.lang, expectedPath: expected || "", maxBytes: this.maxFileSizeBytes };
        });
        const promise = this.pool.run(task).then((result) => {
          timing.ipcMs += result.ipcMs ?? 0;
          const appliedAt = performance.now();
          const applied = this.apply(result.results);
          timing.bytes += applied.bytes;
          timing.parseMs += applied.parseMs;
          timing.applyMs += performance.now() - appliedAt;
          if (this.indexing) {
            this.indexing.done += batch.length;
            this.indexing.filesPerSecond = Math.round(this.indexing.done / Math.max(1, Date.now() - startedAt) * 1e3);
          }
          if (Date.now() - lastCheckpointAt >= CHECKPOINT_INTERVAL_MS) {
            lastCheckpointAt = Date.now();
            this.store.checkpointPassive();
            this.publishSummary(true);
          }
        }).catch((error) => this.log.error("batch failed", { error: describe4(error) })).finally(() => inFlight.delete(promise));
        inFlight.add(promise);
      };
      while (next < batches.length || inFlight.size > 0) {
        while (inFlight.size < concurrency && next < batches.length) submit();
        await Promise.race(inFlight);
        if (this.closed) break;
      }
      await Promise.all(inFlight);
      if (this.priority.length === 0 && this.store.pendingFiles(1, []).length === 0) break;
    }
    this.indexedAt = Date.now();
    this.store.setMeta("indexed_at", String(this.indexedAt));
    this.store.checkpoint();
    this.publishSummary(true);
    this.log.info("indexing finished", {
      done: this.indexing?.done ?? 0,
      rounds: timing.rounds,
      durationMs: Date.now() - startedAt,
      megabytes: Math.round(timing.bytes / 1024 / 1024),
      parseMs: Math.round(timing.parseMs),
      ipcMs: Math.round(timing.ipcMs),
      applyMs: Math.round(timing.applyMs),
      failed: this.counters.failed
    });
  }
  /** Writes one batch; a failure that is not tied to one file (constraint, I/O) is retried file by file. */
  apply(results) {
    try {
      return this.applyInTransaction(results);
    } catch (error) {
      return this.applyOneByOne(results, error);
    } finally {
      this.publishSummary();
    }
  }
  /** Fallback when a batch write fails for a reason not tied to one file. */
  applyOneByOne(results, error) {
    this.log.error("batch failed, applying its files one by one", { error: describe4(error) });
    let total = { bytes: 0, parseMs: 0 };
    for (const result of results) {
      try {
        total = add(total, this.applyInTransaction([result]));
      } catch (fileError) {
        this.log.error("file failed to apply", { file: result.path, error: describe4(fileError) });
        this.store.markFile(result.fileId, "error", describe4(fileError));
        this.counters.failed++;
        this.counters.pending--;
      }
    }
    return total;
  }
  applyInTransaction(results) {
    let bytes = 0;
    let parseMs = 0;
    this.store.transaction(() => {
      for (const result of results) {
        bytes += result.bytes;
        parseMs += result.elapsedMs;
        if (this.store.fileStatus(result.fileId) !== "pending") continue;
        if (result.outcome === "indexed" && result.data) {
          const delta = this.store.replaceFileData(result.fileId, result.data, result.contentHash ?? null);
          this.counters.symbols += delta.symbols;
          this.counters.refs += delta.refs;
          this.counters.sections += delta.sections;
          this.counters.indexed++;
          this.counters.pending--;
        } else if (result.outcome === "skipped") {
          this.store.markFile(result.fileId, "skipped");
          this.counters.pending--;
        } else {
          this.store.markFile(result.fileId, "error", result.error);
          this.counters.failed++;
          this.counters.pending--;
          if (this.counters.failed <= 20) this.log.warn("file failed to index", { file: result.path, error: result.error });
        }
      }
    });
    return { bytes, parseMs };
  }
  lockOwnerAlive() {
    const owner = readOwner(this.lockPath);
    return Boolean(owner && owner.pid !== process.pid && isAlive(owner.pid) && Date.now() - owner.time < LOCK_STALE_MS);
  }
  acquireLock() {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const handle2 = openSync(this.lockPath, "wx");
        writeSync(handle2, `${process.pid} ${Date.now()}
`);
        closeSync(handle2);
        this.lockHeld = true;
        return true;
      } catch (error) {
        if (error.code !== "EEXIST") return false;
        if (this.lockOwnerAlive()) return false;
        try {
          unlinkSync(this.lockPath);
        } catch {
          return false;
        }
      }
    }
    return false;
  }
  releaseLock() {
    if (!this.lockHeld) return;
    this.lockHeld = false;
    try {
      rmSync3(this.lockPath, { force: true });
    } catch {
    }
  }
};
function readOwner(path) {
  try {
    const [pid, time] = readFileSync4(path, "utf8").trim().split(/\s+/);
    return { pid: Number(pid), time: Number(time) };
  } catch {
    return void 0;
  }
}
function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}
function chunk(items, size) {
  const result = [];
  for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size));
  return result;
}
function add(a, b) {
  return { bytes: a.bytes + b.bytes, parseMs: a.parseMs + b.parseMs };
}
function sleep(ms) {
  return new Promise((resolve3) => setTimeout(resolve3, ms));
}
function describe4(error) {
  return error instanceof Error ? error.message : String(error);
}
function isAbsolutePath(path) {
  return isAbsolute3(path) || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\");
}
function labelKey(name2) {
  return process.platform === "win32" ? name2.toLowerCase() : name2;
}
function uniqueRoots(candidates) {
  const roots = [];
  const seen = /* @__PURE__ */ new Set();
  for (const candidate of candidates) {
    const normalized = normalizeRoot(candidate);
    const key = labelKey(toPosix(normalized).replace(/\/+$/, ""));
    if (seen.has(key)) continue;
    seen.add(key);
    roots.push(normalized);
  }
  return roots;
}
function buildLabelRoots(roots) {
  const counts = /* @__PURE__ */ new Map();
  for (const root of roots) {
    const key = labelKey(basename(root));
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const map = /* @__PURE__ */ new Map();
  for (const root of roots) {
    const key = labelKey(basename(root));
    if (counts.get(key) === 1) map.set(key, root);
  }
  return map;
}
function mergeScans(scans, roots, multiRoot, started) {
  const files = [];
  const others = [];
  const seenFiles = /* @__PURE__ */ new Set();
  const seenOthers = /* @__PURE__ */ new Set();
  let tooLarge = 0;
  let viaGit = false;
  for (let index = 0; index < scans.length; index++) {
    const result = scans[index];
    const root = roots[index];
    tooLarge += result.tooLarge;
    if (result.via === "git") viaGit = true;
    for (const file of result.files) {
      const stored = multiRoot ? toPosix(file.absPath) : file.path;
      if (seenFiles.has(stored)) continue;
      seenFiles.add(stored);
      files.push({ ...file, path: stored });
    }
    for (const other of result.others) {
      const stored = multiRoot ? toPosix(join9(root, other)) : other;
      if (seenFiles.has(stored) || seenOthers.has(stored)) continue;
      seenOthers.add(stored);
      others.push(stored);
    }
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  others.sort();
  return { files, others, tooLarge, via: viaGit ? "git" : "walk", durationMs: Date.now() - started };
}

// src/projects/zcode-projects.ts
import { statSync as statSync3 } from "node:fs";
import { homedir } from "node:os";
import { join as join10 } from "node:path";
import { DatabaseSync as DatabaseSync3 } from "node:sqlite";
function zcodeProjectDbPath() {
  const override = process.env.ZCODE_CODE_INDEX_PROJECT_DB?.trim();
  if (override) return override;
  return join10(homedir(), ".zcode", "v2", "tasks-index.sqlite");
}
var cache;
function isRecord2(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function readZcodeProjects(dbPath = zcodeProjectDbPath()) {
  let stamp;
  try {
    const stat2 = statSync3(dbPath);
    const wal = statSync3(`${dbPath}-wal`, { throwIfNoEntry: false });
    stamp = `${stat2.mtimeMs}:${stat2.size}:${wal?.mtimeMs ?? 0}:${wal?.size ?? 0}`;
  } catch {
    return [];
  }
  if (cache && cache.path === dbPath && cache.stamp === stamp) {
    return cache.projects;
  }
  let db;
  try {
    try {
      db = new DatabaseSync3(dbPath, { readOnly: true });
    } catch {
      db = new DatabaseSync3(dbPath);
    }
    db.exec("PRAGMA busy_timeout = 500");
    const rows = db.prepare(
      `SELECT p.project_id, p.name, p.pinned, p.updated_at, p.deleted, r.root_path, r.is_primary, r.position
         FROM projects p
         LEFT JOIN project_roots r ON r.project_id = p.project_id
         WHERE p.deleted = 0 AND p.host_id = 'local'
         ORDER BY p.position, p.project_id, r.position, r.root_path`
    ).all();
    const byId = /* @__PURE__ */ new Map();
    for (const row of rows) {
      if (!isRecord2(row)) continue;
      const id = String(row.project_id ?? "");
      if (!id) continue;
      let project = byId.get(id);
      if (!project) {
        project = {
          id,
          name: typeof row.name === "string" && row.name ? row.name : id,
          roots: [],
          updatedAt: Number(row.updated_at ?? 0) || 0,
          pinned: Number(row.pinned ?? 0) === 1
        };
        byId.set(id, project);
      }
      const rootPath = typeof row.root_path === "string" ? row.root_path : "";
      if (rootPath) {
        project.roots.push({
          rootPath: normalizeRoot(rootPath),
          isPrimary: Number(row.is_primary ?? 0) === 1,
          position: Number(row.position ?? 0) || 0
        });
      }
    }
    const projects = [...byId.values()];
    cache = { path: dbPath, stamp, projects };
    return projects;
  } catch {
    return [];
  } finally {
    try {
      db?.close();
    } catch {
    }
  }
}
function rootCompareKey(root) {
  const normalized = toPosix(normalizeRoot(root)).replace(/\/+$/, "");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}
function findZcodeProjectByRoot(root, dbPath = zcodeProjectDbPath()) {
  const target = rootCompareKey(root);
  let best;
  for (const project of readZcodeProjects(dbPath)) {
    let score = 0;
    for (const entry of project.roots) {
      if (rootCompareKey(entry.rootPath) !== target) continue;
      score = Math.max(score, entry.isPrimary ? 2 : 1);
    }
    if (score === 0) continue;
    if (!best || score > best.score || score === best.score && project.updatedAt > best.project.updatedAt) {
      best = { project, score };
    }
  }
  return best?.project;
}
function orderedProjectRoots(project) {
  const seen = /* @__PURE__ */ new Set();
  return project.roots.slice().sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || a.position - b.position || a.rootPath.localeCompare(b.rootPath)).filter((entry) => {
    const key = rootCompareKey(entry.rootPath);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map((entry) => ({ root: normalizeRoot(entry.rootPath), isPrimary: entry.isPrimary }));
}

// src/projects/context.ts
function resolveProjectForRoot(root, dataDir, options = {}) {
  const normalized = normalizeRoot(root);
  const project = findZcodeProjectByRoot(normalized, options.projectDbPath);
  if (project) {
    const ordered = orderedProjectRoots(project);
    if (ordered.length > 0) {
      const primary = ordered.find((entry) => entry.isPrimary)?.root ?? ordered[0].root;
      const roots = [primary, ...ordered.map((entry) => entry.root).filter((entry) => entry !== primary)];
      const rootKeys = roots.map((entry) => projectKey(entry));
      return {
        root: normalized,
        rootKey: projectKey(normalized),
        projectId: project.id,
        name: project.name,
        primaryRoot: primary,
        roots,
        // Index directories stay keyed by the primary source folder (matching the
        // session working directory and existing 0.1/0.2 data); additional roots live
        // in the same database as absolute paths.
        indexKey: projectKey(primary),
        enabled: isProjectEnabledFor(dataDir, project.id, rootKeys)
      };
    }
  }
  const rootKey = projectKey(normalized);
  return {
    root: normalized,
    rootKey,
    projectId: null,
    name: projectLabel(normalized),
    primaryRoot: null,
    roots: [normalized],
    indexKey: rootKey,
    enabled: isProjectEnabledFor(dataDir, null, [rootKey])
  };
}
function projectIndexSignature(resolved) {
  return `${resolved.indexKey}
${resolved.primaryRoot ?? ""}
${resolved.roots.join("\n")}`;
}

// src/projects/registry.ts
import { readFileSync as readFileSync5 } from "node:fs";
import { join as join11 } from "node:path";
var REGISTRY_FILE = "projects.jsonl";
function registryPath(dataDir) {
  return join11(dataDir, REGISTRY_FILE);
}
function parseEntry(line) {
  try {
    const raw = JSON.parse(line);
    if (typeof raw !== "object" || raw === null) return void 0;
    const value = raw;
    if (typeof value.key !== "string" || typeof value.root !== "string" || !value.key || !value.root) return void 0;
    return {
      key: value.key,
      root: value.root,
      label: typeof value.label === "string" && value.label ? value.label : projectLabel(value.root),
      ...typeof value.lastOpened === "string" ? { lastOpened: value.lastOpened } : {}
    };
  } catch {
    return void 0;
  }
}
function readRegistry(dataDir) {
  let text = "";
  try {
    text = readFileSync5(registryPath(dataDir), "utf8");
  } catch {
    return [];
  }
  const byKey = /* @__PURE__ */ new Map();
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const entry = parseEntry(line);
    if (entry) byKey.set(entry.key, entry);
  }
  return [...byKey.values()];
}
function registerProjectSync(dataDir, root) {
  const normalized = normalizeRoot(root);
  const key = projectKey(normalized);
  const entry = {
    key,
    root: normalized,
    label: projectLabel(normalized),
    lastOpened: (/* @__PURE__ */ new Date()).toISOString()
  };
  try {
    const kept = readRegistry(dataDir).filter((item) => item.key !== key);
    const lines = [...kept.map((item) => JSON.stringify(item)), JSON.stringify(entry)];
    writeFileAtomicSync(registryPath(dataDir), `${lines.join("\n")}
`);
  } catch {
  }
  return entry;
}

// src/admin/service.ts
var SUMMARY_FAILURE_COOLDOWN_MS = 3e4;
var UPDATE_TIMEOUT_MS = 10 * 6e4;
var JOB_POLL_MS = 200;
function zcodeEntry(project) {
  const ordered = orderedProjectRoots(project);
  if (ordered.length === 0) return void 0;
  const primary = ordered.find((item) => item.isPrimary)?.root ?? ordered[0].root;
  const roots = ordered.map((item) => ({
    root: item.root,
    key: projectKey(item.root),
    isPrimary: normalizeRoot(item.root) === normalizeRoot(primary),
    exists: isDirectory(item.root)
  }));
  if (!roots.some((item) => item.isPrimary)) roots[0].isPrimary = true;
  return {
    key: `zcode:${project.id}`,
    projectId: project.id,
    name: project.name || basename2(primary),
    roots,
    root: primary,
    indexKey: projectKey(primary),
    registered: false,
    lastOpened: null,
    legacy: false,
    current: false,
    focused: false
  };
}
var IndexAdminService = class {
  dataDir;
  workerPath;
  log;
  projectDbPath;
  summaryWorkerPath;
  syncSummaryMaxBytes;
  jobs = /* @__PURE__ */ new Map();
  lastJobs = /* @__PURE__ */ new Map();
  workspaces = [];
  visible = /* @__PURE__ */ new Map();
  warming = false;
  disposed = false;
  summaryWorker = null;
  summaryQueue = [];
  summaryInFlight = null;
  summaryFailedAt = /* @__PURE__ */ new Map();
  constructor(options) {
    this.dataDir = options.dataDir;
    this.workerPath = options.workerPath ?? join12(options.pluginRoot, "index-worker.mjs");
    this.log = options.log ?? noopLogger;
    this.projectDbPath = options.projectDbPath;
    this.summaryWorkerPath = options.summaryWorkerPath;
    this.syncSummaryMaxBytes = options.syncSummaryMaxBytes ?? SUMMARY_SYNC_MAX_BYTES;
  }
  /** One update per visible project, even when several sessions show different roots of it. */
  setVisibleWorkspaces(workspaces) {
    if (this.disposed) return;
    this.workspaces = workspaces;
    const next = /* @__PURE__ */ new Map();
    for (const { root } of [...workspaces].sort((a, b) => Number(!!b.focused) - Number(!!a.focused))) {
      if (!isAbsolute4(root) || !isDirectory(root)) continue;
      const project = resolveProjectForRoot(root, this.dataDir, { projectDbPath: this.projectDbPath });
      if (!project.enabled || next.has(project.indexKey)) continue;
      const previous = this.visible.get(project.indexKey);
      const signature = projectIndexSignature(project);
      next.set(project.indexKey, { root, signature, pending: previous?.signature !== signature || previous.pending });
    }
    this.visible = next;
    if (!this.warming) void this.warmVisibleProjects();
  }
  /** Serialize automatic jobs so opening multiple tabs does not spawn a worker pool per tab. */
  async warmVisibleProjects() {
    this.warming = true;
    try {
      for (; ; ) {
        const item = [...this.visible.values()].find((entry) => entry.pending);
        if (!item) return;
        item.pending = false;
        try {
          const project = resolveProjectForRoot(item.root, this.dataDir, { projectDbPath: this.projectDbPath });
          if (!project.enabled || !isDirectory(item.root) || readControlCommand(projectDirOf(this.dataDir, project.indexKey))) continue;
          if (!project.projectId) registerProjectSync(this.dataDir, item.root);
          const key = project.projectId ? `zcode:${project.projectId}` : `folder:${project.indexKey}`;
          this.log.info("warming visible project", { key });
          this.startUpdate(key);
          await this.jobs.get(key)?.done;
        } catch (error) {
          this.log.warn("visible project warm-up failed", { root: item.root, error: describe5(error) });
        }
      }
    } finally {
      this.warming = false;
    }
  }
  /**
   * Statistics for the panel: reads the small summary cache or summarizes small
   * databases inline; large uncached databases are queued to the background
   * worker and reported as pending in the meantime, keeping the host responsive.
   */
  summaryOf(projectDir) {
    const summary = readIndexSummary(projectDir, { syncMaxBytes: this.syncSummaryMaxBytes });
    if (summary.statsPending) this.queueSummary(projectDir);
    return summary;
  }
  queueSummary(projectDir) {
    if (!this.summaryWorkerPath) return;
    if (this.summaryInFlight === projectDir || this.summaryQueue.includes(projectDir)) return;
    const failedAt = this.summaryFailedAt.get(projectDir);
    if (failedAt !== void 0 && Date.now() - failedAt < SUMMARY_FAILURE_COOLDOWN_MS) return;
    this.summaryQueue.push(projectDir);
    this.pumpSummaryWorker();
  }
  pumpSummaryWorker() {
    if (this.summaryInFlight !== null || this.summaryQueue.length === 0) return;
    if (!this.summaryWorkerPath) {
      this.summaryQueue.length = 0;
      return;
    }
    const worker = this.ensureSummaryWorker();
    if (!worker) {
      this.summaryQueue.length = 0;
      return;
    }
    const projectDir = this.summaryQueue.shift();
    this.summaryInFlight = projectDir;
    try {
      worker.postMessage({ projectDir });
    } catch (error) {
      this.log.warn("summary worker post failed", { projectDir, error: describe5(error) });
      this.summaryFailedAt.set(projectDir, Date.now());
      this.summaryInFlight = null;
      this.dropSummaryWorker(worker);
      this.pumpSummaryWorker();
    }
  }
  ensureSummaryWorker() {
    if (this.summaryWorker) return this.summaryWorker;
    if (!this.summaryWorkerPath) return null;
    let worker;
    try {
      worker = new Worker2(this.summaryWorkerPath);
    } catch (error) {
      this.log.warn("summary worker start failed", { error: describe5(error) });
      return null;
    }
    worker.on("message", (message) => {
      if (this.summaryWorker !== worker) return;
      const projectDir = typeof message?.projectDir === "string" ? message.projectDir : this.summaryInFlight;
      if (projectDir) {
        if (message?.ok === false) {
          this.summaryFailedAt.set(projectDir, Date.now());
          if (message.error) this.log.warn("summary worker failed", { projectDir, error: message.error });
        } else {
          this.summaryFailedAt.delete(projectDir);
        }
      }
      this.summaryInFlight = null;
      this.pumpSummaryWorker();
    });
    worker.on("error", (error) => {
      if (this.summaryWorker !== worker) return;
      this.log.warn("summary worker error", { error: describe5(error) });
      this.dropSummaryWorker(worker);
      this.pumpSummaryWorker();
    });
    worker.on("exit", (code) => {
      if (this.summaryWorker !== worker) return;
      this.summaryWorker = null;
      if (this.summaryInFlight !== null) {
        this.summaryFailedAt.set(this.summaryInFlight, Date.now());
        this.summaryInFlight = null;
      }
      if (code !== 0) this.log.warn("summary worker exited", { code });
      this.pumpSummaryWorker();
    });
    worker.unref?.();
    this.summaryWorker = worker;
    return worker;
  }
  dropSummaryWorker(worker) {
    const current = this.summaryWorker === worker;
    if (current) this.summaryWorker = null;
    if (current && this.summaryInFlight !== null) {
      this.summaryFailedAt.set(this.summaryInFlight, Date.now());
      this.summaryInFlight = null;
    }
    try {
      void worker.terminate();
    } catch {
    }
  }
  list(currentWorkspaces2 = []) {
    const settings2 = readSettings(this.dataDir);
    const entries = /* @__PURE__ */ new Map();
    const byRoot = /* @__PURE__ */ new Map();
    const addRoot = (entry, root) => {
      const compare = rootCompareKey(root);
      const owners = byRoot.get(compare) ?? [];
      if (!owners.includes(entry)) owners.push(entry);
      byRoot.set(compare, owners);
    };
    for (const project of readZcodeProjects(this.projectDbPath)) {
      const entry = zcodeEntry(project);
      if (!entry) continue;
      entries.set(entry.key, entry);
      for (const item of entry.roots) addRoot(entry, item.root);
    }
    for (const reg of readRegistry(this.dataDir)) {
      const root = normalizeRoot(reg.root);
      const compare = rootCompareKey(root);
      const owners = byRoot.get(compare) ?? [];
      if (owners.length > 0) {
        const primaryOwners = owners.filter(
          (entry2) => entry2.roots.some((item) => item.isPrimary && rootCompareKey(item.root) === compare)
        );
        for (const entry2 of primaryOwners.length > 0 ? primaryOwners : owners) {
          entry2.registered = true;
          if (reg.lastOpened && (!entry2.lastOpened || reg.lastOpened > entry2.lastOpened)) entry2.lastOpened = reg.lastOpened;
        }
        continue;
      }
      const rootKey = projectKey(root);
      const key = `folder:${rootKey}`;
      let entry = entries.get(key);
      if (!entry) {
        entry = {
          key,
          projectId: null,
          name: basename2(root),
          roots: [{ root, key: rootKey, isPrimary: true, exists: isDirectory(root) }],
          root,
          indexKey: rootKey,
          registered: false,
          lastOpened: null,
          legacy: false,
          current: false,
          focused: false
        };
        entries.set(key, entry);
        addRoot(entry, root);
      }
      entry.registered = true;
      if (reg.lastOpened && (!entry.lastOpened || reg.lastOpened > entry.lastOpened)) entry.lastOpened = reg.lastOpened;
    }
    for (const workspace of currentWorkspaces2) {
      if (!workspace.root) continue;
      let root;
      try {
        root = normalizeRoot(workspace.root);
      } catch {
        continue;
      }
      const compare = rootCompareKey(root);
      const owners = byRoot.get(compare) ?? [];
      const primaryOwners = owners.filter(
        (entry2) => entry2.roots.some((item) => item.isPrimary && rootCompareKey(item.root) === compare)
      );
      const targets = primaryOwners.length > 0 ? primaryOwners : owners.length === 1 ? owners : [];
      if (targets.length > 0) {
        for (const entry2 of targets) {
          entry2.current = true;
          if (workspace.focused === true) entry2.focused = true;
        }
        continue;
      }
      const rootKey = projectKey(root);
      const key = `folder:${rootKey}`;
      let entry = entries.get(key);
      if (!entry) {
        entry = {
          key,
          projectId: null,
          name: basename2(root),
          roots: [{ root, key: rootKey, isPrimary: true, exists: isDirectory(root) }],
          root,
          indexKey: rootKey,
          registered: false,
          lastOpened: null,
          legacy: false,
          current: false,
          focused: false
        };
        entries.set(key, entry);
        addRoot(entry, root);
      }
      entry.current = true;
      if (workspace.focused === true) entry.focused = true;
    }
    const ownedIndexKeys = new Set([...entries.values()].map((entry) => entry.indexKey));
    let dirs = [];
    try {
      dirs = readdirSync(join12(this.dataDir, "projects"), { withFileTypes: true }).filter((item) => item.isDirectory()).map((item) => item.name);
    } catch {
      dirs = [];
    }
    for (const dir of dirs) {
      if (ownedIndexKeys.has(dir)) continue;
      const projectDir = projectDirOf(this.dataDir, dir);
      const summary = this.summaryOf(projectDir);
      const root = summary.projectRoot ? normalizeRoot(summary.projectRoot) : "";
      entries.set(`legacy:${dir}`, {
        key: `legacy:${dir}`,
        projectId: null,
        name: root ? basename2(root) : dir,
        roots: root ? [{ root, key: projectKey(root), isPrimary: true, exists: isDirectory(root) }] : [],
        root,
        indexKey: dir,
        registered: false,
        lastOpened: null,
        legacy: true,
        current: false,
        focused: false
      });
    }
    const projects = [];
    for (const entry of entries.values()) {
      const projectDir = projectDirOf(this.dataDir, entry.indexKey);
      const summary = this.summaryOf(projectDir);
      const running = this.jobs.get(entry.key);
      const job = running ? cloneJob(running.snapshot) : cloneJobOrNull(this.lastJobs.get(entry.key));
      const stats = job && job.status === "running" ? {
        ...summary,
        exists: true,
        filesTotal: job.filesDiscovered || summary.filesTotal,
        filesIndexed: job.filesIndexed,
        filesPending: job.filesPending,
        filesFailed: job.filesFailed,
        symbols: job.symbols,
        refs: job.refs,
        docSections: job.docSections
      } : summary;
      const rootKeys = entry.roots.map((item) => item.key);
      const enabled = entry.projectId ? projectEnabledFromSettings(settings2, entry.projectId, rootKeys) : entry.roots[0] ? projectEnabledFromSettings(settings2, null, [entry.roots[0].key]) : true;
      projects.push({
        key: entry.key,
        projectId: entry.projectId,
        name: entry.name,
        roots: entry.roots,
        root: entry.root,
        enabled,
        current: entry.current,
        focused: entry.focused,
        registered: entry.registered,
        lastOpened: entry.lastOpened,
        legacy: entry.legacy,
        indexExists: summary.exists,
        pendingDelete: Boolean(readControlCommand(projectDir)),
        stats,
        job
      });
    }
    projects.sort((a, b) => {
      if (a.focused !== b.focused) return a.focused ? -1 : 1;
      if (a.current !== b.current) return a.current ? -1 : 1;
      const aRunning = a.job?.status === "running";
      const bRunning = b.job?.status === "running";
      if (aRunning !== bRunning) return aRunning ? -1 : 1;
      if (a.legacy !== b.legacy) return a.legacy ? 1 : -1;
      const aOpened = a.lastOpened ?? "";
      const bOpened = b.lastOpened ?? "";
      if (aOpened !== bOpened) return bOpened.localeCompare(aOpened);
      return a.name.localeCompare(b.name);
    });
    return projects;
  }
  async setEnabled(key, enabled) {
    const entry = this.resolveEntry(key);
    if (entry.projectId) {
      setProjectEnabledFor(
        this.dataDir,
        { projectId: entry.projectId, roots: entry.roots.map((item) => item.root).filter(Boolean) },
        enabled
      );
    } else if (entry.roots[0]) {
      setProjectEnabledFor(this.dataDir, { projectId: null, roots: [entry.roots[0].root] }, enabled);
    }
    if (!enabled) await this.cancelJob(entry.key);
    this.setVisibleWorkspaces(this.workspaces);
    return { key: entry.key, enabled };
  }
  startUpdate(key) {
    const entry = this.resolveEntry(key);
    const running = this.jobs.get(entry.key);
    if (running) return cloneJob(running.snapshot);
    const roots = entry.roots.map((item) => item.root).filter(Boolean);
    if (roots.length === 0) throw new Error("This project has no source folders.");
    if (!roots.some(isDirectory)) {
      throw new Error(`None of the project's source folders exist: ${roots.join(", ")}`);
    }
    const snapshot = {
      key: entry.key,
      status: "running",
      phase: "starting",
      startedAt: Date.now(),
      finishedAt: null,
      filesDiscovered: 0,
      filesIndexed: 0,
      filesPending: 0,
      filesFailed: 0,
      symbols: 0,
      refs: 0,
      docSections: 0,
      progress: null,
      error: null
    };
    const job = { snapshot, cancelled: false, pipeline: null, done: Promise.resolve() };
    this.jobs.set(entry.key, job);
    this.lastJobs.delete(entry.key);
    job.done = this.runUpdate(job, entry);
    return cloneJob(snapshot);
  }
  async deleteProject(key) {
    const entry = this.resolveEntry(key);
    await this.setEnabled(entry.key, false);
    this.lastJobs.delete(entry.key);
    const projectDir = projectDirOf(this.dataDir, entry.indexKey);
    const result = deleteIndexFiles(projectDir);
    if (result.ok) {
      clearControlCommand(projectDir);
      this.log.info("deleted project index", { key: entry.key, projectDir });
      return { key: entry.key, deleted: true, pending: false };
    }
    writeControlCommand(projectDir, "delete");
    this.log.info("deferred project index delete", { key: entry.key, projectDir, error: result.error });
    return { key: entry.key, deleted: false, pending: true, error: result.error };
  }
  async dispose() {
    this.disposed = true;
    this.visible.clear();
    this.workspaces = [];
    for (const job of this.jobs.values()) job.cancelled = true;
    this.summaryQueue.length = 0;
    const worker = this.summaryWorker;
    this.summaryWorker = null;
    this.summaryInFlight = null;
    if (worker) {
      try {
        await worker.terminate();
      } catch {
      }
    }
    await Promise.all([...this.jobs.values()].map((job) => job.done.catch(() => void 0)));
  }
  resolveEntry(key) {
    const normalized = requireKey(key);
    if (normalized.startsWith("zcode:")) {
      const projectId = normalized.slice("zcode:".length);
      const project = readZcodeProjects(this.projectDbPath).find((item) => item.id === projectId);
      const entry = project ? zcodeEntry(project) : void 0;
      if (!entry) throw new Error(`Unknown ZCode project: ${projectId}`);
      return entry;
    }
    if (normalized.startsWith("folder:")) {
      const rootKey = normalized.slice("folder:".length);
      const reg = readRegistry(this.dataDir).find((item) => item.key === rootKey);
      const summary = this.summaryOf(projectDirOf(this.dataDir, rootKey));
      const root = reg ? normalizeRoot(reg.root) : summary.projectRoot ? normalizeRoot(summary.projectRoot) : "";
      if (!root) throw new Error(`Unknown folder project: ${normalized}. Open it once in ZCode first.`);
      return {
        key: normalized,
        projectId: null,
        name: basename2(root),
        roots: [{ root, key: rootKey, isPrimary: true, exists: isDirectory(root) }],
        root,
        indexKey: rootKey,
        registered: Boolean(reg),
        lastOpened: reg?.lastOpened ?? null,
        legacy: false,
        current: false,
        focused: false
      };
    }
    if (normalized.startsWith("legacy:")) {
      const dir = normalized.slice("legacy:".length);
      const summary = this.summaryOf(projectDirOf(this.dataDir, dir));
      const root = summary.projectRoot ? normalizeRoot(summary.projectRoot) : "";
      return {
        key: normalized,
        projectId: null,
        name: root ? basename2(root) : dir,
        roots: root ? [{ root, key: projectKey(root), isPrimary: true, exists: isDirectory(root) }] : [],
        root,
        indexKey: dir,
        registered: false,
        lastOpened: null,
        legacy: true,
        current: false,
        focused: false
      };
    }
    throw new Error(`Unknown project: ${normalized}`);
  }
  async cancelJob(key) {
    const job = this.jobs.get(key);
    if (!job) return;
    job.cancelled = true;
    try {
      await job.done;
    } catch {
    }
  }
  async runUpdate(job, entry) {
    const key = job.snapshot.key;
    const projectDir = projectDirOf(this.dataDir, entry.indexKey);
    const roots = entry.roots.map((item) => normalizeRoot(item.root)).filter(Boolean);
    const primary = normalizeRoot(entry.root || roots[0]);
    const extraRoots = roots.filter((root) => root !== primary);
    let pipeline = null;
    try {
      pipeline = await IndexPipeline.open({
        root: primary,
        extraRoots,
        storePath: join12(projectDir, "index.sqlite"),
        lockPath: join12(projectDir, "index.lock"),
        workerPath: this.workerPath,
        log: this.log
      });
      job.pipeline = pipeline;
      if (job.cancelled) return;
      await pipeline.ensureFresh({ maxWaitMs: 0 });
      const deadline = Date.now() + UPDATE_TIMEOUT_MS;
      let lastPump = 0;
      while (!job.cancelled) {
        const status = pipeline.status();
        const counts = pipeline.store.counts();
        job.snapshot.filesDiscovered = counts.files;
        job.snapshot.filesIndexed = counts.indexed;
        job.snapshot.filesPending = counts.pending;
        job.snapshot.filesFailed = counts.failed;
        job.snapshot.symbols = counts.symbols;
        job.snapshot.refs = counts.refs;
        job.snapshot.docSections = counts.sections;
        job.snapshot.progress = status.indexing ? { done: status.indexing.done, total: status.indexing.total, filesPerSecond: status.indexing.filesPerSecond } : null;
        job.snapshot.phase = status.error ? "error" : status.state === "ready" && counts.pending > 0 ? "waiting" : status.state;
        if (status.error) throw new Error(status.error);
        if (counts.pending === 0 && !status.indexing && status.state !== "scanning") break;
        if (Date.now() > deadline) throw new Error("Indexing did not finish within 10 minutes");
        if (!status.indexing && status.lock !== "self" && Date.now() - lastPump >= 750) {
          lastPump = Date.now();
          pipeline.pump();
        }
        await delay(JOB_POLL_MS);
      }
    } catch (error) {
      if (!job.cancelled) {
        job.snapshot.status = "error";
        job.snapshot.phase = "error";
        job.snapshot.error = describe5(error);
        this.log.error("admin update failed", { key, error: describe5(error) });
      }
    } finally {
      const current = job.pipeline;
      job.pipeline = null;
      if (current) {
        try {
          await current.close();
        } catch (error) {
          this.log.warn("closing admin pipeline failed", { key, error: describe5(error) });
          try {
            current.disposeSync();
          } catch {
          }
        }
      }
      if (this.jobs.get(key) === job) this.jobs.delete(key);
      if (job.cancelled) {
        this.lastJobs.delete(key);
      } else {
        if (job.snapshot.status === "running") {
          job.snapshot.status = "done";
          job.snapshot.phase = "ready";
        }
        job.snapshot.finishedAt = Date.now();
        job.snapshot.progress = null;
        this.lastJobs.set(key, cloneJob(job.snapshot));
      }
    }
  }
};
function requireKey(key) {
  const normalized = typeof key === "string" ? key.trim() : "";
  if (!normalized || normalized.length > 200) throw new Error("Invalid project key");
  return normalized;
}
function cloneJob(job) {
  return { ...job, progress: job.progress ? { ...job.progress } : null };
}
function cloneJobOrNull(job) {
  return job ? cloneJob(job) : null;
}
function isDirectory(path) {
  try {
    return statSync4(path).isDirectory();
  } catch {
    return false;
  }
}
function delay(ms) {
  return new Promise((resolve3) => setTimeout(resolve3, ms));
}
function describe5(error) {
  return error instanceof Error ? error.message : String(error);
}

// src/usage/store.ts
import { randomUUID as randomUUID2 } from "node:crypto";
import { existsSync as existsSync4, mkdirSync as mkdirSync2 } from "node:fs";
import { join as join13 } from "node:path";
import { DatabaseSync as DatabaseSync4 } from "node:sqlite";

// src/usage/common.ts
var DAY = 864e5;
var TOOLS = [
  "search_text",
  "search_file",
  "search_docs",
  "search_symbol",
  "read_symbol",
  "find_references",
  "analyze_calls",
  "get_symbol_at",
  "get_file_structure"
];
var PREFIXES = ["mcp__plugin_zcode-code-index_code-index__", "mcp__code-index__"];
var HOST_TOOLS = /* @__PURE__ */ new Map();
for (const prefix of PREFIXES) {
  for (const tool of [...TOOLS, "index_status"]) HOST_TOOLS.set(prefix + tool, tool);
}

// src/usage/store.ts
var RETENTION = 7 * DAY;
var usagePath = (dir) => join13(dir, "usage.sqlite");
function settings(db) {
  const row = db.prepare("SELECT * FROM usage_settings WHERE id=1").get();
  if (!row || typeof row.salt !== "string" || typeof row.generation !== "string") throw new Error("usage settings unavailable");
  return row;
}
function changeUsage(dir, action) {
  const path = usagePath(dir);
  if (action !== true && !existsSync4(path)) return;
  let db;
  try {
    mkdirSync2(dir, { recursive: true });
    const fresh = !existsSync4(path);
    db = new DatabaseSync4(path, { timeout: 300 });
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON; BEGIN IMMEDIATE");
    if (fresh) {
      db.exec(`
        CREATE TABLE usage_settings (id INTEGER PRIMARY KEY, enabled INTEGER, salt TEXT, generation TEXT);
        CREATE TABLE events (
          at INTEGER, turn TEXT, scope TEXT, name TEXT, outcome TEXT, duration INTEGER, bytes INTEGER,
          truncated INTEGER, partial INTEGER, stale INTEGER, trackable INTEGER, recovered INTEGER, member INTEGER,
          enabled INTEGER, guided INTEGER
        ) STRICT;
        CREATE INDEX events_at ON events(at);
      `);
      db.prepare("INSERT INTO usage_settings VALUES (1, 0, ?, ?)").run(randomUUID2(), randomUUID2());
    }
    const previous = settings(db);
    if (!("since" in previous)) db.exec("ALTER TABLE usage_settings ADD COLUMN since INTEGER");
    if (action === "clear") {
      db.exec("DELETE FROM events");
      db.prepare("UPDATE usage_settings SET salt=?, generation=?, since=? WHERE id=1").run(randomUUID2(), randomUUID2(), Date.now());
    } else {
      db.prepare("UPDATE usage_settings SET enabled=?, generation=?, since=? WHERE id=1").run(Number(action), randomUUID2(), previous.enabled && action && previous.since || Date.now());
      prune(db);
    }
    db.exec("COMMIT");
  } catch {
    throw new Error("Usage storage unavailable");
  } finally {
    db?.close();
  }
}
function prune(db) {
  db.prepare("DELETE FROM events WHERE at < ?").run(Date.now() - RETENTION);
}

// src/extension/main.ts
var service;
var workspaceSubscription;
async function activate(ctx) {
  if (service) await deactivate();
  const dataDir = ctx.extension.dataPath;
  const log = createLogger(join14(dataDir, "logs", "index.log"), "admin");
  const admin = new IndexAdminService({
    dataDir,
    pluginRoot: ctx.extension.path,
    log,
    summaryWorkerPath: join14(ctx.extension.path, "summary-worker.mjs")
  });
  service = admin;
  const tool = (description, inputSchema, handler) => ({
    description,
    inputSchema,
    run: async (rawInput) => {
      const input = isRecord3(rawInput) ? rawInput : {};
      try {
        return { ok: true, ...asRecord(await handler(input)) ?? {} };
      } catch (error) {
        const message = describe6(error);
        log.warn("view tool failed", { description, error: message });
        return { ok: false, error: message };
      }
    }
  });
  ctx.views.register("index-manager", {
    entry: "./extension-view-index-manager.js",
    tools: {
      usage_report: tool(
        "Read an offline usage snapshot for this device",
        { type: "object", properties: { days: { type: "integer", enum: [1, 7, 30] } } },
        ({ days = 30 }) => {
          if (days !== 1 && days !== 7 && days !== 30) throw new Error("Invalid range");
          return loadUsage(ctx.extension.path, dataDir, days);
        }
      ),
      set_usage_enabled: tool(
        "Opt in or out of local plugin statistics",
        { type: "object", properties: { enabled: { type: "boolean" } }, required: ["enabled"] },
        ({ enabled }) => {
          if (typeof enabled !== "boolean") throw new Error("Invalid switch");
          changeUsage(dataDir, enabled);
        }
      ),
      clear_usage: tool(
        "Clear only local plugin statistics",
        { type: "object", properties: {} },
        () => changeUsage(dataDir, "clear")
      ),
      list_projects: tool(
        "List ZCode projects (all their source folders), standalone folders, their index switch, stats and running job",
        { type: "object", properties: {} },
        async () => ({
          projects: admin.list(await currentWorkspaces(ctx)),
          dataDir,
          now: Date.now()
        })
      ),
      set_project_enabled: tool(
        "Enable or disable code indexing for one ZCode project (applies to all of its source folders)",
        {
          type: "object",
          properties: { key: { type: "string" }, enabled: { type: "boolean" } },
          required: ["key", "enabled"]
        },
        async (input) => {
          const key = requireString(input.key, "key");
          if (typeof input.enabled !== "boolean") throw new Error("enabled must be a boolean");
          return admin.setEnabled(key, input.enabled);
        }
      ),
      update_project: tool(
        "Scan and incrementally update one project's index across all its source folders now (creates it when missing)",
        {
          type: "object",
          properties: { key: { type: "string" } },
          required: ["key"]
        },
        async (input) => ({ job: admin.startUpdate(requireString(input.key, "key")) })
      ),
      delete_project: tool(
        "Disable indexing for one project and delete its stored index covering all source folders (defers to live sessions if the database is locked)",
        {
          type: "object",
          properties: { key: { type: "string" } },
          required: ["key"]
        },
        async (input) => admin.deleteProject(requireString(input.key, "key"))
      )
    }
  });
  ctx.commands.register("open-index-manager", async () => {
    await ctx.views.open("index-manager", "app");
  });
  let revision = 0;
  const refresh = async (sessions) => {
    const request = ++revision;
    try {
      const workspaces = Array.isArray(sessions) ? workspacesOf(sessions) : await currentWorkspaces(ctx);
      if (service === admin && request === revision) admin.setVisibleWorkspaces(workspaces);
    } catch (error) {
      log.warn("workspace refresh failed", { error: describe6(error) });
    }
  };
  void refresh();
  try {
    workspaceSubscription = ctx.workbench?.onDidChange?.((event) => void refresh(event?.sessions));
  } catch (error) {
    log.warn("workspace subscription unavailable", { error: describe6(error) });
  }
  if (!workspaceSubscription && ctx.workbench?.visibleSessions) {
    let polling = false;
    const timer = setInterval(async () => {
      if (polling) return;
      polling = true;
      try {
        await refresh();
      } finally {
        polling = false;
      }
    }, 2e3);
    timer.unref?.();
    workspaceSubscription = { dispose: () => clearInterval(timer) };
  }
  log.info("extension activated", { dataDir });
  try {
    ctx.log.info(`zcode-code-index admin ready (${dataDir})`);
  } catch {
  }
}
function loadUsage(root, dir, days) {
  return new Promise((resolve3, reject) => {
    const worker = new Worker3(join14(root, "usage-worker.mjs"), { workerData: { dir, days } });
    const fail = () => reject(new Error("Usage report unavailable"));
    const timer = setTimeout(() => {
      void worker.terminate();
      fail();
    }, 1e4);
    worker.once("message", (report) => {
      worker.off("exit", fail);
      resolve3(report);
    });
    worker.once("error", fail);
    worker.once("exit", fail);
    worker.once("exit", () => clearTimeout(timer));
  });
}
async function deactivate() {
  const current = service;
  service = void 0;
  workspaceSubscription?.dispose();
  workspaceSubscription = void 0;
  await current?.dispose();
}
async function currentWorkspaces(ctx) {
  try {
    const sessions = await ctx.workbench?.visibleSessions?.();
    return Array.isArray(sessions) ? workspacesOf(sessions) : [];
  } catch {
    return [];
  }
}
function workspacesOf(sessions) {
  const byRoot = /* @__PURE__ */ new Map();
  for (const session of sessions) {
    const root = session?.workspace?.workspacePath;
    if (typeof root !== "string" || !root) continue;
    const existing = byRoot.get(root);
    if (existing) {
      if (session.focused === true) existing.focused = true;
    } else {
      byRoot.set(root, { root, focused: session.focused === true });
    }
  }
  return [...byRoot.values()];
}
function requireString(value, name2) {
  if (typeof value !== "string" || !value.trim()) throw new Error(`invalid ${name2}`);
  return value.trim();
}
function isRecord3(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function asRecord(value) {
  return isRecord3(value) ? value : void 0;
}
function describe6(error) {
  return error instanceof Error ? error.message : String(error);
}
export {
  activate,
  deactivate
};
