# Inter-Delegate MCP adapter

This is bons.ai's first imported Agent coordination adapter. It preserves the existing local Inter-Delegate server's task routing, work reservation, team registry, Git worktree management, and organization status tools.

The adapter is one interface in the Meta-Agent system. It does not define bons.ai as a subagent, and it does not implement every planned bons.ai interface.

## Requirements

- Node.js with CommonJS support
- Git on PATH for worktree tools
- An optional local OpenCode executable for routes that execute OpenCode

## Run

Use the server path in your MCP client configuration:

```json
{
  "mcpServers": {
    "inter-delegate": {
      "command": "node",
      "args": ["<bons.ai-repo>/mcp/inter-delegate-server.js"],
      "env": {
        "DELEGATE_CONFIG": "<user-config>/delegate-config.json",
        "KANBAN_DIR": "<user-data>/bons.ai/kanban",
        "OPENCODE_EXE": "<path-to-opencode-executable>"
      }
    }
  }
}
```

All three environment values are optional. Defaults are:

- `DELEGATE_CONFIG`: `~/.kilo/delegate-config.json`
- `KANBAN_DIR`: `~/.kilo/kanban`
- `OPENCODE_EXE`: the existing Windows Scoop OpenCode path under the user's home directory

The board is stored at `$KANBAN_DIR/board.json`. It is the adapter's local source of truth for kanban cards and registered agents. Do not point two independent boards at the same path unless they are intended to share state.

## Tools

### Observe and route

- `delegate_detect`, `delegate_model`, `delegate_providers`, `delegate_status`, `delegate_config`
- `kanban_list`, `kanban_board`
- `team_list`
- `wt_list`
- `org_status`

`delegate_config` redacts fields whose names indicate tokens, secrets, passwords, API keys, authorization, or credentials. Keep credentials out of config files where possible.

### Change coordination state

- `kanban_reserve`, `kanban_claim`, `kanban_update`
- `team_register`, `team_ping`

These tools write to the local board.

### Dispatch or change worktrees

- `delegate_route` — read-only by default. Set `execute=true` to run a supported OpenCode command.
- `kanban_dispatch` — records a dispatch. Set `execute=true` to execute when a supported command is available.
- `wt_create`, `wt_remove`, `wt_prune` — invoke Git worktree operations. `wt_remove` removes the worktree path; the branch remains unless Git itself reports otherwise.

These operations have local side effects. Review target, repo, and path arguments before calling them. Do not use a broad permission-bypass flag for this server.

## Configuration example

A minimal routing configuration can be stored in the user's own config file:

```json
{
  "taskRouting": {
    "codeAnalysis": {
      "when": { "contains": ["review", "refactor", "コード"] },
      "delegatesTo": "opencode"
    }
  },
  "delegationGraph": {
    "opencode": {
      "canDelegateTo": ["cline.tasks", "kilo.plugin"],
      "providers": ["configured-locally"]
    }
  }
}
```

The server has built-in keyword fallbacks when a task type is not configured. Inspect `delegate_detect` before choosing to execute a route.

## Relationship to planned interfaces

The tools above are the imported Inter-Delegate contract. Names such as `list_agents`, `evaluate_team`, and `delegate_task` in the Meta-Agent usage guide are proposed bons.ai core interfaces; they are not aliases provided by this adapter today.
