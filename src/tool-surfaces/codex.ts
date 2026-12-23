import { optionalFields } from "../json-value.js";
import * as z from "zod/v4";
import { applyPatch } from "../apply-patch.js";
import {
  listWorkspaceDirectory,
  MAX_DIRECTORY_ENTRIES,
  MAX_SEARCH_QUERY_CHARS,
  MAX_SEARCH_RESULTS,
  searchWorkspaceText,
} from "../exploration.js";
import {
  MAX_PROCESS_YIELD_MS,
  type ProcessOperationStatus,
  type ProcessSnapshot,
  type TruncatedOutput,
} from "../process-sessions.js";
import { pollProcessSession } from "../process-polling.js";
import { requestTrace } from "../logger.js";
import {
  EDIT_TOOL_ANNOTATIONS,
  READ_ONLY_TOOL_ANNOTATIONS,
  SHELL_TOOL_ANNOTATIONS,
  toolNames,
  type ToolLogFields,
  type ToolRegistrationContext,
} from "./types.js";
import {
  resultOutputSchema,
  runLoggedToolOperation,
  textBlock,
} from "./shared.js";

type CodexRegistration = (context: ToolRegistrationContext) => void;

const UUID_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i;

function uuidString() {
  return z.string().refine((value) => UUID_RE.test(value), "Invalid UUID");
}

const CODEX_INSTRUCTIONS = `Use ${toolNames.listDirectory} and ${toolNames.searchText} to locate files before reading. For exec_command calls that may change state or outlive one response, set operation_id first; after an uncertain response, check process_status before retrying. Tool calls are limited: wait with the maximum yield_time_ms or wait_ms instead of polling often.`;

export function codexInstructions(): string {
  return CODEX_INSTRUCTIONS;
}

export function registerCodexTools(context: ToolRegistrationContext): void {
  for (const register of CODEX_REGISTRATIONS) {
    register(context);
  }
}

const CODEX_REGISTRATIONS: readonly CodexRegistration[] = [
  registerCodexExplorationTools,
  registerApplyPatchTool,
  registerCodexProcessTools,
];

