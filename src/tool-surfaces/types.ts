import type { JsonObject } from "../json-value.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ProcessSessionManager } from "../process-sessions.js";
import type { McpConfig } from "../config.js";
import type { WorkspaceRegistry } from "../workspaces.js";

export const WORKSPACE_APP_URI = "ui://devspace/workspace-app.html";

export const toolNames = {
  openWorkspace: "open_workspace",
  listDirectory: "list_directory",
  searchText: "search_text",
  read: "read",
  readMany: "read_many",
  write: "write",
  edit: "edit",
  shell: "bash",
} as const;

export const READ_ONLY_TOOL_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

export const WRITE_TOOL_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
};

export const EDIT_TOOL_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
};

export const SHELL_TOOL_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
};

export type ToolContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export interface ToolLogFields {
  tool: string;
  workspaceId?: string;
  path?: string;
  workingDirectory?: string;
  command?: string;
  commandLength?: number;
  operationId?: string;
  pid?: number;
  sessionId?: number;
  running?: boolean;
  exitCode?: number;
  outputTruncated?: boolean;
  pollMode?: "single" | "progress";
  progressHeartbeats?: number;
  success: boolean;
  durationMs: number;
  error?: string;
}

export interface DiffStats {
  additions: number;
  removals: number;
}

export interface ToolDefinitionMeta extends Record<string, unknown> {
  ui: {
    resourceUri: string;
    visibility: ["model"];
  };
}

export type EmptyToolDefinitionMeta = JsonObject & {
  "ui/resourceUri"?: string;
};

export interface ToolWidgetDescriptorMeta {
  _meta: ToolDefinitionMeta | EmptyToolDefinitionMeta;
}

export interface ToolRegistrationContext {
  server: Pick<McpServer, "registerTool" | "registerResource">;
  config: McpConfig;
  workspaces: WorkspaceRegistry;
  processSessions: ProcessSessionManager;
}

export interface ToolInstructionContext {
  agents: string;
  skills: string;
}

export type ToolSurfaceName = "codex" | "claude";

export interface ToolSurface {
  register(context: ToolRegistrationContext): void;
  instructions(context: ToolInstructionContext): string;
}
