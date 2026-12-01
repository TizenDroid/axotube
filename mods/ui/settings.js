// Native TV Settings entry/facade.
// Delegates declarative tree construction to ./settings/treeBuilder.js,
// row/modal rendering to ./settings/renderers.js, and SETTINGS_* action dispatch
// to ./settings/actions.js. Preserves all existing exports and behavior.
import { buildSettingsTree } from "./settings/treeBuilder.js";
import { ROOT_ID, registerNodes, renderPanel } from "./settings/renderers.js";
import { registerSettingsAction, createSettingsActionHandler } from "./settings/actions.js";

let nodes = null;
let tree = null;

function ensureNodes() {
  if (!nodes) nodes = new Map();
  return nodes;
}

function showPanel(id, update, selectedIndex) {
  renderPanel(id, update, selectedIndex, tree, ensureNodes());
}

function rebuildTree() {
  tree = buildSettingsTree();
  nodes = new Map();
  registerNodes(tree, ROOT_ID, nodes);
}

const dispatchSettingsAction = createSettingsActionHandler(ensureNodes, showPanel, rebuildTree);

// Handles the SETTINGS_* custom actions dispatched by the settings rows.
export function handleSettingsAction(action, parameters) {
  return dispatchSettingsAction(action, parameters);
}

export { buildSettingsTree, registerSettingsAction };

export default function modernUI() {
  tree = buildSettingsTree();
  nodes = new Map();
  registerNodes(tree, ROOT_ID, nodes);
  showPanel(ROOT_ID, false);
}