function registerCodexExplorationTools(context: ToolRegistrationContext): void {
  const { server, config, workspaces } = context;

  server.registerTool(
    toolNames.listDirectory,
    {
      title: "List directory",
      description: "List bounded entries in a relative workspace directory.",
      inputSchema: {
        workspace_id: z.string(),
        path: z.string().optional().describe("Relative dir."),
        limit: z.number().int().min(1).max(MAX_DIRECTORY_ENTRIES).optional(),
      },
      outputSchema: resultOutputSchema({
        path: z.string(),
        entries: z.array(z.unknown()),
        has_more: z.boolean(),
      }),
      annotations: READ_ONLY_TOOL_ANNOTATIONS,
    },
    async ({ workspace_id, path, limit }) => {
      const startedAt = performance.now();
      const listing = await runLoggedToolOperation(
        config,
        { tool: toolNames.listDirectory, workspaceId: workspace_id, path },
        startedAt,
        async () => {
          const workspace = await workspaces.getWorkspace(workspace_id);
          return listWorkspaceDirectory(workspaces, workspace, { path, limit });
        },
      );

      const lines = listing.entries.map((entry) =>
        entry.kind === "directory" ? `${entry.name}/` : entry.name,
      );
      const header = `Directory ${listing.path} (${listing.entries.length} entries${listing.hasMore ? ", truncated" : ""})`;
      const result = lines.length > 0 ? `${header}\n${lines.join("\n")}` : `${header}\n(empty)`;

      return {
        content: [textBlock(result)],
        structuredContent: {
          result,
          path: listing.path,
          entries: listing.entries,
          has_more: listing.hasMore,
        },
      };
    },
  );

  server.registerTool(
    toolNames.searchText,
    {
      title: "Search text",
      description: "Search bounded text recursively, project files before Git-ignored ones.",
      inputSchema: {
        workspace_id: z.string(),
        query: z.string().min(1).max(MAX_SEARCH_QUERY_CHARS),
        path: z.string().optional().describe("Relative path."),
        case_sensitive: z.boolean().optional(),
        max_results: z.number().int().min(1).max(MAX_SEARCH_RESULTS).optional(),
      },
      outputSchema: resultOutputSchema({
        path: z.string(),
        matches: z.array(z.unknown()),
        files_scanned: z.number(),
        bytes_scanned: z.number(),
        binary_files_skipped: z.number(),
        oversized_files_skipped: z.number(),
        has_more: z.boolean(),
        scan_complete: z.boolean(),
        ignored_files_partial: z.boolean(),
      }),
      annotations: READ_ONLY_TOOL_ANNOTATIONS,
    },
    async ({ workspace_id, query, path, case_sensitive, max_results }) => {
      const startedAt = performance.now();
      const search = await runLoggedToolOperation(
        config,
        { tool: toolNames.searchText, workspaceId: workspace_id, path },
        startedAt,
        async () => {
          const workspace = await workspaces.getWorkspace(workspace_id);
          return searchWorkspaceText(workspaces, workspace, {
            query,
            path,
            caseSensitive: case_sensitive,
            maxResults: max_results,
          });
        },
      );

      const status = search.hasMore
        ? ", truncated"
        : search.scanComplete
          ? ""
          : ", incomplete scan: some project files were not searched";
      const header = `Search in ${search.path}: ${search.matches.length} match(es) across ${search.filesScanned} file(s)${status}${search.ignoredFilesPartial ? ", Git-ignored files only partly searched" : ""}`;
      const lines = search.matches.map((match) => `${match.path}:${match.line}: ${match.preview}`);
      const result = lines.length > 0 ? `${header}\n${lines.join("\n")}` : header;

      return {
        content: [textBlock(result)],
        structuredContent: {
          result,
          path: search.path,
          matches: search.matches,
          files_scanned: search.filesScanned,
          bytes_scanned: search.bytesScanned,
          binary_files_skipped: search.binaryFilesSkipped,
          oversized_files_skipped: search.oversizedFilesSkipped,
          has_more: search.hasMore,
          scan_complete: search.scanComplete,
          ignored_files_partial: search.ignoredFilesPartial,
        },
      };
    },
  );
}

function processResult(snapshot: ProcessSnapshot): string {
  const status = snapshot.running
    ? `Process running with session ID ${snapshot.sessionId} (operation ${snapshot.operationId}). Poll it with write_stdin using the same workspace_id and session_id. If the original response may have been lost and you supplied operation_id, query process_status with that operation_id instead of starting the command again.`
    : snapshot.signal
      ? `Process exited after signal ${snapshot.signal}.`
      : `Process exited with code ${snapshot.exitCode ?? "unknown"}.`;

  return snapshot.output
    ? `${snapshot.output.replace(/\n$/, "")}\n${status}`
    : status;
}

function processOutputSchema(): Parameters<typeof z.object>[0] {
  return resultOutputSchema({
    session_id: z.number().optional(),
    operation_id: z.string(),
    server_instance_id: z.string(),
    pid: z.number().optional(),
    process_start_identity: z.string().optional(),
    running: z.boolean(),
    exit_code: z.number().optional(),
    signal: z.string().optional(),
    wall_time_ms: z.number(),
    output_truncated: z.boolean(),
  });
}

function processToolResponse(snapshot: ProcessSnapshot) {
  const result = processResult(snapshot);
  const content = [textBlock(result)];

  return {
    content,
    structuredContent: {
      result,
      session_id: snapshot.sessionId,
      operation_id: snapshot.operationId,
      server_instance_id: snapshot.serverInstanceId,
      pid: snapshot.pid,
      process_start_identity: snapshot.processStartIdentity,
      running: snapshot.running,
      exit_code: snapshot.exitCode,
      signal: snapshot.signal,
      wall_time_ms: snapshot.wallTimeMs,
      output_truncated: snapshot.outputTruncated,
    },
  };
}

