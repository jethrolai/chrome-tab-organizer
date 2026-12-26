import { formatSnapshot } from "./snapshot-format.js";

const session = chrome.storage.session;
const local = chrome.storage.local;
const dashboardUrl = chrome.runtime.getURL("dashboard.html");
const actionTitle = chrome.runtime.getManifest().action.default_title;
const badgeSegmenter = new Intl.Segmenter();
const badgeColors = ["#294cac", "#77509c", "#087453", "#9b4018", "#176680", "#9e375a"];
const agentHost = "com.jethrolai.tab_organizer";
const agentPermission = { permissions: ["nativeMessaging"] };
let queue = Promise.resolve();
let agentTimer;
let agentRetryAfter = 0;

function enqueue(operation) {
  const result = queue.then(operation);
  queue = result.catch((error) => console.error("Tab Organizer:", error));
  return result;
}

function tabKey(tabId) {
  return "tab:" + tabId;
}

function windowKey(windowId) {
  return "window:" + windowId;
}

function windowNoteKey(windowId) {
  return "window-note:" + windowId;
}

function newRecord(timestamp) {
  return { firstSeen: timestamp, openedAt: null, visits: 0, loads: 0 };
}

function track(tabId, timestamp, update) {
  const key = tabKey(tabId);
  return enqueue(async () => {
    const stored = await session.get(key);
    const record = stored[key] ?? newRecord(timestamp);
    update(record);
    await session.set({ [key]: record });
  });
}

function isOrganizedTab(tab) {
  return tab.id >= 0 && !tab.incognito &&
    tab.url !== dashboardUrl && tab.pendingUrl !== dashboardUrl;
}

async function setWindowBadge(tabId, name) {
  const text = Array.from(badgeSegmenter.segment(name.toUpperCase()))
    .slice(0, 4)
    .map(({ segment }) => segment)
    .join("");
  const colorIndex = Array.from(name).reduce(
    (index, character) => (index + character.codePointAt(0)) % badgeColors.length, 0,
  );
  const updates = [
    chrome.action.setBadgeText({ tabId, text }),
    chrome.action.setTitle({ tabId, title: name || actionTitle }),
  ];
  if (name) updates.push(chrome.action.setBadgeBackgroundColor({ tabId, color: badgeColors[colorIndex] }));
  try {
    await Promise.all(updates);
  } catch (error) {
    // Chrome may close the tab before the toolbar update reaches it.
    if (await chrome.tabs.get(tabId).catch(() => null)) throw error;
  }
}

async function refreshWindowBadge(tabId, clear = false) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab || !isOrganizedTab(tab)) return;
  const key = windowKey(tab.windowId);
  const stored = await session.get(key);
  const name = stored[key] ?? "";
  if (name || clear) await setWindowBadge(tabId, name);
}

async function snapshot() {
  // Querying tab-strip metadata is safe even when the tab has no live document.
  const tabs = (await chrome.tabs.query({})).filter(isOrganizedTab);
  const windowIds = new Set(tabs.map((tab) => tab.windowId));
  const stored = await session.get([
    ...tabs.map((tab) => tabKey(tab.id)),
    ...Array.from(windowIds, windowKey),
    ...Array.from(windowIds, windowNoteKey),
  ]);
  const missing = {};
  const timestamp = Date.now();
  const rows = tabs.map((tab) => {
    const key = tabKey(tab.id);
    const record = stored[key] ?? (missing[key] = newRecord(timestamp));
    return {
      id: tab.id,
      windowId: tab.windowId,
      index: tab.index,
      active: tab.active,
      windowName: stored[windowKey(tab.windowId)] ?? "",
      noteId: stored[windowNoteKey(tab.windowId)] ?? null,
      title: tab.title ?? "",
      url: tab.url || tab.pendingUrl || "",
      pending: !tab.url && Boolean(tab.pendingUrl),
      discarded: tab.discarded,
      pinned: tab.pinned,
      lastAccessed: tab.lastAccessed,
      ...record,
    };
  });

  if (Object.keys(missing).length) {
    await session.set(missing);
  }
  return rows;
}

chrome.runtime.onInstalled.addListener(() => enqueue(snapshot));
chrome.runtime.onStartup.addListener(() => enqueue(snapshot));

