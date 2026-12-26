import { findMatches } from "./matches.js";
import { formatSnapshot, inactiveDuration, isInactive } from "./snapshot-format.js";

const byId = (id) => document.getElementById(id);
const search = byId("search");
const filter = byId("filter");
const sort = byId("sort");
const notice = byId("notice");
const content = byId("content");
const status = byId("action-status");
const editor = byId("editor");
const editorText = byId("editor-text");
const editorNote = byId("editor-note");
const editorSubmit = byId("editor-submit");
const editorCancel = byId("editor-cancel");
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const agentDialog = byId("agent-dialog");
const agentStart = byId("agent-start");
const agentStop = byId("agent-stop");
const agentMessage = byId("agent-status");
const pageSize = 40;
const viewButtons = [...document.querySelectorAll("[data-view]")];
const expandedTables = new Set();
const expandedDetails = new Set();

let view = "windows";
let tabs = [];
let windows = new Map();
let matches = new Map();
let notes = new Map();
let savedWindows = [];
let ready = false;
let libraryReady = false;
let tabError = "";
let libraryError = "";
let refreshTimer;
let refreshPending = false;
let editorAction;
let agentSettings;
let agentBusy = false;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text, action, { className = "", key, label } = {}) {
  const button = element("button", text, "button small " + className);
  button.type = "button";
  if (key) button.dataset.focusKey = key;
  if (label) button.setAttribute("aria-label", label);
  button.addEventListener("click", action);
  return button;
}

function title(tab) {
  return tab.title || tab.url || "Untitled tab";
}

function plural(count, singular, pluralWord = singular + "s") {
  return count + " " + (count === 1 ? singular : pluralWord);
}

function time(timestamp) {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return element("span", "—");
  const date = new Date(timestamp);
  const node = element("time", dateFormat.format(date));
  node.dateTime = date.toISOString();
  return node;
}

function report(message, error = false) {
  status.textContent = message;
  status.hidden = !message;
  status.classList.toggle("error", error);
}

function focusControl(key) {
  if (!key) return;
  const target = content.querySelector('[data-focus-key="' + CSS.escape(key) + '"]');
  (target ?? search).focus({ preventScroll: true });
}

async function request(type, fields = {}) {
  const response = await chrome.runtime.sendMessage({ type, ...fields });
  if (!response || response.error) throw new Error(response?.error || "Chrome couldn’t complete that action.");
  return response;
}

async function action(event, operation) {
  const control = event.currentTarget;
  if (control.disabled) return;
  control.disabled = true;
  report("");
  try {
    const message = await operation();
    if (message) report(message);
  } catch (error) {
    report(error.message, true);
  } finally {
    control.disabled = false;
  }
}

function showEditor(mode, target, opener) {
  const isNote = mode === "note";
  const snapshot = mode === "snapshot";
  const note = notes.get(target.noteId);
  editorAction = { mode, target, focusKey: opener.dataset.focusKey };
  byId("editor-title").textContent = isNote ? "Window notes" : snapshot ? "Save window" : "Name window";
  byId("editor-context").textContent = target.label;
  byId("editor-label").textContent = snapshot ? "Snapshot name" : "Window name";
  byId("editor-label").hidden = isNote;
  editorText.hidden = isNote;
  editorText.required = snapshot;
  editorText.value = snapshot ? target.label : target.name || "";
  editorText.placeholder = target.label;
  editorNote.hidden = !isNote;
  editorNote.value = note?.text ?? "";
  byId("editor-help").textContent = isNote
    ? "Notes stay on this Mac. You can find them in Saved after the window closes."
    : snapshot
      ? "Saves all tabs in this window, including hidden search results, plus the current note."
      : "Pin Tab Organizer in Chrome to see the short badge. Leave blank to clear the badge.";
  byId("editor-error").hidden = true;
  editorSubmit.textContent = isNote ? "Save note" : snapshot ? "Save window" : "Save name";
  editor.showModal();
  (isNote ? editorNote : editorText).focus();
  if (!isNote) editorText.select();
}