function registerApplyPatchTool(context: ToolRegistrationContext): void {
  const { server, config, workspaces } = context;

  server.registerTool(
    "apply_patch",
    {
      title: "Apply patch",
      description:
        "Apply a Codex-style workspace patch (add/update/delete/move).",
      inputSchema: {
        workspace_id: z.string(),
        patch: z
          .string()
          .describe("Codex patch (*** Begin/End Patch)."),
      },
      outputSchema: resultOutputSchema({
        additions: z.number(),
        removals: z.number(),
        files: z.array(z.unknown()),
      }),
      annotations: EDIT_TOOL_ANNOTATIONS,
    },
    async ({ workspace_id, patch }) => {
      const startedAt = performance.now();
      const workspaceId = workspace_id;

      const applied = await runLoggedToolOperation(
        config,
        { tool: "apply_patch", workspaceId },
        startedAt,
        async () => {
          const workspace = await workspaces.getWorkspace(workspaceId);

          return applyPatch(workspace.root, patch);
        },
      );

      const paths = applied.files.map((file) => file.path).join(", ");
      const result = `Applied patch to ${applied.files.length} file(s): ${paths}`;
      const content = [textBlock(result)];

      return {
        content,
        structuredContent: {
          result,
          additions: applied.additions,
          removals: applied.removals,
          files: applied.files.map(({ previousPath, ...file }) => ({
            ...file,
            previous_path: previousPath,
          })),
        },
      };
    },
  );
}

