export const inactiveDays = 7;
export const inactiveDuration = inactiveDays * 24 * 60 * 60 * 1000;

export function isInactive(tab, cutoff) {
  return Number.isFinite(tab.lastAccessed) && tab.lastAccessed > 0 && tab.lastAccessed <= cutoff;
}

export function formatSnapshot(tabs, library, now = Date.now()) {
  const cutoff = now - inactiveDuration;
  return {
    schemaVersion: 1,
    exportedAt: new Date(now).toISOString(),
    inactiveThresholdDays: inactiveDays,
    openWindows: [...Map.groupBy(tabs, (tab) => tab.windowId)].map(([windowId, rows]) => ({
      windowId,
      name: rows[0].windowName,
      noteId: rows[0].noteId,
      tabs: rows.map(({ windowId, windowName, noteId, ...tab }) => ({
        ...tab,
        inactive: isInactive(tab, cutoff),
      })),
    })),
    savedWindows: library.savedWindows,
    notes: library.notes,
  };
}