function tableMatches(tab) {
  const neighbors = matches.get(tab.id);
  const cell = element("td");
  if (!neighbors?.size) {
    cell.textContent = "—";
    return cell;
  }
  const details = element("details");
  const duplicates = [...neighbors.values()].filter(({ type }) => type === "duplicate").length;
  const similar = neighbors.size - duplicates;
  const toggle = element("summary", undefined, "match-trigger");
  toggle.dataset.focusKey = "match-" + tab.id;
  if (duplicates) toggle.append(element("span", plural(duplicates, "duplicate"), "flag duplicate"));
  if (similar) toggle.append(element("span", similar + " similar", "flag"));
  details.append(toggle);

  function fill() {
    if (details.children.length > 1) return;
    const list = element("ul", undefined, "match-list");
    for (const { tab: match, reason } of neighbors.values()) {
      const item = element("li");
      item.append(
        element("span", windows.get(match.windowId).label, "label"),
        element("strong", title(match)),
        element("span", reason, "url"),
        element("span", match.url, "url"),
      );
      list.append(item);
    }
    details.append(list);
  }

  if (expandedDetails.has(tab.id)) {
    details.open = true;
    fill();
  }
  details.addEventListener("toggle", () => {
    if (details.open) {
      expandedDetails.add(tab.id);
      fill();
    } else {
      expandedDetails.delete(tab.id);
    }
  });
  cell.append(details);
  return cell;
}

function tabRow(tab, cutoff) {
  const row = element("tr");
  const heading = element("th");
  heading.scope = "row";
  const label = windows.get(tab.windowId).label;
  const name = element("div", undefined, "tab-title");
  name.append(element("span", label, "label"), element("span", title(tab)));
  heading.append(name);
  if (tab.url && tab.title) {
    const address = element("span", tab.url, "url clamp-url");
    address.title = tab.url;
    heading.append(address);
  }
  if (tab.pinned) heading.append(element("span", "Pinned", "flag"));
  if (tab.discarded) heading.append(element("span", "Discarded", "flag"));
  if (tab.pending && !tab.discarded) heading.append(element("span", "Pending", "flag"));

  const last = element("td", undefined, "activity");
  last.append(time(tab.lastAccessed));
  if (isInactive(tab, cutoff)) {
    last.append(element("div", Math.floor((Date.now() - tab.lastAccessed) / 86400000) + " days ago", "secondary"));
  }
  const opened = element("td");
  if (tab.openedAt === null) opened.append(element("div", "First seen", "secondary"));
  opened.append(time(tab.openedAt ?? tab.firstSeen));
  const activity = element("td", undefined, "activity");
  activity.title = "Visits count tab selections. Loads count main pages that reached DOM ready.";
  activity.append(element("div", plural(tab.visits, "visit")), element("div", plural(tab.loads, "load"), "secondary"));
  const controls = element("td");
  controls.append(button("Close", (event) => action(event, async () => {
    await request("close-tab", { tabId: tab.id });
    scheduleRefresh();
    return "Closed " + title(tab) + ".";
  }), { className: "close-tab", key: "close-" + tab.id, label: "Close tab " + title(tab) }));
  row.append(heading, last, opened, activity, tableMatches(tab), controls);
  return row;
}

function tabTable(rows, cutoff, tableKey, label) {
  const wrapper = element("div", undefined, "table-scroll");
  wrapper.setAttribute("role", "region");
  wrapper.setAttribute("aria-label", label);
  wrapper.tabIndex = 0;
  wrapper.dataset.focusKey = "table-" + tableKey;
  const table = element("table", undefined, "tab-table");
  const head = element("thead");
  const labels = element("tr");
  for (const name of ["Tab", "Last active", "Opened", "Activity", "Matches", "Actions"]) {
    const heading = element("th", name);
    heading.scope = "col";
    labels.append(heading);
  }
  head.append(labels);
  const body = element("tbody");
  const shown = expandedTables.has(tableKey) ? rows : rows.slice(0, pageSize);
  for (const tab of shown) body.append(tabRow(tab, cutoff));
  table.append(head, body);
  wrapper.append(table);
  const fragment = document.createDocumentFragment();
  fragment.append(wrapper);
  if (shown.length < rows.length) {
    fragment.append(button("Show all " + rows.length + " tabs", () => {
      expandedTables.add(tableKey);
      render();
      focusControl("table-" + tableKey);
    }, { className: "more", key: "more-" + tableKey }));
  }
  return fragment;
}

