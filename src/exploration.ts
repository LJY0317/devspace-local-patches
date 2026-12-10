import type { Dirent } from "node:fs";
import { lstat, readdir, readFile, stat } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import type { Workspace, WorkspaceRegistry } from "./workspaces.js";

export const MAX_DIRECTORY_ENTRIES = 400;
export const DEFAULT_DIRECTORY_ENTRIES = 200;
export const MAX_SEARCH_RESULTS = 200;
export const DEFAULT_SEARCH_RESULTS = 50;
export const MAX_SEARCH_QUERY_CHARS = 4 * 1024;

const SKIPPED_SEARCH_DIRECTORIES = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  ".venv",
  "venv",
  "dist",
  "build",
  "target",
]);
const MAX_SEARCH_FILES = 4_096;
const MAX_SEARCH_DIRECTORIES = 4_096;
const MAX_SEARCH_FILE_BYTES = 2 * 1024 * 1024;
const MAX_SEARCH_TOTAL_BYTES = 32 * 1024 * 1024;
const MAX_PREVIEW_CHARS = 400;

export interface DirectoryEntry {
  readonly name: string;
  readonly kind: "file" | "directory" | "symlink" | "other";
}

export interface DirectoryListing {
  readonly path: string;
  readonly entries: readonly DirectoryEntry[];
  readonly hasMore: boolean;
}

export interface TextSearchMatch {
  readonly path: string;
  readonly line: number;
  readonly preview: string;
}

export interface TextSearchResult {
  readonly path: string;
  readonly matches: readonly TextSearchMatch[];
  readonly filesScanned: number;
  readonly bytesScanned: number;
  readonly binaryFilesSkipped: number;
  readonly oversizedFilesSkipped: number;
  readonly hasMore: boolean;
  readonly scanComplete: boolean;
}

function portableRelative(root: string, absolute: string): string {
  const value = relative(root, absolute).split(sep).join("/");
  return value || ".";
}

function entryKind(entry: Dirent): DirectoryEntry["kind"] {
  if (entry.isFile()) return "file";
  if (entry.isDirectory()) return "directory";
  if (entry.isSymbolicLink()) return "symlink";
  return "other";
}

function boundedPreview(line: string): string {
  if (line.length <= MAX_PREVIEW_CHARS) return line;
  return `${line.slice(0, MAX_PREVIEW_CHARS - 1)}…`;
}

async function resolveWorkspaceTarget(
  workspaces: Pick<WorkspaceRegistry, "resolvePath">,
  workspace: Workspace,
  inputPath: string | undefined,
): Promise<string> {
  if (inputPath === undefined || inputPath.trim() === "" || inputPath === ".") {
    return workspace.canonicalRoot;
  }
  return workspaces.resolvePath(workspace, inputPath);
}

export async function listWorkspaceDirectory(
  workspaces: Pick<WorkspaceRegistry, "resolvePath">,
  workspace: Workspace,
  input: { path?: string; limit?: number },
): Promise<DirectoryListing> {
  const limit = input.limit ?? DEFAULT_DIRECTORY_ENTRIES;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_DIRECTORY_ENTRIES) {
    throw new Error(`directory limit must be an integer from 1 to ${MAX_DIRECTORY_ENTRIES}`);
  }

  const absolute = await resolveWorkspaceTarget(workspaces, workspace, input.path);
  const targetStat = await stat(absolute);
  if (!targetStat.isDirectory()) {
    throw new Error(`path is not a directory: ${input.path ?? "."}`);
  }

  const entries = (await readdir(absolute, { withFileTypes: true }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    path: portableRelative(workspace.canonicalRoot, absolute),
    entries: entries.slice(0, limit).map((entry) => ({
      name: entry.name,
      kind: entryKind(entry),
    })),
    hasMore: entries.length > limit,
  };
}

