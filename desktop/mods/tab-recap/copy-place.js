import { layout, placement, props, window } from "herdr";
import { columnShown } from "./column-model.js";
import { MOD, ROLES } from "./constants.js";

function containsColumn(node) {
  return node?.content?.mod === MOD && node.content.props?.role === ROLES.column
    || (node?.children ?? []).some(containsColumn);
}

function shownIn(role, given, tree, frame, float) {
  if (frame?.visible === false || float?.hidden === true) return false;
  if (role !== ROLES.column || given?.overlay || !containsColumn(tree)) return true;
  return columnShown(tree);
}

export function copyShown(role) {
  const given = props();
  return shownIn(role, given, role === ROLES.column ? layout() : null, window(), given?.float ? placement() : null);
}

export function copyPlace(role) {
  const given = props();
  const tree = layout();
  const frame = window();
  const float = given?.float ? placement() : null;
  return {
    props: given,
    layout: tree ? { id: tree.id ?? null, name: tree.name ?? null } : null,
    window: frame,
    overlay: given?.overlay ?? null,
    placement: float,
    shown: shownIn(role, given, tree, frame, float),
  };
}