function panelHeading(label, meta, controls, level = "h2") {
  const heading = element("div", undefined, "panel-head");
  const block = element("div", undefined, "panel-title");
  block.append(element(level, label), element("p", meta, "panel-meta"));
  heading.append(block);
  if (controls.length) {
    const actions = element("div", undefined, "panel-actions");
    actions.append(...controls);
    heading.append(actions);
  }
  return heading;
}

function notePreview(text) {
  const block = element("div", undefined, "note-preview");
  const snippet = element("div", undefined, "note-snippet");
  snippet.append(element("strong", "Note"), document.createTextNode(text));
  block.append(snippet);
  return block;
}

function windowPanel(window, rows, cutoff) {
  const panel = element("section", undefined, "panel");
  panel.id = "window-" + window.windowId;
  panel.tabIndex = -1;
  const count = rows.length === window.tabs.length
    ? plural(rows.length, "tab")
    : rows.length + " of " + plural(window.tabs.length, "tab");
  const oldCount = window.tabs.filter((tab) => isInactive(tab, cutoff)).length;
  const note = notes.get(window.noteId);
  const controls = [
    button(window.name ? "Rename" : "Name window", (event) => showEditor("name", window, event.currentTarget),
      { key: "name-" + window.windowId, label: "Name " + window.label }),
    button(note ? "Edit note" : "Add note", (event) => showEditor("note", window, event.currentTarget),
      { key: "note-" + window.windowId, label: "Edit note for " + window.label }),
    button("Save window", (event) => showEditor("snapshot", window, event.currentTarget),
      { className: "primary", key: "save-" + window.windowId, label: "Save " + window.label }),
  ];
  panel.append(panelHeading(window.label, count + " · " + oldCount + " inactive", controls));
  if (note) panel.append(notePreview(note.text));
  panel.append(tabTable(rows, cutoff, window.windowId, "Tabs in " + window.label));
  return panel;
}

function windowView(rows, cutoff) {
  const groups = Map.groupBy(rows, (tab) => tab.windowId);
  const layout = element("div", undefined, "window-layout");
  const index = element("nav", undefined, "window-index");
  index.setAttribute("aria-label", "Jump to window");
  index.append(element("h2", "Jump to"));
  const panels = element("div", undefined, "panel-stack");
  for (const window of windows.values()) {
    const visibleTabs = groups.get(window.windowId);
    if (!visibleTabs) continue;
    const jump = element("button");
    jump.type = "button";
    jump.dataset.focusKey = "jump-" + window.windowId;
    const diamond = element("span", undefined, "diamond");
    diamond.setAttribute("aria-hidden", "true");
    jump.append(diamond, element("span", window.label, "index-name"),
      element("span", String(visibleTabs.length), "index-count"));
    jump.addEventListener("click", () => {
      const target = byId("window-" + window.windowId);
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "start" });
    });
    index.append(jump);
    panels.append(windowPanel(window, visibleTabs, cutoff));
  }
  layout.append(index, panels);
  return layout;
}

