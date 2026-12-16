> This is a downstream DevSpace source snapshot with local patches. Read
> [DOWNSTREAM.md](DOWNSTREAM.md) for provenance, scope, and the update boundary.

<p align="center">
  <picture>
    <img src="https://raw.githubusercontent.com/Waishnav/devspace/main/.github/assets/devspace-logo.png" alt="DevSpace logo" width="140">
  </picture>
</p>

<h1 align="center">DevSpace</h1>

<p align="center">Give ChatGPT, Claude, and Grok Bot your computer. Let any coding agent hand work to any other.</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@waishnav/devspace"><img alt="npm" src="https://img.shields.io/npm/v/%40waishnav%2Fdevspace?style=flat-square" /></a>
  <a href="https://github.com/Waishnav/devspace/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/Waishnav/devspace/ci.yml?style=flat-square&branch=main" /></a>
  <a href="https://github.com/Waishnav/devspace/blob/main/LICENSE"><img alt="License" src="https://img.shields.io/npm/l/%40waishnav%2Fdevspace?style=flat-square" /></a>
</p>

![DevSpace in ChatGPT: opening a workspace, fixing a bug, delegating a review to Codex, and reviewing the changes](https://raw.githubusercontent.com/Waishnav/devspace/main/website/public/media/devspace-in-chatgpt.gif)

DevSpace is the agent-agnostic layer between the AI you talk to and the coding
agents on your machine. It does two things:

- **Connects MCP hosts to your machine.** ChatGPT, Claude, and proactive agents
  like Grok Bot, OpenClaw, and Hermes open a workspace, read and edit files, run
  your tests, and show you a review card of the diff — against your real
  checkout, through a tunnel you own.
- **Lets agents delegate to each other.** Codex, Claude Code, OpenCode, Pi,
  Cursor, Copilot, and Grok Build run as subagents of whichever agent is in
  charge, using the CLIs and subscriptions you already have. Parallel writers
  get their own Git worktrees.

Your agent stays the orchestrator: DevSpace never runs a hidden agent loop of
its own. And there is no DevSpace service — everything runs locally with your
credentials.

## Sponsors and Special Thanks
<!--

<table>
  <thead>
    <tr>
      <th>Sponsor</th>
      <th>About</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td align="center" width="220">
        <a href="https://rebates.ai/">
          <img
            src="https://app.rebates.ai/brand/rebates-lockup.svg"
            alt="Rebates"
            width="170"
          >
        </a>
      </td>
      <td>
        <strong>The ads in your terminal pay you.</strong><br><br>
        <a href="https://rebates.ai/">Rebates</a> adds one optional
        sponsored footer to your coding agent and pays you cash back for every
        session in which it is shown. Turn it off at any time.
      </td>
    </tr>
  </tbody>
</table>
-->
<p>
  DevSpace is open to new sponsors.
  <a href="https://x.com/wshxnv">Get in touch to become one.</a>
</p>

## Installation

For the patched Local MCP, use a trusted downstream `.tgz` archive or
[build it from source](DOWNSTREAM.md). Check its SHA-256 against the supplied
checksum. The npm name and version alone cannot distinguish this build from
upstream. Use Node.js >=22.19 and <27 with npm, network access and Git Bash
on native Windows. Installing the archive needs no pnpm or source checkout.

For a fresh local-only installation, choose an unused directory outside
your projects. From the folder containing the archive, substitute its actual
filename below. If DevSpace already serves another client, inspect its
configuration and installation before making changes.

~~~sh
# macOS or Linux
prefix="$HOME/.devspace-local-app"
npm install --prefix "$prefix" ./waishnav-devspace-1.1.1.tgz
# Complete the local configuration below before generating registration
"$prefix/node_modules/.bin/devspace" local-mcp config
~~~

~~~powershell
# Windows PowerShell
$prefix = Join-Path $HOME '.devspace-local-app'
npm.cmd install --prefix $prefix .\waishnav-devspace-1.1.1.tgz
# Complete the local configuration below before generating registration
& "$prefix\node_modules\.bin\devspace.cmd" local-mcp config
~~~

Follow [Device-local MCP](#device-local-mcp-downstream) to approve folders,
register the generated command and read a known file through the client.
To update, close the local connection, install the new archive into the same
prefix, regenerate the registration and reconnect.

To remove, disconnect and remove the client entry, then run
`npm uninstall --prefix "$prefix" @waishnav/devspace` (use `npm.cmd` in
PowerShell). Check the launcher is gone. Remove the dedicated prefix if it
contains only this installation's files. Configuration (`~/.devspace`) and
state (`~/.local/share/devspace`) remain by default. Before deleting saved
data, check `DEVSPACE_CONFIG_DIR`, `storage.stateDir` and any other Local
or Remote clients using those locations. Preserve shared data, projects
and worktrees. Only remove dedicated data with explicit owner approval.

### Upstream installer

The following commands install upstream DevSpace without the local patches.

macOS, Linux, and WSL:

```bash
curl -fsSL https://devspace.run/install | sh
```

Windows (DevSpace also needs Git Bash):

```powershell
powershell -c "irm https://devspace.run/install.ps1 | iex"
```

The installer uses a compatible Node (`>=22.19 <27`) on your `PATH` or
downloads Node 24 LTS for DevSpace alone, installs without `sudo`, and starts
`devspace init`. Rerun it to update. If you manage Node yourself,
`npm install -g @waishnav/devspace` followed by `devspace init` also works.

`devspace init` asks where you will use DevSpace and which agents it may run as
subagents. Each question can also be answered with a flag, so scripts and
agents can set it up without prompts:

```bash
devspace init --yes                                                      # subagents only
devspace init --public-url https://your-tunnel.example.com --roots ~/work # also serve an MCP host
```

**Let your agent set itself up.** The **Copy prompt** button on
[devspace.run](https://devspace.run) copies a prompt you can paste into Codex,
Claude Code, or any agent with a shell. It installs, configures, and checks
DevSpace without asking you anything.

## Use It from Your Coding Agents

Subagents need no server, tunnel, or OAuth. Install the skill that teaches your
agent the workflow, then delegate:

```bash
devspace agents skill --install <claude-code|codex|opencode|agents>
# Cursor: devspace agents skill --install cursor --project

devspace agents run codex "Review the staged diff for correctness"
devspace agents run pi "Check the staged diff for test gaps"
devspace agents wait <id> <id>
```

- **Profiles** turn your "which model for which job" choices into named roles
  (`planner`, `reviewer`, …) as Markdown files you own.
- **Worktrees** (`--worktree`) let agents edit in parallel without touching
  your checkout.
- **Dynamic workflows** (experimental, `DEVSPACE_EXPERIMENTAL_WORKFLOWS=1`) let
  the orchestrator write a small, resumable script with `agent()`,
  `parallel()`, `pipeline()`, and `phase()` instead of prompting step by step.

## Use It from ChatGPT, Claude, Gemini, and Other MCP Hosts

Start a tunnel (Cloudflare Tunnel, ngrok, Pinggy, Tailscale Funnel, or your
own HTTPS reverse proxy) to `http://127.0.0.1:7676`, run `devspace serve`, and
add the public `/mcp` URL as a connector in your host:

```text
https://your-tunnel-host.example.com/mcp
```

Choose OAuth when the host offers an authentication option. When the host
connects, DevSpace opens an Owner password approval page. The password is
stored in `~/.devspace/auth.json`; keep it private. On macOS, copy it without
printing it using `jq -r '.ownerToken' ~/.devspace/auth.json | pbcopy`.

For Gemini's custom MCP apps, preserve the existing entries in
`oauth.allowedRedirectHosts` in `~/.devspace/config.jsonc` and add the exact
Google callback hosts needed by [Google's OAuth integration guide](https://developers.google.com/connected-apps/mcp/oauth):
`oauth-redirect.googleusercontent.com`,
`oauth-redirect-sandbox.googleusercontent.com`, and
`oauth-redirect-test.googleusercontent.com`. Dynamic registration may contain
multiple redirect URIs, so allowing only the visible production callback
may still result in a registration rejection. Restart the existing DevSpace
service when idle and retry the connection; leave Client ID and Client Secret
blank for dynamic registration. Existing approved OAuth clients do not need
re-registration. The server resolves an omitted OAuth scope to the configured
default scope before approval, and supports the upstream stateless MCP
initialize/tools-list protocol alongside the current protocol. Both paths
require the same OAuth and resource checks. Host availability and end-to-end
tool compatibility depend on the client; successful registration alone does
not prove the full flow.

Persistent server settings live in `config.jsonc`: use `tools.mode` for an
optional tool-surface override, `server.trustProxy` for the reverse proxy,
and `logging.format` for log formatting. Leave `tools.mode` unset for host
detection; unknown hosts receive the Claude surface by default. If a service
manager already runs DevSpace, use that service lifecycle rather than
starting a second server.

Once connected, the host can open one of your allowed project folders as a
workspace and:

- read, write, and edit files, and search code
- run shell commands for tests, builds, Git, and package scripts
- use isolated Git worktrees for parallel sessions
- follow project instructions from `AGENTS.md` and `CLAUDE.md`, and discover
  your skills
- show a change-review card at the end of a turn
- delegate to your coding agents through the same `devspace agents` CLI

> [!NOTE]
> Using DevSpace as an MCP connector isn't against OpenAI's Usage Policies — it's
> a standard custom App/connector setup, and writing or running code isn't a
> restricted use case. But your account is governed by your usage, not by
> DevSpace. Don't point it at anything that would violate your provider's terms.
> Used normally, you're fine. (Based on OpenAI's Usage Policies and Service Terms
> as of June 2026.)

## Device-local MCP (downstream)

Local MCP uses the same workspace tools over standard stdio. The MCP client
launches the command on its own computer; it needs neither a public URL nor an
OAuth password. Configure explicit project roots in `~/.devspace/config.jsonc`
before connecting. A local-only setup can use this minimal configuration:

```json
{
  "configVersion": 1,
  "workspaces": { "allowedRoots": ["/absolute/path/to/project"] }
}
```

On Windows, use the actual Windows path (JSON backslashes must be escaped) and
install Git Bash, or use the WSL installation for WSL files and tools. Run
`devspace local-mcp config` to generate the stdio client registration with
absolute Node and CLI paths. Paste it into a compatible local MCP host's
configuration, or use the command and arguments in its registration UI.
The client owns the local process; closing the connection stops its execution
sessions. Local MCP uses the configured tool surface (default Claude-compatible),
does not start an HTTP listener, and does not expose the remote-only web cards
or incoming remote artifact downloads. Files and shell tools run under your OS
user's permissions; allowed roots govern workspace admission, not a shell sandbox.

Local stdio selects its tools before the client connects. Keep the default
for `bash`, `write` and `edit`, or add `"tools": { "mode": "codex" }` at the
top level of `config.jsonc` for `exec_command`, `apply_patch` and process
controls. Reconnect after changing this setting. On native Windows the
default `bash` tool needs Bash. Codex-mode `exec_command` uses the Windows
command interpreter by default. Invoke Bash explicitly for Bash syntax.
For a terminal, set `tty: true` and keep the optional `@lydell/node-pty`
dependency installed. Set `columns` and `rows` at launch or resize via
`write_stdin`. Windows terminals use ConPTY.

When reopening a workspace, pass its `instruction_revision` as
`known_instruction_revision` only if the original instructions are still
in context. A match returns `instructions_unchanged: true` and omits the
bodies. A changed revision returns refreshed instructions. For Git review,
use `show_changes` with `since: "workspace_open"` or the default
`"last_shown"`. Set `mark_reviewed: false` to inspect without advancing
the baseline.

The remote command remains `devspace serve` with OAuth. Device labels default
to the computer hostname for Remote; Local has no suffix by default. Set
`devspace config set deviceName "My laptop"` to choose a friendly name,
`devspace config set deviceName null` to omit the suffix, or
`devspace config set localDeviceSuffix true` to add it to Local as well.
The host may have its own independent display name. These labels do not change
the tool identifiers or confer access to another device. Each computer must
have its own installation and authorization; do not copy credentials between them.

## Mental Model

DevSpace is remote access to selected local folders, plus a way for your
agents to work together.

You decide which roots an MCP host may open. Inside a workspace the host has
powerful local capabilities, including shell execution, so treat a connected
host like a trusted coding partner with access to your machine. Subagents run
with your local user's authority and logins, scoped to the project they are
started from.

## Platform Support

DevSpace supports Linux, macOS, and Windows environments with a Bash-compatible
shell.

| Platform                                          | Status            | Notes                                          |
| ------------------------------------------------- | ----------------- | ---------------------------------------------- |
| Linux                                             | Supported         | Requires Node, npm, Git, and Bash.             |
| macOS                                             | Supported         | Requires Node, npm, Git, and Bash.             |
| Windows with Git Bash, WSL, MSYS2, or Cygwin Bash | Supported         | Git Bash is the simplest native Windows setup. |
| Windows PowerShell or `cmd.exe` only              | Not supported yet | Install Git Bash or use WSL.                   |

Run this to inspect your local setup:

```bash
devspace doctor
```

## Documentation

Full documentation lives at [devspace.run/docs](https://devspace.run/docs):

- [Quickstart](https://devspace.run/docs/quickstart)
- [Connect ChatGPT, Claude, Grok Bot, and other MCP hosts](https://devspace.run/docs/connect/mcp-hosts)
- [Use DevSpace from Codex, Claude Code, Cursor, OpenCode, and bots](https://devspace.run/docs/connect/coding-agents)
- [Subagents](https://devspace.run/docs/orchestration/subagents) and [agent profiles](https://devspace.run/docs/orchestration/profiles)
- [Dynamic workflows](https://devspace.run/docs/orchestration/dynamic-workflows)
- [CLI reference](https://devspace.run/docs/reference/cli) and [configuration reference](https://devspace.run/docs/reference/configuration)
- [Security model](https://devspace.run/docs/concepts/security)
- [Troubleshooting](https://devspace.run/docs/reference/troubleshooting)

## Philosophy

Every piece of software is becoming conversational, and every provider is
racing to make _their_ agent the orchestrator.

In practice, people already pick a different model and harness per task: one
to plan, another to implement, a cheap one to explore, a second vendor to
review. That matrix is personal, and it changes every few weeks.

DevSpace keeps it yours. Whichever agent you talk to — ChatGPT, Claude, Grok
Bot, or a coding agent in your terminal — can reach your machine and hand work
to the others, through explicit, inspectable tools instead of one vendor's
closed loop.

## Built by Waishnav

I'm Waishnav. I like building opinionated products and tools, and DevSpace is one example.

This year, I began my journey to build a one-person, multi-agent company capable of generating millions in revenue. If you want to follow the failures, wins, lessons, and everything in between, come hang out with me on [X](https://x.com/wshxnv).


## More from me

<table>
  <thead>
    <tr>
      <th>Project</th>
      <th>About</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td align="center" width="220">
        <a href="https://gitcms.dev/">
          <img
            src="https://gitcms.dev/brand/gitcms-logo.svg"
            alt="GitCMS"
            width="48"
          /><br />
          <strong>GitCMS</strong>
        </a>
      </td>
      <td>
        <strong>The CMS for code-first and AI-built websites.</strong><br><br>
        GitCMS gives your team, your clients, and AI agents one safe place to
        edit, review, and publish website changes, while everything stays in
        your site’s repository. No migration and no content database.
        <a href="https://gitcms.dev/">Learn more</a>.
      </td>
    </tr>
  </tbody>
</table>

## Local Development

For working on DevSpace itself:

Install pnpm 11.25.0, the version pinned in `package.json`, with
`npm install --global pnpm@11.25.0`, then:

```bash
pnpm install --frozen-lockfile
pnpm dev:seed
pnpm dev
pnpm typecheck
pnpm test
pnpm build
pnpm start
```

`dev:seed` forks your normal DevSpace config and SQLite state into an ignored
checkout-local `.devspace-dev/` directory so source builds and migrations do not
modify your normal installation. Use `pnpm dev:reset` to discard that QA state
and fork it again. See [DEVELOPMENT.md](DEVELOPMENT.md) for worktree
switching, real-host QA, and database-migration workflows.