chrome.tabs.onCreated.addListener((tab) => {
  if (!isOrganizedTab(tab)) return;
  const timestamp = Date.now();
  track(tab.id, timestamp, (record) => {
    record.openedAt ??= timestamp;
  });
  enqueue(() => refreshWindowBadge(tab.id));
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  track(tabId, Date.now(), (record) => {
    record.visits += 1;
  });
});

chrome.webNavigation.onDOMContentLoaded.addListener((details) => {
  if (details.tabId < 0 || details.frameId !== 0 ||
      details.documentLifecycle !== "active" || details.url === dashboardUrl) {
    return;
  }

  track(details.tabId, Date.now(), (record) => {
    record.loads += 1;
  });
});

// Chrome clears per-tab action state when a page navigates.
chrome.webNavigation.onCommitted.addListener((details) => {
  if (details.tabId >= 0 && details.frameId === 0 && details.documentLifecycle === "active") {
    enqueue(() => refreshWindowBadge(details.tabId));
  }
});
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === "complete") enqueue(() => refreshWindowBadge(tabId));
});
chrome.tabs.onAttached.addListener((tabId) => enqueue(() => refreshWindowBadge(tabId, true)));
chrome.tabs.onReplaced.addListener((addedId) => enqueue(() => refreshWindowBadge(addedId)));

chrome.tabs.onRemoved.addListener((tabId) => enqueue(() => session.remove(tabKey(tabId))));
chrome.windows.onRemoved.addListener((windowId) =>
  enqueue(() => session.remove([windowKey(windowId), windowNoteKey(windowId)])));

chrome.tabs.onReplaced.addListener((addedId, removedId) => enqueue(async () => {
  const addedKey = tabKey(addedId);
  const removedKey = tabKey(removedId);
  const stored = await session.get([addedKey, removedKey]);
  const oldRecord = stored[removedKey];
  if (!oldRecord) return;

  const newTabRecord = stored[addedKey];
  await session.set({
    [addedKey]: {
      openedAt: oldRecord.openedAt ?? newTabRecord?.openedAt ?? null,
      firstSeen: Math.min(oldRecord.firstSeen, newTabRecord?.firstSeen ?? Infinity),
      visits: oldRecord.visits + (newTabRecord?.visits ?? 0),
      loads: oldRecord.loads + (newTabRecord?.loads ?? 0),
    },
  });
  await session.remove(removedKey);
}));

async function setWindowName({ windowId, name }) {
  if (typeof name !== "string" || name.length > 80) {
    return { error: "Enter a window name of up to 80 characters." };
  }
  const tabs = await readWindow(windowId);
  const key = windowKey(windowId);
  const value = name.trim();
  if (value) await session.set({ [key]: value });
  else await session.remove(key);
  await Promise.all(tabs.map((tab) => setWindowBadge(tab.id, value)));
  return { ok: true };
}

async function readWindow(windowId) {
  if (!Number.isInteger(windowId) || windowId < 0) throw new Error("No window was selected.");
  const tabs = (await chrome.tabs.query({ windowId })).filter(isOrganizedTab);
  if (!tabs.length) throw new Error("No tabs in the requested window.");
  return tabs.sort((first, second) => first.index - second.index);
}

async function readLibrary() {
  const items = await local.get(null);
  return {
    savedWindows: Object.values(items).filter((item) => item?.kind === "saved-window"),
    notes: Object.values(items).filter((item) => item?.kind === "window-note"),
  };
}

async function agentStatus() {
  const [{ agentSharing }, { agentBridge }, permitted] = await Promise.all([
    local.get("agentSharing"),
    session.get("agentBridge"),
    chrome.permissions.contains(agentPermission),
  ]);
  return { enabled: Boolean(agentSharing && permitted), permitted, ...agentBridge };
}

async function sendToAgentHost(message) {
  const response = await chrome.runtime.sendNativeMessage(agentHost, message);
  if (!response?.ok) throw new Error(response?.error || "The local helper did not respond.");
  return response;
}

async function publishAgentSnapshot(force = false) {
  if (!force && Date.now() < agentRetryAfter) return;
  const { enabled } = await agentStatus();
  if (!enabled) return;

  try {
    const data = formatSnapshot(await snapshot(), await readLibrary());
    const { path } = await sendToAgentHost({ type: "publish", snapshot: data });
    await session.set({ agentBridge: { path, writtenAt: data.exportedAt } });
    agentRetryAfter = 0;
  } catch (error) {
    const { agentBridge } = await session.get("agentBridge");
    await session.set({ agentBridge: { ...agentBridge, error: error.message } });
    agentRetryAfter = Date.now() + 30_000;
  }
}