function snapshotCard(saved) {
  const article = element("article", undefined, "panel");
  const controls = [
    button("Delete", (event) => {
      if (!confirm('Delete the saved window "' + saved.name + '"?')) return;
      action(event, async () => {
        await request("delete-snapshot", { id: saved.id });
        return "Deleted the saved window.";
      });
    }, { className: "quiet danger", key: "delete-" + saved.id, label: "Delete snapshot " + saved.name }),
    button("Reopen", (event) => action(event, async () => {
      const result = await request("restore-window", { id: saved.id });
      return "Reopened " + plural(result.count, "tab") + (result.skipped
        ? ". Chrome couldn’t reopen " + plural(result.skipped, "saved tab") + "."
        : ".");
    }), { className: "primary", key: "restore-" + saved.id, label: "Reopen " + saved.name }),
  ];
  article.append(panelHeading(saved.name, plural(saved.tabs.length, "tab") + " · Saved " + dateFormat.format(saved.savedAt), controls, "h3"));
  const body = element("div", undefined, "snapshot-content");
  if (saved.note) body.append(element("p", saved.note, "snapshot-note"));
  const details = element("details");
  const detailKey = "saved-" + saved.id;
  const summary = element("summary", "View saved tabs");
  summary.dataset.focusKey = detailKey;
  details.open = expandedDetails.has(detailKey);
  details.addEventListener("toggle", () => {
    if (details.open) expandedDetails.add(detailKey);
    else expandedDetails.delete(detailKey);
  });
  const list = element("ul", undefined, "snapshot-tabs");
  for (const tab of saved.tabs) {
    const item = element("li");
    item.append(element("strong", title(tab)));
    if (tab.url && tab.title) item.append(element("span", tab.url, "url"));
    list.append(item);
  }
  details.append(summary, list);
  body.append(details);
  article.append(body);
  return article;
}

function savedView(query) {
  const fragment = document.createDocumentFragment();
  const snapshots = savedWindows.filter((saved) =>
    [saved.name, saved.note].some((value) => value.toLowerCase().includes(query)) ||
    saved.tabs.some((tab) => [tab.title, tab.url].some((value) => value.toLowerCase().includes(query))));
  const bound = new Set([...windows.values()].map((window) => window.noteId));
  const archived = [...notes.values()].filter((note) =>
    !bound.has(note.id) && [note.name, note.text].some((value) => value.toLowerCase().includes(query)));
  const snapshotSection = element("section", undefined, "library-section");
  snapshotSection.append(element("h2", "Saved windows"));
  const grid = element("div", undefined, "saved-grid");
  for (const snapshot of snapshots) grid.append(snapshotCard(snapshot));
  snapshotSection.append(snapshots.length ? grid : element("p", query ? "No saved windows match your search." : "Save a window to keep its tabs and note here.", "empty"));
  fragment.append(snapshotSection);
  if (archived.length) {
    const section = element("section", undefined, "library-section");
    section.append(element("h2", "Notes from other windows"));
    const grid = element("div", undefined, "saved-grid");
    for (const note of archived) {
      const panel = element("article", undefined, "panel");
      const edit = button("Edit note", (event) => showEditor("note", { noteId: note.id, label: note.name }, event.currentTarget),
        { key: "archived-" + note.id, label: "Edit note for " + note.name });
      panel.append(panelHeading(note.name, dateFormat.format(note.updatedAt), [edit], "h3"));
      const body = element("div", undefined, "snapshot-content");
      body.append(element("p", note.text, "snapshot-note"));
      panel.append(body);
      grid.append(panel);
    }
    section.append(grid);
    fragment.append(section);
  }
  return fragment;
}

function matchesFilter(tab) {
  if (filter.value === "all") return true;
  if (filter.value === "discarded") return tab.discarded;
  return [...(matches.get(tab.id)?.values() ?? [])].some((match) => match.type === filter.value);
}

const comparisons = {
  recent: (a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0),
  oldest: (a, b) => (a.lastAccessed || 0) - (b.lastAccessed || 0),
  opened: (a, b) => (b.openedAt ?? -1) - (a.openedAt ?? -1),
  seen: (a, b) => b.firstSeen - a.firstSeen,
  visits: (a, b) => b.visits - a.visits,
  loads: (a, b) => b.loads - a.loads,
};

