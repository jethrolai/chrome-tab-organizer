const trackingParameters = new Set(["fbclid", "gclid", "dclid", "msclkid", "mc_cid", "mc_eid"]);
const emptyPages = new Set(["about:blank", "chrome://newtab/", "chrome://new-tab-page/"]);

function addToGroup(index, key, tab) {
  if (!index.has(key)) index.set(key, []);
  index.get(key).push(tab);
}

export function findMatches(tabs) {
  const exactUrls = new Map();
  const similarUrls = new Map();
  const siteTitles = new Map();
  const matches = new Map();

  for (const tab of tabs) {
    if (!tab.url || emptyPages.has(tab.url)) continue;
    addToGroup(exactUrls, tab.url, tab);

    const url = new URL(tab.url);
    if (!["http:", "https:"].includes(url.protocol)) continue;

    for (const name of [...url.searchParams.keys()]) {
      const lowerName = name.toLowerCase();
      if (lowerName.startsWith("utm_") || trackingParameters.has(lowerName)) {
        url.searchParams.delete(name);
      }
    }
    // Keep fragments and other parameters, which may select different content.
    addToGroup(similarUrls, url.href, tab);

    const title = tab.title.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
    if (title && !tab.pending) {
      addToGroup(siteTitles, JSON.stringify([url.host, title]), tab);
    }
  }

  function linkGroup(group, type, reason) {
    for (const tab of group) {
      for (const other of group) {
        if (tab.id === other.id || (type === "similar" && tab.url === other.url)) continue;
        if (!matches.has(tab.id)) matches.set(tab.id, new Map());
        const neighbors = matches.get(tab.id);
        if (!neighbors.has(other.id)) neighbors.set(other.id, { tab: other, type, reason });
      }
    }
  }

  for (const group of exactUrls.values()) linkGroup(group, "duplicate", "Same URL");
  for (const group of similarUrls.values()) linkGroup(group, "similar", "Same URL after removing tracking parameters");
  for (const group of siteTitles.values()) linkGroup(group, "similar", "Same site and title");
  return matches;
}
