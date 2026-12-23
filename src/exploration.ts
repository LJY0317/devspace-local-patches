import { execFile } from "node:child_process";
import type { Dirent } from "node:fs";
import { lstat, open, readdir, readFile, stat } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type { Workspace, WorkspaceRegistry } from "./workspaces.js";

const execFileAsync = promisify(execFile);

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
const MAX_GIT_SEARCH_FILES = 20_000;
const BINARY_PROBE_BYTES = 8 * 1024;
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
  /** Covers the project files: what Git tracks or would add, or every searched folder outside Git. */
  readonly scanComplete: boolean;
  /** True when files that Git ignores were only partly searched. */
  readonly ignoredFilesPartial: boolean;
}

/** Project files in Git's own view, relative to the folder; undefined outside a usable repository. */
async function gitProjectFiles(directory: string): Promise<string[] | undefined> {
  const list = async (...selection: string[]): Promise<string[]> => (await execFileAsync(
    "git",
    ["-c", "core.fsmonitor=false", "ls-files", "-z", ...selection],
    {
      cwd: directory,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    },
  )).stdout.split("\0").filter((path) => path && !path.endsWith("/"));

  try {
    const tracked = await list("--cached");
    const untracked = await list("--others", "--exclude-standard");

    // New files under dependency or build folders are output that nobody has ignored yet.
    return [...tracked, ...untracked.filter((path) =>
      !path.split("/").slice(0, -1).some((part) => SKIPPED_SEARCH_DIRECTORIES.has(part)))];
  } catch {
    return undefined;
  }
}

async function looksBinary(absolute: string): Promise<boolean> {
  const handle = await open(absolute, "r");

  try {
    const head = Buffer.alloc(BINARY_PROBE_BYTES);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);

    return head.subarray(0, bytesRead).includes(0);
  } finally {
    await handle.close();
  }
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
  let ignoredFilesPartial = false;
  let hasMore = false;

  // Search the project's own files first. Ignored build output is often far
  // larger and must not use up the budget before the source is covered.
  const projectFiles = startStat.isDirectory() ? await gitProjectFiles(start) : undefined;
  const project = new Map<string, string>();
  for (const path of projectFiles ?? []) {
    if (project.size >= MAX_GIT_SEARCH_FILES) {
      scanComplete = false;
      break;
    }
    const absolute = resolve(start, path);
    project.set(absolute.normalize("NFC"), absolute);
  }
  files.push(...project.values());
  const walkIsIgnored = projectFiles !== undefined;
  const incomplete = (ignored: boolean): void => {
    if (ignored) ignoredFilesPartial = true;
    else scanComplete = false;
  };
  let walked = 0;

  while (directories.length > 0) {
    if (directoriesScanned >= MAX_SEARCH_DIRECTORIES || walked >= MAX_SEARCH_FILES) {
      incomplete(walkIsIgnored);
      break;
    }
    const directory = directories.shift()!;
    directoriesScanned += 1;

    let entries: Dirent[];
    try {
      entries = (await readdir(directory, { withFileTypes: true }))
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      incomplete(walkIsIgnored);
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
      if (!entry.isFile() || project.has(absolute.normalize("NFC"))) continue;
      if (walked >= MAX_SEARCH_FILES) {
        incomplete(walkIsIgnored);
        break;
      }
      files.push(absolute);
      walked += 1;
    }
  }

  for (const [position, absolute] of files.entries()) {
    const ignored = walkIsIgnored && position >= project.size;
    let bytes: Buffer;

    try {
      const fileStat = await lstat(absolute);
      if (!fileStat.isFile()) continue;
      if (await looksBinary(absolute)) {
        filesScanned += 1;
        binaryFilesSkipped += 1;
        continue;
      }
      if (fileStat.size > MAX_SEARCH_FILE_BYTES) {
        oversizedFilesSkipped += 1;
        incomplete(ignored);
        continue;
      }
      if (bytesScanned + fileStat.size > MAX_SEARCH_TOTAL_BYTES) {
        incomplete(ignored);
        break;
      }
      bytes = await readFile(absolute);
    } catch (error) {
      // Git lists a tracked file until its deletion is staged.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") incomplete(ignored);
      continue;
    }

    filesScanned += 1;
    bytesScanned += bytes.byteLength;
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
    ignoredFilesPartial,
  };
}
