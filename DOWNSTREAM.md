# DevSpace downstream source

This repository contains [Waishnav/DevSpace](https://github.com/Waishnav/devspace)
source plus local changes. The upstream MIT license and contributor notices remain in the
tree. Its last verified upstream base when this independent public history was created was
`531d3f973f09f7b6b4993c9ff58f80a4514b9ba2` on `upstream/main`.

The current upstream base is `559781284677e5b128aa44a2c95f8bdb0c72b7c0` (v1.1.1).
Both Claude and Codex tool surfaces come from upstream. The downstream ACP
launchers retain broader permissions for some providers, including
`--allow-all` for Copilot. Use this build only with trusted projects.
Choosing the Codex tool surface does not set agent permissions.

The local changes add device-local stdio MCP, configurable device display names, and OAuth host interoperability, in addition to managed worktree ownership, restart-safe process provenance,
bounded command and read behavior, capability-gated progress, privacy-safe request and
incident diagnostics, and timer-driven idle lifecycle. Diagnostic evidence is generated
only on demand or on the corresponding failure path; private logs, authentication state,
and host-specific incident records are not part of this repository.

Tool results are also changed to cost fewer tokens: text is sent once, without a structured
copy, and names the current instruction revision so that a long conversation can notice an
edited instruction file. Search covers the files Git tracks before ignored output. Commands
start with standard input closed unless `interactive` or `tty` is set, one wait lasts up to
45 seconds, and `process_status` can wait and return a finished command's output again.

Use [README](README.md) for the downstream installation and Local/Remote setup.
For an upstream feature overview, see [quickstart](https://devspace.run/docs/quickstart).
Install the Node.js and pnpm versions declared in `package.json`, then run
`pnpm install --frozen-lockfile`, `pnpm test`, and `pnpm pack`. Install the
resulting archive with `npm install -g <archive.tgz>`. A source build or package
installation does not restart any already-running DevSpace server. See README
for supported Windows shell environments.

This repository began with one independent source commit. The v1.1.1 update records
`upstream/main` as a merge parent while preserving local history. Future upstream updates
can use a normal Git merge, then reconcile only the affected local behavior and verify
its contracts. The old legacy JSON configuration migration remains intentionally disabled.
CI gates typechecks, tests, and package installation; upstream's style-heavy lint is not a
downstream release gate for the existing local patch style.
