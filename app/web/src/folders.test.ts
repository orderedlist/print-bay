import { test } from "node:test";
import assert from "node:assert/strict";
import { childrenOf, countIn, flatten, isWithin, pathOf } from "./folders.ts";

const folders = [
  { id: "k", name: "Kitchen", parent: null },
  { id: "h", name: "Hooks", parent: "k" },
  { id: "b", name: "bins", parent: "k" },
  { id: "g", name: "Garage", parent: null },
  { id: "s", name: "Small", parent: "h" },
];

test("children sort by name, ignoring case", () => {
  assert.deepEqual(childrenOf(folders, "k").map((f) => f.name), ["bins", "Hooks"]);
  assert.deepEqual(childrenOf(folders, null).map((f) => f.name), ["Garage", "Kitchen"]);
});

test("flatten walks the tree in order with depths", () => {
  assert.deepEqual(flatten(folders).map(({ folder, depth }) => `${depth}${folder.id}`), ["0g", "0k", "1b", "1h", "2s"]);
});

test("pathOf names a folder from the top", () => {
  assert.equal(pathOf(folders, "s"), "Kitchen / Hooks / Small");
  assert.equal(pathOf(folders, null), "");
});

test("isWithin includes the folder itself and its ancestors only", () => {
  assert.ok(isWithin(folders, "s", "k"));
  assert.ok(isWithin(folders, "k", "k"));
  assert.ok(!isWithin(folders, "k", "s"));
  assert.ok(!isWithin(folders, null, "k"));
});

test("isWithin stops on a cycle", () => {
  const loop = [{ id: "a", name: "A", parent: "b" }, { id: "b", name: "B", parent: "a" }];
  assert.ok(!isWithin(loop, "a", "z"));
});

test("countIn counts subfolders' models too", () => {
  assert.equal(countIn(folders, ["s", "h", "b", "g", null], "k"), 3);
  assert.equal(countIn(folders, ["s", "h", "b", "g", null], "h"), 2);
});
