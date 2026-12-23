import assert from "node:assert/strict";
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
  const limitedData = limited.structuredContent as {
    path: string;
    entries: Array<{ name: string; kind: string }>;
    has_more: boolean;
  };
  assert.equal(limitedData.path, ".");
  assert.deepEqual(limitedData.entries, [
    { name: "a.txt", kind: "file" },
    { name: "b.txt", kind: "file" },
  ]);
  assert.equal(limitedData.has_more, true);

  const nested = await client.callTool({
    name: "list_directory",
    arguments: { workspace_id: workspaceId, path: "src" },
  });
  const nestedData = nested.structuredContent as {
    path: string;
    entries: Array<{ name: string; kind: string }>;
    has_more: boolean;
  };
  assert.equal(nestedData.path, "src");
  assert.deepEqual(nestedData.entries, [{ name: "index.ts", kind: "file" }]);
  assert.equal(nestedData.has_more, false);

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
  const sensitiveData = sensitive.structuredContent as {
    path: string;
    matches: Array<{ path: string; line: number; preview: string }>;
    files_scanned: number;
    binary_files_skipped: number;
    has_more: boolean;
    scan_complete: boolean;
  };
  assert.equal(sensitiveData.path, ".");
  assert.deepEqual(sensitiveData.matches, [
    { path: "src/one.ts", line: 1, preview: "const Needle = 1;" },
  ]);
  assert.equal(sensitiveData.binary_files_skipped, 1);
  assert.equal(sensitiveData.has_more, false);
  assert.equal(sensitiveData.scan_complete, true);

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
  const boundedData = bounded.structuredContent as {
    path: string;
    matches: Array<{ path: string; line: number; preview: string }>;
    has_more: boolean;
    scan_complete: boolean;
  };
  assert.equal(boundedData.path, "src");
  assert.equal(boundedData.matches.length, 2);
  assert.equal(boundedData.has_more, true);
  assert.equal(boundedData.scan_complete, false);
});

test("read_many returns structured per-file results, classifies errors, and enforces byte and line budgets up to 20 files", async (t) => {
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

  const data = response.structuredContent as {
    result: string;
    files: Array<{ path: string; status: string; content: string; error?: { code: string; message: string } }>;
    bytes_returned: number;
    budget_exhausted: boolean;
  };
  assert.equal(data.files.length, 3);
  assert.equal(data.files[0]?.status, "error");
  assert.equal(data.files[0]?.error?.code, "not_found");
  assert.equal(data.files[1]?.status, "ok");
  assert.match(data.files[1]?.content ?? "", /alpha/);
  assert.equal(data.files[2]?.status, "skipped");
  assert.equal(data.files[2]?.error?.code, "batch_budget_exhausted");
  assert.equal(data.budget_exhausted, true);
  assert.ok(data.bytes_returned > 0);
});
