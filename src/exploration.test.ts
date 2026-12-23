import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { platform, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { loadConfig } from "./config.js";
import { ProcessSessionManager } from "./process-sessions.js";
import { createReviewCheckpointManager } from "./review-checkpoints.js";
import { createMcpServer } from "./server.js";
import { WorkspaceRegistry } from "./workspaces.js";

async function setupCodexClient(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), "devspace-exploration-test-"));
  const project = join(root, "project");
  await mkdir(project, { recursive: true });

  const config = {
    ...loadConfig({
      DEVSPACE_CONFIG_DIR: join(root, "config"),
      DEVSPACE_OAUTH_OWNER_TOKEN: "test-owner-token-that-is-long-enough",
    }),
    allowedRoots: [root],
    uiEnabled: false,
    artifactsEnabled: false,
    skillsEnabled: false,
  };
  const workspaces = new WorkspaceRegistry(config);
  const sessions = new ProcessSessionManager();
  const server = createMcpServer(
    config,
    "codex",
    workspaces,
    createReviewCheckpointManager(),
    sessions,
    () => [],
    [],
  );
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "exploration-test", version: "1.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  t.after(async () => {
    await client.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  });

  const opened = await client.callTool({
    name: "open_workspace",
    arguments: { path: project },
  });
  const workspaceId = (opened.structuredContent as { workspace_id: string }).workspace_id;
  return { root, project, client, workspaceId };
}

/** What the host shows the model: text only, without a structured second copy. */
function modelText(response: object): string {
  const { content, structuredContent } = response as { content: Array<{ text?: string }>; structuredContent?: object };
  assert.equal(structuredContent, undefined);
  return content.map((item) => item.text ?? "").join("\n");
}

test("Codex list_directory and search_text expose readOnly and idempotent annotations", async (t) => {
  const { client } = await setupCodexClient(t);
  const listed = await client.listTools();
  for (const name of ["list_directory", "search_text"]) {
    const tool = listed.tools.find((item) => item.name === name);
    assert.ok(tool, `expected ${name} tool`);
    assert.equal(tool.annotations?.readOnlyHint, true);
    assert.equal(tool.annotations?.destructiveHint, false);
    assert.equal(tool.annotations?.idempotentHint, true);
    assert.equal(tool.annotations?.openWorldHint, false);
  }
});

test("list_directory lists sorted bounded entries, reports truncation, and rejects escaping symlinks", async (t) => {
  const { root, project, client, workspaceId } = await setupCodexClient(t);
  await mkdir(join(project, "src"), { recursive: true });
  await writeFile(join(project, "b.txt"), "b\n");
  await writeFile(join(project, "a.txt"), "a\n");
  await writeFile(join(project, "src", "index.ts"), "export const x = 1;\n");

  const outside = await mkdtemp(join(tmpdir(), "devspace-exploration-outside-"));
  t.after(async () => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, "secret.txt"), "secret\n");
  await symlink(outside, join(project, "escape"), platform() === "win32" ? "junction" : "dir");

  const limited = await client.callTool({
    name: "list_directory",
    arguments: { workspace_id: workspaceId, limit: 2 },
  });
  assert.match(modelText(limited), /^Directory \. \(2 entries, truncated\)\na\.txt\nb\.txt\n\[instruction_revision [a-f0-9]{12}\]$/);

  const nested = await client.callTool({
    name: "list_directory",
    arguments: { workspace_id: workspaceId, path: "src" },
  });
  assert.match(modelText(nested), /^Directory src \(1 entries\)\nindex\.ts\n/);

  const escaped = await client.callTool({
    name: "list_directory",
    arguments: { workspace_id: workspaceId, path: "escape" },
  });
  assert.equal(escaped.isError, true);
  assert.ok(root);
});

