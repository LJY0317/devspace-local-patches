import type { JsonObject, WireInput } from "../json-value.js";
import type { McpRegistrationTarget } from "../mcp-modern-server.js";
import { unsafeNarrow } from "../unsafe-narrow.js";
import { toolNames } from "./types.js";

/**
 * Tools whose text already says everything the model needs. Hosts put both the
 * text and structuredContent into the conversation, so sending both would charge
 * file contents and command output two or three times.
 */
const TEXT_ONLY_TOOLS = new Set<string>([
  toolNames.read,
  toolNames.readMany,
  toolNames.listDirectory,
  toolNames.searchText,
  toolNames.shell,
  "apply_patch",
  "exec_command",
  "write_stdin",
  "process_status",
  "list_processes",
]);

interface Response extends JsonObject {
  isError?: boolean;
  content?: JsonObject[];
}

/**
 * Final shape of every result sent to a host. Code Mode keeps the structured
 * values because it calls the original handlers. Every result except
 * open_workspace names the current instruction revision, so a long conversation
 * can tell that it should reopen the workspace.
 */
export function withModelResponses(
  server: McpRegistrationTarget,
  instructionRevision: (workspaceId: string) => Promise<string | undefined>,
): McpRegistrationTarget {
  return {
    // SAFETY: The registration arguments keep their positions; only the definition and handler are replaced.
    registerTool: unsafeNarrow<McpRegistrationTarget["registerTool"]>((
      name: string,
      definition: JsonObject,
      handler: (...args: WireInput[]) => Promise<Response>,
    ) => {
      const textOnly = TEXT_ONLY_TOOLS.has(name);
      const { outputSchema: _outputSchema, ...withoutOutput } = definition;

      return unsafeNarrow<(...args: WireInput[]) => WireInput>(server.registerTool.bind(server))(
        name,
        textOnly ? withoutOutput : definition,
        async (...args: WireInput[]) => {
          const response = await handler(...args);
          const { structuredContent: _structuredContent, ...text } = response;
          const visible = textOnly ? text : response;

          if (name === toolNames.openWorkspace || visible.isError) return visible;
          const workspaceId = unsafeNarrow<{ workspace_id?: string } | undefined>(args[0])?.workspace_id;
          const revision = workspaceId ? await instructionRevision(workspaceId).catch(() => undefined) : undefined;

          return revision === undefined ? visible : {
            ...visible,
            content: [...(visible.content ?? []), { type: "text", text: `[instruction_revision ${revision}]` }],
          };
        },
      );
    }),
    registerResource: server.registerResource.bind(server),
  };
}