function registerCodexProcessTools(context: ToolRegistrationContext): void {
  const { server, config, workspaces, processSessions } = context;

  server.registerTool(
    "exec_command",
    {
      title: "Run command",
      description: "Run a shell command; returns output or session_id.",
      inputSchema: {
        workspace_id: z.string(),
        cmd: z.string().min(1),
        interactive: z
          .boolean()
          .optional()
          .describe("Keep stdin open."),
        tty: z
          .boolean()
          .optional()
          .describe("PTY."),
        columns: z
          .number()
          .int()
          .min(1)
          .max(1_000)
          .optional(),
        rows: z
          .number()
          .int()
          .min(1)
          .max(1_000)
          .optional(),
        working_directory: z
          .string()
          .optional()
          .describe("Relative cwd."),
        operation_id: uuidString()
          .optional()
          .describe("UUID for dedup/recovery."),
        yield_time_ms: z
          .number()
          .int()
          .min(0)
          .max(MAX_PROCESS_YIELD_MS)
          .optional()
          .describe("Wait ms (default 10000, maximum 45000; use the maximum for long commands)."),
        max_output_tokens: z
          .number()
          .int()
          .positive()
          .max(100_000)
          .optional(),
      },
      outputSchema: processOutputSchema(),
      annotations: SHELL_TOOL_ANNOTATIONS,
    },
    async ({
      workspace_id,
      cmd,
      interactive,
      tty,
      columns,
      rows,
      working_directory,
      operation_id,
      yield_time_ms,
      max_output_tokens,
    }) => {
      const startedAt = performance.now();
      const workspaceId = workspace_id;
      const workingDirectory = working_directory;
      const yieldTimeMs = yield_time_ms;
      const maxOutputTokens = max_output_tokens;
      const trace = requestTrace.getStore();

      const snapshot = await runLoggedToolOperation(
        config,
        {
          tool: "exec_command",
          workspaceId,
          workingDirectory: workingDirectory ?? ".",
          command: cmd,
          commandLength: cmd.length,
        },
        startedAt,
        async () => {
          const workspace = await workspaces.getWorkspace(workspaceId);

          const cwd = await workspaces.resolveWorkingDirectory(
            workspace,
            workingDirectory,
          );

          return processSessions.start({
            workspaceId,
            command: cmd,
            cwd,
            workspaceRoot: workspace.root,
            operationId: operation_id,
            requestId: trace?.requestId,
            rpcId: trace?.rpcId,
            interactive,
            tty,
            columns,
            rows,
            yieldTimeMs,
            maxOutputTokens,
          });
        },
        processLogFields,
      );

      return processToolResponse(snapshot);
    },
  );

  server.registerTool(
    "write_stdin",
    {
      title: "Continue process",
      description: "Poll, write input (\\u0003 interrupts), or resize PTY.",
      inputSchema: {
        workspace_id: z.string(),
        session_id: z.number(),
        chars: z
          .string()
          .optional()
          .describe("Input; omit to poll."),
        columns: z
          .number()
          .int()
          .min(1)
          .max(1_000)
          .optional(),
        rows: z
          .number()
          .int()
          .min(1)
          .max(1_000)
          .optional(),
        yield_time_ms: z
          .number()
          .int()
          .min(0)
          .max(MAX_PROCESS_YIELD_MS)
          .optional()
          .describe("Wait ms (maximum 45000); omit to coalesce."),
        max_output_tokens: z
          .number()
          .int()
          .positive()
          .max(100_000)
          .optional(),
      },
      outputSchema: processOutputSchema(),
      annotations: SHELL_TOOL_ANNOTATIONS,
    },
    async ({
      workspace_id,
      session_id,
      chars,
      columns,
      rows,
      yield_time_ms,
      max_output_tokens,
    }, extra) => {
      const startedAt = performance.now();
      const workspaceId = workspace_id;
      const sessionId = session_id;
      const yieldTimeMs = yield_time_ms;
      const maxOutputTokens = max_output_tokens;

      const pollResult = await runLoggedToolOperation(
        config,
        { tool: "write_stdin", workspaceId },
        startedAt,
        async () => {
          await workspaces.getWorkspace(workspaceId);

          return pollProcessSession(
            processSessions,
            { workspaceId, sessionId, chars, columns, rows, yieldTimeMs, maxOutputTokens },
            { signal: extra.signal, progressToken: extra._meta?.progressToken,
              sendNotification: extra.sendNotification },
          );
        },
        (result) => ({
          ...processLogFields(result.snapshot),
          pollMode: result.mode,
          progressHeartbeats: result.progressHeartbeats,
        }),
      );
      const snapshot = pollResult.snapshot;
      return processToolResponse(snapshot);
    },
  );

  server.registerTool(
    "process_status",
    {
      title: "Process status",
      description: "Query or wait for operation_id without starting or stopping it; include_output rereads a finished command's output.",
      inputSchema: {
        workspace_id: z.string(),
        operation_id: uuidString(),
        wait_ms: z.number().int().min(0).max(MAX_PROCESS_YIELD_MS).optional(),
        include_output: z.boolean().optional(),
        max_output_tokens: z.number().int().positive().max(100_000).optional(),
      },
      outputSchema: processStatusOutputSchema(),
      annotations: READ_ONLY_TOOL_ANNOTATIONS,
    },
    async ({ workspace_id, operation_id, wait_ms, include_output, max_output_tokens }, extra) => {
      const startedAt = performance.now();
      const workspaceId = workspace_id;
      const status = await runLoggedToolOperation(
        config,
        { tool: "process_status", workspaceId },
        startedAt,
        async () => {
          await workspaces.getWorkspace(workspaceId);
          if (wait_ms) await processSessions.waitForOperation(workspaceId, operation_id, wait_ms, extra.signal);
          return processSessions.status(workspaceId, operation_id);
        },
      );
      return processStatusToolResponse(status, include_output
        ? { output: processSessions.retainedOutput(workspaceId, operation_id, max_output_tokens) }
        : undefined);
    },
  );

  server.registerTool(
    "list_processes",
    {
      title: "List processes",
      description: "List saved workspace operations and capacity (no OS probes).",
      inputSchema: {
        workspace_id: z.string(),
        after_session_id: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(50).optional(),
        include_completed: z.boolean().optional(),
      },
      outputSchema: resultOutputSchema({
        observation: z.literal("registry"),
        capacity: z.record(z.string(), z.unknown()),
        processes: z.array(z.unknown()),
        next_after_session_id: z.number().nullable(),
      }),
      annotations: READ_ONLY_TOOL_ANNOTATIONS,
    },
    async ({ workspace_id, after_session_id, limit, include_completed }) => {
      const startedAt = performance.now();
      const page = await runLoggedToolOperation(config, { tool: "list_processes", workspaceId: workspace_id }, startedAt,
        async () => {
          await workspaces.getWorkspace(workspace_id);
          return processSessions.listProcesses({ workspaceId: workspace_id,
            afterSessionId: after_session_id, limit, includeCompleted: include_completed });
        });
      const processes = page.processes.map(status => {
        const { result: _message, ...safe } = processStatusToolResponse(status).structuredContent;
        return safe;
      });
      const result = `Registry inventory: ${processes.length} workspace records; ${page.capacity.unresolvedCount}/${page.capacity.unresolvedLimit} unresolved, ${page.capacity.terminalCount}/${page.capacity.terminalLimit} recent terminal. This does not prove any saved PID is still alive.${processes.map(process => `\n${JSON.stringify(process)}`).join("")}${page.nextAfterSessionId === null ? "" : `\nMore: after_session_id=${page.nextAfterSessionId}`}`;
      return { content: [textBlock(result)], structuredContent: { result, observation: page.observation,
        capacity: { unresolved_count: page.capacity.unresolvedCount, terminal_count: page.capacity.terminalCount,
          unresolved_limit: page.capacity.unresolvedLimit, terminal_limit: page.capacity.terminalLimit },
        processes, next_after_session_id: page.nextAfterSessionId } };
    },
  );
}