test("search_text matches with case sensitivity, skips vendor/binary/symlinks, and bounds results", async (t) => {
  const { project, client, workspaceId } = await setupCodexClient(t);
  await mkdir(join(project, "src"), { recursive: true });
  await mkdir(join(project, "node_modules", "pkg"), { recursive: true });
  await writeFile(join(project, "src", "one.ts"), "const Needle = 1;\nconst needle = 2;\n");
  await writeFile(join(project, "src", "two.ts"), "another NEEDLE here\n");
  await writeFile(join(project, "src", "bin.dat"), Buffer.from([0x6e, 0x65, 0x00, 0x64, 0x6c, 0x65]));
  await writeFile(join(project, "node_modules", "pkg", "ignored.js"), "needle\n");

  const sensitive = await client.callTool({
    name: "search_text",
    arguments: {
      workspace_id: workspaceId,
      query: "Needle",
      case_sensitive: true,
    },
  });
  assert.match(modelText(sensitive), /^Search in \.: 1 match\(es\) across 3 file\(s\)\nsrc\/one\.ts:1: const Needle = 1;\n\[/);

  const bounded = await client.callTool({
    name: "search_text",
    arguments: {
      workspace_id: workspaceId,
      query: "needle",
      path: "src",
      case_sensitive: false,
      max_results: 2,
    },
  });
  assert.match(modelText(bounded), /^Search in src: 2 match\(es\) .*truncated/);
});

test("search_text covers project files before ignored output uses up the budget", async (t) => {
  const { project, client, workspaceId } = await setupCodexClient(t);
  execFileSync("git", ["init", "-q"], { cwd: project });
  await mkdir(join(project, "cache"));
  await mkdir(join(project, "src"));
  await writeFile(join(project, ".gitignore"), "cache/\n");
  const filler = `${"x".repeat(1023)}\n`.repeat(1900);
  for (let index = 0; index < 20; index += 1) await writeFile(join(project, "cache", `${index}.txt`), filler);
  await writeFile(join(project, "src", "deep.ts"), "Needle\n");

  const found = modelText(await client.callTool({
    name: "search_text",
    arguments: { workspace_id: workspaceId, query: "Needle" },
  }));
  assert.match(found, /1 match\(es\).*Git-ignored files only partly searched\nsrc\/deep\.ts:1: Needle/);
  assert.doesNotMatch(found, /incomplete scan/);
});

test("later results show that root or nested instructions changed", async (t) => {
  const { project, client } = await setupCodexClient(t);
  await mkdir(join(project, "nested"));
  await writeFile(join(project, "AGENTS.md"), "root v1\n");
  await writeFile(join(project, "nested", "AGENTS.md"), "nested v1\n");
  const open = async () => (await client.callTool({ name: "open_workspace", arguments: { path: project } }))
    .structuredContent as { workspace_id: string; instruction_revision: string };
  const opened = await open();
  const current = async () => /\[instruction_revision ([a-f0-9]{12})\]$/.exec(modelText(await client.callTool({
    name: "list_directory",
    arguments: { workspace_id: opened.workspace_id },
  })))?.[1];

  assert.equal(await current(), opened.instruction_revision);
  await writeFile(join(project, "nested", "AGENTS.md"), "nested v2\n");
  const nested = await current();
  assert.notEqual(nested, opened.instruction_revision);
  await writeFile(join(project, "AGENTS.md"), "root v2\n");
  assert.notEqual(await current(), nested);
  assert.equal((await open()).instruction_revision, await current());
});

test("read_many reports every file separately, classifies errors, and enforces byte and line budgets up to 20 files", async (t) => {
  const { project, client, workspaceId } = await setupCodexClient(t);
  await writeFile(join(project, "one.txt"), "alpha\nbeta\n");
  await writeFile(join(project, "two.txt"), "gamma\n");

  const response = await client.callTool({
    name: "read_many",
    arguments: {
      workspace_id: workspaceId,
      reads: [
        { path: "missing.txt" },
        { path: "one.txt", limit: 2 },
        { path: "two.txt" },
      ],
      max_total_lines: 2,
    },
  });

  const text = modelText(response);
  assert.match(text, /===== missing\.txt =====\nERROR: /);
  assert.match(text, /===== one\.txt =====\nalpha/);
  assert.match(text, /===== two\.txt =====\nERROR: Batch budget exhausted/);
});