function scheduleAgentSnapshot() {
  if (agentTimer !== undefined) return;
  agentTimer = setTimeout(() => {
    agentTimer = undefined;
    enqueue(publishAgentSnapshot);
  }, 750);
}

async function startAgentSharing() {
  if (!(await chrome.permissions.contains(agentPermission))) {
    return { error: "Allow Chrome’s native messaging permission to enable live sharing." };
  }
  await local.set({ agentSharing: true });
  await publishAgentSnapshot(true);
  return { ok: true };
}

async function stopAgentSharing() {
  await local.set({ agentSharing: false });
  try {
    await sendToAgentHost({ type: "clear" });
  } catch {
    const { agentBridge } = await session.get("agentBridge");
    await session.set({
      agentBridge: {
        ...agentBridge,
        error: "Updates stopped. The helper couldn’t remove the last snapshot.",
        needsCleanup: true,
      },
    });
    return { ok: true };
  }
  await session.remove("agentBridge");
  await chrome.permissions.remove(agentPermission).catch(() => false);
  return { ok: true };
}

async function storeNote(name, text, id = crypto.randomUUID()) {
  const note = { kind: "window-note", id, name, text, updatedAt: Date.now() };
  await local.set({ ["note:" + id]: note });
  return id;
}

async function saveWindowNote({ windowId, noteId, name, text }) {
  if (typeof text !== "string" || text.length > 12000 ||
      typeof name !== "string" || name.length > 80) {
    return { error: "Keep the note within 12,000 characters." };
  }
  const value = text.trim();
  if (Number.isInteger(windowId) && windowId >= 0) {
    await readWindow(windowId);
    const binding = windowNoteKey(windowId);
    const { [binding]: id } = await session.get(binding);
    if (value) {
      const savedId = await storeNote(name, value, id);
      await session.set({ [binding]: savedId });
    } else if (id) {
      await local.remove("note:" + id);
      await session.remove(binding);
    }
    return { ok: true };
  }

  if (typeof noteId === "string") {
    const key = "note:" + noteId;
    const { [key]: note } = await local.get(key);
    if (!note) return { error: "This note no longer exists." };
    if (value) await storeNote(note.name, value, noteId);
    else await local.remove(key);
    return { ok: true };
  }
  return { error: "No window or note was selected." };
}

async function saveWindow({ windowId, name }) {
  if (!Number.isInteger(windowId) || windowId < 0 || typeof name !== "string" ||
      !name.trim() || name.length > 80) {
    return { error: "Enter a saved window name of up to 80 characters." };
  }
  const tabs = await readWindow(windowId);
  const binding = windowNoteKey(windowId);
  const { [binding]: noteId } = await session.get(binding);
  const noteKey = "note:" + noteId;
  const { [noteKey]: note } = noteId ? await local.get(noteKey) : {};
  const id = crypto.randomUUID();
  const record = {
    kind: "saved-window",
    id,
    name: name.trim(),
    savedAt: Date.now(),
    note: note?.text ?? "",
    tabs: tabs.map((tab) => ({
      title: tab.title ?? "",
      url: tab.pendingUrl || tab.url || "",
      pinned: tab.pinned,
      active: tab.active,
    })),
  };
  await local.set({ ["saved:" + id]: record });
  return { ok: true, count: record.tabs.length };
}

function canRestore(url) {
  return /^(https?:|file:)/i.test(url) || url === "about:blank" || url === "chrome://newtab/";
}

