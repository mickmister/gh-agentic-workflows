function privatePath(name: string) {
  return name.split("/").some((part, index, parts) => part === "node_modules" || part === ".env" ||
    part.startsWith(".env.") && !(part === ".env.example" && index === parts.length - 1));
}

import { readFile, writeFile, mkdir, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { within } from "./workspace-files.ts";
import { assert } from "./validation.ts";

export function readable(root: string, name: string) {
  const target = within(root, name);

  assert(!privatePath(name), `Private/generated path not exposed: ${JSON.stringify(name)}; .env.example files are allowed`);

  return target;
}

export async function files(root: string, args: any, writable: boolean) {
  if (args.operation === "list") {
    const directory = args.path ? readable(root, args.path) : root;
    const entries = await readdir(directory, { withFileTypes: true });

    return entries.filter(e => e.name !== ".git" && !privatePath(e.name))
      .slice(0, 500).map(e => ({ name: e.name, directory: e.isDirectory(), symlink: e.isSymbolicLink() }));
  }

  const file = readable(root, args.path);

  if (args.operation === "read") {
    assert((await stat(file)).size <= 1_000_000, "Source file exceeds bound");
    const lines = (await readFile(file, "utf8")).split("\n"), offset = args.offset ?? 0;

    assert(Number.isSafeInteger(offset) && offset >= 0, "Invalid line offset");
    const text = lines.slice(offset, offset + 150).join("\n");

    assert(Buffer.byteLength(text) <= 64000, "Source window exceeds bound");

    return { text, nextOffset: offset + 150 < lines.length ? offset + 150 : null };
  }

  assert(writable && args.operation === "write" && typeof args.content === "string" && Buffer.byteLength(args.content) <= 256000, "Source write not authorized");
  await mkdir(join(file, ".."), { recursive: true });
  // Recheck after mkdir, before write (cooperative worker boundary, not hostile-shell isolation).
  await writeFile(readable(root, args.path), args.content);

  return { written: args.path };
}