export async function searchWorkspaceText(
  workspaces: Pick<WorkspaceRegistry, "resolvePath">,
  workspace: Workspace,
  input: {
    query: string;
    path?: string;
    caseSensitive?: boolean;
    maxResults?: number;
  },
): Promise<TextSearchResult> {
  if (
    typeof input.query !== "string"
    || !input.query
    || input.query.length > MAX_SEARCH_QUERY_CHARS
    || input.query.includes("\u0000")
  ) {
    throw new Error("search query is invalid");
  }

  const maxResults = input.maxResults ?? DEFAULT_SEARCH_RESULTS;
  if (!Number.isSafeInteger(maxResults) || maxResults < 1 || maxResults > MAX_SEARCH_RESULTS) {
    throw new Error(`max_results must be an integer from 1 to ${MAX_SEARCH_RESULTS}`);
  }

  const start = await resolveWorkspaceTarget(workspaces, workspace, input.path);
  const startStat = await lstat(start);
  const files: string[] = [];
  const directories: string[] = [];

  if (startStat.isFile()) {
    files.push(start);
  } else if (startStat.isDirectory()) {
    directories.push(start);
  } else {
    throw new Error("search path is not a regular file or directory");
  }

  const caseSensitive = input.caseSensitive ?? false;
  const query = caseSensitive ? input.query : input.query.toLocaleLowerCase();
  const matches: TextSearchMatch[] = [];

  let filesScanned = 0;
  let directoriesScanned = 0;
  let bytesScanned = 0;
  let binaryFilesSkipped = 0;
  let oversizedFilesSkipped = 0;
  let scanComplete = true;
  let hasMore = false;

  while (directories.length > 0) {
    if (directoriesScanned >= MAX_SEARCH_DIRECTORIES || files.length >= MAX_SEARCH_FILES) {
      scanComplete = false;
      break;
    }
    const directory = directories.shift()!;
    directoriesScanned += 1;

    let entries: Dirent[];
    try {
      entries = (await readdir(directory, { withFileTypes: true }))
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      scanComplete = false;
      continue;
    }

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const absolute = resolve(directory, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_SEARCH_DIRECTORIES.has(entry.name)) {
          directories.push(absolute);
        }
        continue;
      }
      if (entry.isFile()) {
        files.push(absolute);
      }
      if (files.length >= MAX_SEARCH_FILES) {
        scanComplete = false;
        break;
      }
    }
  }

  for (const absolute of files) {
    if (filesScanned >= MAX_SEARCH_FILES) {
      scanComplete = false;
      break;
    }

    let fileStat;
    try {
      fileStat = await stat(absolute);
    } catch {
      scanComplete = false;
      continue;
    }

    if (fileStat.size > MAX_SEARCH_FILE_BYTES) {
      oversizedFilesSkipped += 1;
      scanComplete = false;
      continue;
    }
    if (bytesScanned + fileStat.size > MAX_SEARCH_TOTAL_BYTES) {
      scanComplete = false;
      break;
    }

    let bytes: Buffer;
    try {
      bytes = await readFile(absolute);
    } catch {
      scanComplete = false;
      continue;
    }

    filesScanned += 1;
    bytesScanned += bytes.byteLength;
    if (bytes.includes(0)) {
      binaryFilesSkipped += 1;
      continue;
    }

    const lines = bytes.toString("utf8").split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]!;
      const candidate = caseSensitive ? line : line.toLocaleLowerCase();
      if (!candidate.includes(query)) continue;
      matches.push({
        path: portableRelative(workspace.canonicalRoot, absolute),
        line: index + 1,
        preview: boundedPreview(line),
      });
      if (matches.length >= maxResults) {
        hasMore = true;
        scanComplete = false;
        break;
      }
    }
    if (hasMore) break;
  }

  return {
    path: portableRelative(workspace.canonicalRoot, start),
    matches,
    filesScanned,
    bytesScanned,
    binaryFilesSkipped,
    oversizedFilesSkipped,
    hasMore,
    scanComplete,
  };
}