async function restoreWindow({ id }) {
  const key = "saved:" + id;
  const { [key]: saved } = await local.get(key);
  if (!saved) return { error: "This saved window no longer exists." };
  const restorable = saved.tabs.filter((tab) => canRestore(tab.url));
  if (!restorable.length) return { error: "This snapshot contains no pages Chrome can reopen here." };

  const window = await chrome.windows.create({ url: "about:blank" });
  const placeholder = window.tabs[0].id;
  const restored = [];
  for (const entry of restorable) {
    try {
      const tab = await chrome.tabs.create({
        windowId: window.id,
        url: entry.url,
        pinned: entry.pinned,
        active: false,
        index: restored.length + 1,
      });
      restored.push({ tab, active: entry.active });
    } catch {
      // Keep restoring the remaining tabs if Chrome rejects this URL.
    }
  }

  if (!restored.length) {
    await chrome.windows.remove(window.id);
    return { error: "Chrome couldn’t reopen any tabs from this snapshot." };
  }

  const selected = restored.find((entry) => entry.active) ?? restored[0];
  await chrome.tabs.update(selected.tab.id, { active: true });
  await chrome.tabs.remove(placeholder);
  if (saved.note) {
    const id = await storeNote(saved.name, saved.note);
    await session.set({ [windowNoteKey(window.id)]: id });
  }
  await setWindowName({ windowId: window.id, name: saved.name });
  return { ok: true, count: restored.length, skipped: saved.tabs.length - restored.length };
}

async function closeTab({ tabId }) {
  if (!Number.isInteger(tabId) || tabId < 0) return { error: "No tab was selected." };
  const tab = await chrome.tabs.get(tabId);
  if (!isOrganizedTab(tab)) return { error: "This tab can’t be closed from the dashboard." };
  await chrome.tabs.remove(tabId);
  return { ok: true };
}

const requests = new Map([
  ["dashboard-snapshot", [async () => ({ tabs: await snapshot() }), "Chrome couldn’t read open tabs."]],
  ["library-snapshot", [readLibrary, "Couldn’t read your saved windows and notes."]],
  ["set-window-name", [setWindowName, "Couldn’t save the name. The window may have closed."]],
  ["save-window-note", [saveWindowNote, "Couldn’t save the note."]],
  ["save-window", [saveWindow, "Couldn’t save this window."]],
  ["restore-window", [restoreWindow, "Chrome couldn’t restore this window completely."]],
  ["delete-snapshot", [async ({ id }) => {
    await local.remove("saved:" + id);
    return { ok: true };
  }, "Couldn’t delete the snapshot."]],
  ["close-tab", [closeTab, "Chrome couldn’t close the tab. It may already be closed."]],
  ["agent-status", [agentStatus, "Couldn’t read the local agent status."]],
  ["agent-start", [startAgentSharing, "Couldn’t start live sharing."]],
  ["agent-stop", [stopAgentSharing, "Couldn’t stop live sharing."]],
]);

chrome.runtime.onInstalled.addListener(scheduleAgentSnapshot);
chrome.runtime.onStartup.addListener(scheduleAgentSnapshot);
chrome.tabs.onUpdated.addListener(scheduleAgentSnapshot);
chrome.tabs.onAttached.addListener(scheduleAgentSnapshot);
chrome.tabs.onDetached.addListener(scheduleAgentSnapshot);
chrome.tabs.onMoved.addListener(scheduleAgentSnapshot);
chrome.storage.onChanged.addListener((changes, area) => {
  const relevant = Object.keys(changes).some((key) =>
    area === "session"
      ? key.startsWith("tab:") || key.startsWith("window:") || key.startsWith("window-note:")
      : area === "local" && (key.startsWith("note:") || key.startsWith("saved:")));
  if (relevant) scheduleAgentSnapshot();
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.url !== dashboardUrl || !requests.has(message?.type)) return;
  const [operation, error] = requests.get(message.type);
  enqueue(() => operation(message)).then(sendResponse, () => sendResponse({ error }));
  return true;
});

chrome.action.onClicked.addListener(() => {
  enqueue(async () => {
    const popups = await chrome.tabs.query({ windowType: "popup" });
    const existing = popups.find((tab) => tab.url === dashboardUrl || tab.pendingUrl === dashboardUrl);
    if (existing) {
      try {
        const { dashboardTabId } = await session.get("dashboardTabId");
        if (dashboardTabId !== existing.id) {
          await chrome.tabs.reload(existing.id);
          await session.set({ dashboardTabId: existing.id });
        }
        await chrome.windows.update(existing.windowId, { focused: true });
        return;
      } catch {
        // The dashboard may have closed after the query.
      }
    }
    const dashboard = await chrome.windows.create({
      url: dashboardUrl, type: "popup", width: 1400, height: 900,
    });
    await session.set({ dashboardTabId: dashboard.tabs[0].id });
  });
});