function render() {
  const focused = content.contains(document.activeElement) ? document.activeElement.dataset.focusKey : null;
  const cutoff = Date.now() - inactiveDuration;
  const old = tabs.filter((tab) => isInactive(tab, cutoff));
  if (ready) {
    byId("tab-count").textContent = tabs.length;
    byId("window-count").textContent = windows.size;
    byId("inactive-count").textContent = old.length;
  }
  const query = search.value.trim().toLowerCase();
  if (view === "saved") {
    notice.textContent = libraryError || (libraryReady ? "" : "Reading saved windows…");
    content.replaceChildren(libraryReady ? savedView(query) : document.createDocumentFragment());
  } else if (ready) {
    const source = view === "inactive" ? old : tabs;
    const comparator = view === "inactive" ? comparisons.oldest : comparisons[sort.value];
    const visible = source.filter((tab) => matchesFilter(tab) &&
      [tab.title, tab.url, windows.get(tab.windowId).label].some((value) => value.toLowerCase().includes(query)));
    visible.sort((a, b) => comparator(a, b) || title(a).localeCompare(title(b)) || a.id - b.id);
    notice.textContent = tabError || (view === "inactive"
      ? visible.length + " of " + plural(old.length, "inactive tab") + " · Based on Chrome’s last-active time"
      : visible.length + " of " + plural(tabs.length, "open tab"));
    if (!visible.length) {
      const message = view === "inactive" && !old.length
        ? "No open tabs have a known last-active time of 7 days ago or earlier."
        : "No tabs match this view.";
      content.replaceChildren(element("p", message, "empty"));
    } else if (view === "inactive") {
      const panel = element("section", undefined, "panel");
      panel.append(panelHeading("Inactive tabs", "7 days or more · Oldest activity first", []),
        tabTable(visible, cutoff, "inactive", "Inactive tabs"));
      content.replaceChildren(panel);
    } else {
      content.replaceChildren(windowView(visible, cutoff));
    }
  } else {
    notice.textContent = tabError || "Reading open windows…";
  }
  focusControl(focused);
}

function setView(next) {
  if (view === next) return;
  view = next;
  search.value = "";
  filter.value = "all";
  search.placeholder = view === "saved" ? "Search saved windows and notes" : "Search tabs or windows";
  byId("filter-control").hidden = view === "saved";
  byId("sort-control").hidden = view !== "windows";
  for (const button of viewButtons) {
    if (button.hasAttribute("aria-pressed")) button.setAttribute("aria-pressed", button.dataset.view === view);
  }
  report("");
  render();
}

function updateTabs(rows) {
  tabs = rows;
  matches = findMatches(rows);
  const groups = Map.groupBy(rows, (tab) => tab.windowId);
  const ids = [...groups.keys()].sort((a, b) => a - b);
  windows = new Map(ids.map((windowId, index) => {
    const windowTabs = groups.get(windowId);
    const { windowName: name, noteId } = windowTabs[0];
    return [windowId, { windowId, name, noteId, label: name || "Window " + (index + 1), tabs: windowTabs }];
  }));
  ready = true;
}

function updateLibrary(library) {
  savedWindows = library.savedWindows.sort((a, b) => b.savedAt - a.savedAt);
  notes = new Map(library.notes.sort((a, b) => b.updatedAt - a.updatedAt).map((note) => [note.id, note]));
  libraryReady = true;
}

async function refreshTabs() {
  try {
    updateTabs((await request("dashboard-snapshot")).tabs);
    tabError = "";
  } catch (error) {
    tabError = error.message;
  }
  render();
}

async function refreshLibrary() {
  try {
    updateLibrary(await request("library-snapshot"));
    libraryError = "";
  } catch (error) {
    libraryError = error.message;
  }
  render();
}

function scheduleRefresh() {
  if (refreshTimer !== undefined) return;
  refreshTimer = setTimeout(async () => {
    await refreshTabs();
    refreshTimer = undefined;
    if (refreshPending) {
      refreshPending = false;
      scheduleRefresh();
    }
  }, 100);
}

function tabsChanged() {
  if (refreshTimer === undefined) scheduleRefresh();
  else refreshPending = true;
}

