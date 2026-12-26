<p align="center">
  <img src="assets/orbit.svg" width="64" height="64" alt="">
</p>

<h1 align="center">Tab Organizer</h1>

<p align="center">See what’s open in Chrome, clear out old tabs, and save a window to pick up later.</p>

<p align="center">
  <strong>v0.5.0 · Live Agent Access</strong>
  &nbsp;·&nbsp; <a href="#install">Install</a>
  &nbsp;·&nbsp; <a href="#local-agent-access">Local agent access</a>
</p>

![Tab Organizer dashboard with a galaxy backdrop, window and tab counts, and a named Work window with a note](docs/dashboard.webp)

## What you can do

| In the dashboard | What it does |
| --- | --- |
| **Windows** | See open windows and tabs at a glance. Search by title, URL, or window name, and look for duplicate or similar tabs across windows. |
| **Inactive tabs** | Review tabs Chrome last marked active at least seven days ago, oldest first. Close a tab directly from its row. |
| **Save window** | Keep a snapshot of every tab in a window, including its order, pinned tabs, and a copy of the window note. Reopen supported pages from **Saved**. |
| **Window notes** | Keep a note alongside your tabs. Notes remain available in **Saved** after their window closes. |
| **Window badges** | Pin Tab Organizer to see a short label on its Chrome toolbar icon. Hover to see the full window name. |

## Install

1. Clone this repo or download its ZIP and unzip it.
2. In Chrome 121 or newer, open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the folder containing `manifest.json`.
4. Open **Tab Organizer** from Chrome’s Extensions menu. Pin it to keep the window badge visible.

For an existing unpacked install, update the files in the same folder and click **Reload** on the extension card. Live labels and activity counters reset. Saved windows and notes remain in Chrome’s local extension storage.

## Local agent access

The macOS helper keeps a private JSON file up to date while Chrome runs, even with the dashboard closed.

1. From this repo, run `node native/install-agent-bridge.mjs <extension-id>`. Use the ID shown on the Tab Organizer card at `chrome://extensions`.
2. In Tab Organizer, choose **Agent access → Enable live access** and grant Chrome’s optional native messaging permission.
3. Point your agent at the file below. It can read it directly.

```text
~/Library/Application Support/Tab Organizer/agent-snapshot.json
```

The file contains `openWindows`, `savedWindows`, and `notes`. Check `exportedAt` for freshness. Activity timestamps are Unix milliseconds and `exportedAt` is an ISO string. Enable sharing in one Chrome profile per Mac so two profiles don’t overwrite the same file. **Stop sharing** pauses updates and removes the snapshot. **Export JSON** remains available for one-off exports.

## How tab data is handled

- Browsing the dashboard, checking for duplicates, and saving a window read Chrome’s tab metadata without loading pages. Reopening a saved window loads its supported URLs.
- **Last active** comes from Chrome. **Visits** count observed tab selections, and **loads** count main pages that reached DOM ready. **Opened** shows the creation time if observed, or when the extension first saw the tab.
- Data stays on this device. The dashboard excludes incognito windows and tabs on other devices.

The dashboard uses galaxy artwork and visual styling from [Juse](https://jethrolai.com/juse). Font licenses are included in [assets](assets/). The preview above uses sample data.
