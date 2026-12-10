import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { loadConfig, loadLocalMcpConfig } from "./config.js";
import { writeDevspaceConfig } from "./user-config.js";

test("local stdio CLI uses approved roots without remote OAuth or an HTTP listener", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "devspace-stdio-"));
  const project = join(dir, "project");
  const outside = join(dir, "outside");
  const env = { DEVSPACE_CONFIG_DIR: join(dir, "config"), DEVSPACE_OAUTH_OWNER_TOKEN: "" };
  await mkdir(project);
  await mkdir(outside);
  await writeFile(join(project, "note.txt"), "stdio fixture\n");
  writeDevspaceConfig({
    configVersion: 1,
    workspaces: { allowedRoots: [project], worktreeRoot: join(dir, "worktrees") },
    storage: { stateDir: join(dir, "state") },
    mcp: { deviceName: "Fixture PC", localDeviceSuffix: true },
    tools: { mode: "codex" },
    skills: { enabled: false },
    activity: { enabled: false },
  }, env);
  assert.equal(loadLocalMcpConfig(env).mcpTitle, "DevSpace Local (Fixture PC)");
  assert.throws(() => loadConfig(env), /owner.token/i);
  const client = new Client({ name: "fixture", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL("../bin/devspace.js", import.meta.url)), "local-mcp"],
    env,
    stderr: "pipe",
  });
  transport.stderr?.on("data", () => {});
  const protocolErrors: Error[] = [];
  client.onerror = error => protocolErrors.push(error);
  t.after(async () => {
    await client.close();
    await rm(dir, { recursive: true, force: true });
  });
  await client.connect(transport);
  assert.equal(client.getServerVersion()?.name, "devspace");
  assert.equal(client.getServerVersion()?.title, "DevSpace Local (Fixture PC)");
  const tools = (await client.listTools()).tools.map(tool => tool.name);
  assert.ok(tools.includes("read") && tools.includes("exec_command"));
  assert.equal(client.getServerCapabilities()?.resources, undefined);
  const opened = await client.callTool({ name: "open_workspace", arguments: { path: project } });
  assert.equal(opened.isError, undefined);
  const workspaceId = (opened.structuredContent as { workspace_id: string }).workspace_id;
  assert.ok(workspaceId);
  const read = await client.callTool({ name: "read", arguments: { workspace_id: workspaceId, path: "note.txt" } });
  assert.match(JSON.stringify(read), /stdio fixture/);
  const rejected = await client.callTool({ name: "open_workspace", arguments: { path: outside } });
  assert.equal(rejected.isError, true);
  const execution = await client.callTool({ name: "exec_command", arguments: { workspace_id: workspaceId, cmd: "printf stdio-ok" } });
  assert.match(JSON.stringify(execution), /stdio-ok/);
  assert.deepEqual(protocolErrors, []);
});

test("device naming is optional and a local MCP cannot fall back to an arbitrary cwd", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "devspace-stdio-config-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = { DEVSPACE_CONFIG_DIR: dir, DEVSPACE_OAUTH_OWNER_TOKEN: "fixture-owner-token" };
  assert.throws(() => loadLocalMcpConfig(env), /allowedRoots/);
  writeDevspaceConfig({ configVersion: 1, workspaces: { allowedRoots: [dir] }, mcp: { deviceName: "Fixture PC" } }, env);
  assert.equal(loadLocalMcpConfig(env).mcpTitle, "DevSpace Local");
  assert.equal(loadConfig(env).mcpTitle, "DevSpace Remote (Fixture PC)");
  writeDevspaceConfig({ configVersion: 1, workspaces: { allowedRoots: [dir] }, mcp: { deviceName: null, localDeviceSuffix: true } }, env);
  assert.equal(loadLocalMcpConfig(env).mcpTitle, "DevSpace Local");
  assert.equal(loadConfig(env).mcpTitle, "DevSpace Remote");
});
