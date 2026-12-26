import { chmod, copyFile, lstat, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const name = "com.jethrolai.tab_organizer";
const extensionId = process.argv[2] || "pcmbkicnihclondjmlhkjjlmnpkoaklj";

if (process.platform !== "darwin" || !/^[a-p]{32}$/.test(extensionId) || process.argv.length > 3) {
  console.error("Usage on macOS: node native/install-agent-bridge.mjs [chrome-extension-id]");
  process.exit(1);
}

const origin = "chrome-extension://" + extensionId + "/";
const support = join(homedir(), "Library", "Application Support");
const directory = join(support, "Tab Organizer");
const hostDirectory = join(support, "Google", "Chrome", "NativeMessagingHosts");
const manifestPath = join(hostDirectory, name + ".json");
const hostPath = join(directory, "agent-host.mjs");
const launcherPath = join(directory, "launch-agent-host");

function shellQuote(value) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

async function writeAtomically(path, data, mode) {
  const temporary = path + "." + process.pid + ".tmp";
  try {
    await writeFile(temporary, data, { mode, flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

await mkdir(directory, { recursive: true, mode: 0o700 });
const info = await lstat(directory);
if (!info.isDirectory() || info.uid !== process.getuid()) {
  throw new Error("The snapshot directory must belong to this macOS user.");
}
await chmod(directory, 0o700);
await mkdir(hostDirectory, { recursive: true, mode: 0o700 });

const source = fileURLToPath(new URL("./agent-host.mjs", import.meta.url));
const stagedHost = hostPath + "." + process.pid + ".tmp";
try {
  await copyFile(source, stagedHost);
  await chmod(stagedHost, 0o600);
  await rename(stagedHost, hostPath);
} finally {
  await rm(stagedHost, { force: true });
}

const run = [process.execPath, hostPath, origin].map(shellQuote).join(" ");
await writeAtomically(launcherPath, '#!/bin/sh\nexec ' + run + ' "$@"\n', 0o700);
await writeAtomically(manifestPath, JSON.stringify({
  name,
  description: "Writes Tab Organizer snapshots to a private local file.",
  path: launcherPath,
  type: "stdio",
  allowed_origins: [origin],
}, null, 2) + "\n", 0o600);

console.log("Chrome helper registered at " + manifestPath);
console.log("Snapshot path " + join(directory, "agent-snapshot.json"));