function processStatusOutputSchema(): z.ZodRawShape {
  return resultOutputSchema({
    operation_id: z.string(),
    server_instance_id: z.string(),
    session_id: z.number(),
    pid: z.number().optional(),
    process_start_identity: z.string().optional(),
    state: z.string(),
    liveness: z.string(),
    io_available: z.boolean(),
    started_at: z.string(),
    updated_at: z.string(),
    ended_at: z.string().optional(),
    exit_code: z.number().optional(),
    signal: z.string().optional(),
    output: z.string().optional(),
    output_truncated: z.boolean().optional(),
  })!;
}

function processStatusToolResponse(status: ProcessOperationStatus, requested?: { output?: TruncatedOutput }) {
  const running = status.state === "running" || status.state === "starting";
  const ending = running ? "" : status.signal ? ` signal=${status.signal}.` : ` exit_code=${status.exitCode ?? "unknown"}.`;
  const retained = requested === undefined ? ""
    : running ? "\nOutput is returned here once the command ends; until then use write_stdin."
      : requested.output === undefined ? "\nOutput is no longer held by this server."
        : `\nOutput:\n${requested.output.output}`;
  const io = status.ioAvailable
    ? ` Session I/O is available; continue with write_stdin using session_id ${status.sessionId}.`
    : " No unread output or open input is available from this server.";
  const result = `Operation ${status.operationId}: state=${status.state}, liveness=${status.liveness}, io_available=${status.ioAvailable}.${ending}${io}${retained}`;
  return {
    content: [textBlock(result)],
    structuredContent: {
      result,
      operation_id: status.operationId,
      server_instance_id: status.serverInstanceId,
      session_id: status.sessionId,
      pid: status.pid,
      process_start_identity: status.processStartIdentity,
      state: status.state,
      liveness: status.liveness,
      io_available: status.ioAvailable,
      started_at: status.startedAt,
      updated_at: status.updatedAt,
      ended_at: status.endedAt,
      exit_code: status.exitCode,
      signal: status.signal,
      output: requested?.output?.output,
      output_truncated: requested?.output?.truncated,
    },
  };
}

export function processLogFields<T extends Pick<ProcessSnapshot, "operationId" | "pid" | "sessionId" | "running" | "exitCode" | "signal" | "outputTruncated">>(
  result: T,
): Partial<ToolLogFields> {
  const success = result.running || (!result.signal && result.exitCode === 0);

  const termination = result.signal
    ? `Process terminated by signal ${result.signal}.`
    : `Process exited with code ${result.exitCode ?? "unknown"}.`;

  return {
    operationId: result.operationId,
    pid: result.pid,
    sessionId: result.sessionId,
    running: result.running,
    exitCode: result.exitCode,
    outputTruncated: result.outputTruncated,
    success,
    ...optionalFields(success ? undefined : { error: termination }),
  };
}