function exportFile(data) {
  const blob = new Blob([JSON.stringify(data, null, 2) + "\n"], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "tab-organizer-" + data.exportedAt.slice(0, 10) + ".json";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

byId("export").addEventListener("click", (event) => action(event, async () => {
  const [{ tabs }, library] = await Promise.all([request("dashboard-snapshot"), request("library-snapshot")]);
  exportFile(formatSnapshot(tabs, library));
  return "Exported the current windows, saved snapshots, and notes.";
}));

async function refreshAgentStatus() {
  try {
    agentSettings = await request("agent-status");
    const { enabled, error, path, writtenAt, needsCleanup } = agentSettings;
    agentMessage.textContent = error || (enabled
      ? writtenAt ? "Last updated " + dateFormat.format(new Date(writtenAt)) + "." : "Preparing the first snapshot…"
      : "Live sharing is off.");
    agentMessage.classList.toggle("error", Boolean(error));
    byId("agent-path").textContent = path || "";
    byId("agent-path").hidden = !path;
    agentStart.textContent = enabled ? "Update now" : "Enable live access";
    agentStop.textContent = needsCleanup ? "Remove snapshot" : "Stop sharing";
    agentStop.hidden = !enabled && !needsCleanup;
  } catch (error) {
    agentMessage.textContent = error.message;
    agentMessage.classList.add("error");
  }
}

async function withAgentControls(operation) {
  if (agentBusy) return;
  agentBusy = agentStart.disabled = agentStop.disabled = true;
  try {
    await operation();
    await refreshAgentStatus();
  } catch (error) {
    agentMessage.textContent = error.message;
    agentMessage.classList.add("error");
  } finally {
    agentBusy = agentStart.disabled = agentStop.disabled = false;
  }
}

byId("agent-access").addEventListener("click", () => {
  agentDialog.showModal();
  refreshAgentStatus();
});
agentStart.addEventListener("click", () => withAgentControls(async () => {
  if (!agentSettings?.permitted && !(await chrome.permissions.request({ permissions: ["nativeMessaging"] }))) {
    throw new Error("Chrome’s native messaging permission was not granted.");
  }
  await request("agent-start");
}));
agentStop.addEventListener("click", () => withAgentControls(() => request("agent-stop")));
byId("agent-done").addEventListener("click", () => agentDialog.close());

byId("editor-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (editorSubmit.disabled) return;
  const { mode, target } = editorAction;
  const error = byId("editor-error");
  error.hidden = true;
  editorSubmit.disabled = editorCancel.disabled = true;
  report("");
  try {
    if (mode === "note") {
      await request("save-window-note", {
        windowId: target.windowId, noteId: target.noteId, name: target.label, text: editorNote.value,
      });
      report(editorNote.value.trim() ? "Saved the window note." : "Cleared the window note.");
    } else if (mode === "snapshot") {
      const result = await request("save-window", { windowId: target.windowId, name: editorText.value });
      report("Saved " + plural(result.count, "tab") + " in “" + editorText.value.trim() + "”.");
    } else {
      await request("set-window-name", { windowId: target.windowId, name: editorText.value });
      report("Updated the window name.");
    }
    editor.close();
    tabsChanged();
  } catch (failure) {
    error.textContent = failure.message;
    error.hidden = false;
  } finally {
    editorSubmit.disabled = editorCancel.disabled = false;
  }
});

editorCancel.addEventListener("click", () => editor.close());
editor.addEventListener("cancel", (event) => {
  if (editorSubmit.disabled) event.preventDefault();
});
editor.addEventListener("close", () => focusControl(editorAction?.focusKey));
for (const button of viewButtons) button.addEventListener("click", () => setView(button.dataset.view));
for (const control of [search, filter, sort]) {
  control.addEventListener(control === search ? "input" : "change", render);
}
chrome.tabs.onCreated.addListener(tabsChanged);
chrome.tabs.onRemoved.addListener(tabsChanged);
chrome.tabs.onAttached.addListener(tabsChanged);
chrome.tabs.onReplaced.addListener(tabsChanged);
chrome.tabs.onActivated.addListener(tabsChanged);
chrome.tabs.onUpdated.addListener(tabsChanged);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "session") {
    if (agentDialog.open && changes.agentBridge && !agentBusy) refreshAgentStatus();
    if (Object.keys(changes).some((key) => key !== "agentBridge")) tabsChanged();
  }
  if (area === "local" && Object.keys(changes).some((key) => key !== "agentSharing")) refreshLibrary();
});
setInterval(render, 60000);
refreshTabs();
refreshLibrary();
