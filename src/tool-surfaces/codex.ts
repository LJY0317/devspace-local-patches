import { optionalFields } from "../json-value.js";
import * as z from "zod/v4";
import { applyPatch } from "../apply-patch.js";
import {
  MAX_PROCESS_YIELD_MS,
  type ProcessOperationStatus,
  type ProcessSnapshot,
} from "../process-sessions.js";
import { pollProcessSession } from "../process-polling.js";
import { requestTrace } from "../logger.js";
import {
  EDIT_TOOL_ANNOTATIONS,
  SHELL_TOOL_ANNOTATIONS,
  toolNames,
  type ToolLogFields,
  type ToolRegistrationContext,
} from "./types.js";
import {
  logProcessSnapshot,
  resultOutputSchema,
  runLoggedToolOperation,
  textBlock,
} from "./shared.js";

type CodexRegistration = (context: ToolRegistrationContext) => void;

const UUID_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i;

function uuidString() {
  return z.string().refine((value) => UUID_RE.test(value), "Invalid UUID");
}

const CODEX_INSTRUCTIONS = `Follow instructions from ${toolNames.openWorkspace}. Use ${toolNames.readMany} only for 2-8 already-known independent paths; use ${toolNames.read} when one result determines the next. Batch related read-only shell inspections, not unrelated writes. For exec_command calls that may change state or outlive one response, set operation_id first. After an uncertain response, check process_status before starting another command.`;

export function codexInstructions(): string {
  return CODEX_INSTRUCTIONS;
}

export function registerCodexTools(context: ToolRegistrationContext): void {
  for (const register of CODEX_REGISTRATIONS) {
    register(context);
  }
}

const CODEX_REGISTRATIONS: readonly CodexRegistration[] = [
  registerApplyPatchTool,
  registerCodexProcessTools,
];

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
        files: z.array(
          z.object({
            path: z.string(),
            previous_path: z.string().optional(),
            operation: z.enum(["add", "update", "delete", "move"]),
          }),
        ),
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
      description:
        "Run a shell command; returns on exit or session_id for write_stdin.",
      inputSchema: {
        workspace_id: z.string(),
        cmd: z.string().min(1),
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
          .describe("Wait ms (default 10000, maximum 12000)."),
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
            tty,
            columns,
            rows,
            yieldTimeMs,
            maxOutputTokens,
          });
        },
        processLogFields,
      );

      logProcessSnapshot(config, {
        tool: "exec_command",
        workspaceId,
        snapshot,
      });

      return processToolResponse(snapshot);
    },
  );

  server.registerTool(
    "write_stdin",
    {
      title: "Continue process",
      description:
        "Poll or send input (\\u0003 interrupts) to a session, or resize PTY.",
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
          .describe("Wait ms (maximum 12000); omit to coalesce."),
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
        (result) => processLogFields(result.snapshot),
      );
      const snapshot = pollResult.snapshot;

      logProcessSnapshot(config, {
        tool: "write_stdin",
        workspaceId,
        snapshot,
        pollMode: pollResult.mode,
        progressHeartbeats: pollResult.progressHeartbeats,
      });

      return processToolResponse(snapshot);
    },
  );

  server.registerTool(
    "process_status",
    {
      title: "Process status",
      description:
        "Query operation_id without starting/stopping. io_available=true allows write_stdin.",
      inputSchema: {
        workspace_id: z.string(),
        operation_id: uuidString(),
      },
      outputSchema: processStatusOutputSchema(),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ workspace_id, operation_id }) => {
      const startedAt = performance.now();
      const workspaceId = workspace_id;
      const status = await runLoggedToolOperation(
        config,
        { tool: "process_status", workspaceId },
        startedAt,
        async () => {
          await workspaces.getWorkspace(workspaceId);
          return processSessions.status(workspaceId, operation_id);
        },
      );
      return processStatusToolResponse(status);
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
        capacity: z.object({ unresolved_count: z.number(), terminal_count: z.number(),
          unresolved_limit: z.number(), terminal_limit: z.number() }),
        processes: z.array(z.object(processEntryOutputSchema())),
        next_after_session_id: z.number().nullable(),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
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
      const result = `Registry inventory: ${processes.length} workspace records; ${page.capacity.unresolvedCount}/${page.capacity.unresolvedLimit} unresolved, ${page.capacity.terminalCount}/${page.capacity.terminalLimit} recent terminal. This does not prove any saved PID is still alive.`;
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
    state: z.enum([
      "starting",
      "running",
      "shutdown_requested",
      "exited",
      "signaled",
      "spawn_failed",
      "unknown",
    ]),
    liveness: z.enum(["alive", "not_running", "pid_reused", "unknown"]),
    io_available: z.boolean(),
    started_at: z.string(),
    updated_at: z.string(),
    ended_at: z.string().optional(),
    exit_code: z.number().optional(),
    signal: z.string().optional(),
  })!;
}

function processEntryOutputSchema(): z.ZodRawShape {
  return {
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
  };
}

function processStatusToolResponse(status: ProcessOperationStatus) {
  const io = status.ioAvailable
    ? ` Session I/O is available; continue with write_stdin using session_id ${status.sessionId}.`
    : " Session I/O is not available from this server instance; this status does not represent a recovered stdin/stdout session.";
  const result = `Operation ${status.operationId}: state=${status.state}, liveness=${status.liveness}, io_available=${status.ioAvailable}.${io}`;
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
    },
  };
}

export function processLogFields<T extends Pick<ProcessSnapshot, "sessionId" | "running" | "exitCode" | "signal">>(
  result: T,
): Partial<ToolLogFields> {
  const success = result.running || (!result.signal && result.exitCode === 0);

  const termination = result.signal
    ? `Process terminated by signal ${result.signal}.`
    : `Process exited with code ${result.exitCode ?? "unknown"}.`;

  return {
    sessionId: result.sessionId,
    running: result.running,
    exitCode: result.exitCode,
    success,
    ...optionalFields(success ? undefined : { error: termination }),
  };
}
