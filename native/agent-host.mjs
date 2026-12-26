import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const directory = join(homedir(), "Library", "Application Support", "Tab Organizer");
const destination = join(directory, "agent-snapshot.json");
const maxBytes = 64 * 1024 * 1024;

async function readMessage() {
  const chunks = [];
  let length = 0;
  let frameLength;
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
    length += chunk.length;
    if (frameLength === undefined && length >= 4) {
      frameLength = Buffer.concat(chunks, length).readUInt32LE();
      if (frameLength < 2 || frameLength > maxBytes) throw new Error("Invalid message size.");
    }
    if (frameLength !== undefined && length >= frameLength + 4) {
      return JSON.parse(Buffer.concat(chunks, length).toString("utf8", 4, frameLength + 4));
    }
  }
  throw new Error("Incomplete message.");
}

function reply(message) {
  const body = Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  process.stdout.write(Buffer.concat([header, body]));
}

async function checkDirectory() {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await lstat(directory);
  if (!info.isDirectory() || info.uid !== process.getuid()) {
    throw new Error("The snapshot directory must belong to this macOS user.");
  }
  await chmod(directory, 0o700);
}

async function publish(snapshot) {
  if (snapshot?.schemaVersion !== 1 || typeof snapshot.exportedAt !== "string" ||
      !Array.isArray(snapshot.openWindows) || !Array.isArray(snapshot.savedWindows) ||
      !Array.isArray(snapshot.notes)) {
    throw new Error("Invalid snapshot format.");
  }

  const temporary = join(directory, ".snapshot-" + randomUUID() + ".tmp");
  try {
    await writeFile(temporary, JSON.stringify(snapshot, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
  return { ok: true, path: destination };
}

try {
  const [expected, caller] = process.argv.slice(2);
  if (!/^chrome-extension:\/\/[a-p]{32}\/$/.test(expected ?? "") ||
      expected.slice(0, -1) !== caller?.replace(/\/$/, "")) {
    throw new Error("Unexpected Chrome extension origin.");
  }
  const message = await readMessage();
  await checkDirectory();
  if (message?.type === "publish") {
    reply(await publish(message.snapshot));
  } else if (message?.type === "clear") {
    await rm(destination, { force: true });
    reply({ ok: true });
  } else {
    throw new Error("Unknown bridge request.");
  }
} catch (error) {
  reply({ ok: false, error: error.code ? "The helper could not write to its private snapshot folder." : error.message });
}
