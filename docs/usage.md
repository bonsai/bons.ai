# bons.ai usage

This guide describes the intended workflows for bons.ai as a Meta-Agent. The CLI commands and MCP tool names below are **proposed interfaces** tracked in [issue #5](https://github.com/bonsai/bons.ai/issues/5) and [issue #8](https://github.com/bonsai/bons.ai/issues/8); they are not claims that a released implementation is available.

See [Meta-Agent declaration](meta-agent-declaration.md) for bons.ai's identity and authority boundaries.

## 1. Inspect the network

Start by checking which declarations and interfaces are available:

```text
bons status
bons agents list
bons agents list --capability coding
bons agents show <agent-id>
```

The MCP equivalents are `list_agents(filters?)` and `get_agent(agent_id)`.

Use each Agent's declared identity, capabilities, constraints, and interface. If a declaration is missing or stale, report that as a discovery gap instead of assuming the Agent can do the work.

## 2. Evaluate a team for a goal

Describe the outcome, constraints, and acceptance criteria:

```text
bons team evaluate \
  --goal "Implement issue 42 in bonsai/example" \
  --constraint "Changes must be isolated in a branch or worktree" \
  --expect "A pull request with CI evidence"
```

MCP request:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "evaluate_team",
    "arguments": {
      "goal": "Implement issue 42 in bonsai/example",
      "constraints": [
        "Changes must be isolated in a branch or worktree"
      ],
      "expected_output": [
        "A pull request",
        "CI evidence"
      ]
    }
  }
}
```

The response should show required capabilities, candidate Agents and evidence from their declarations, capability gaps and uncertainty, a minimal team recommendation with rationale, and any action requiring human approval.

Evaluation is a recommendation. It does not start work.

## 3. Delegate through a declared interface

After the target and interface are known, make the assignment explicit:

```text
bons task delegate \
  --agent <agent-id> \
  --input "Implement issue 42 in bonsai/example" \
  --expect "PR URL and CI result" \
  --constraint "Do not merge"
```

MCP request:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "delegate_task",
    "arguments": {
      "agent_id": "<agent-id>",
      "task": "Implement issue 42 in bonsai/example",
      "expected_output": [
        "PR URL",
        "CI result"
      ],
      "constraints": [
        "Do not merge"
      ]
    }
  }
}
```

A successful response returns a task reference and the target interface used. It distinguishes “accepted by the interface” from “completed.” bons.ai does not infer that a process was spawned just because a task was delegated.

If no supported interface exists, bons.ai returns the gap and possible next steps. It must not silently fall back to an unrelated subagent or runtime.

## 4. Use takt as a coding runtime

When the selected work is a GitHub coding issue and takt is the appropriate declared runtime, start a run with the repository and issue made explicit:

```text
bons takt start \
  --repo bonsai/example \
  --issue 42 \
  --workflow simple-mini \
  --provider opencode \
  --model <model>
```

MCP request:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "start_takt_run",
    "arguments": {
      "repo": "bonsai/example",
      "issue": 42,
      "workflow": "simple-mini",
      "provider": "opencode",
      "model": "<model>"
    }
  }
}
```

The response returns a run reference and identifies takt as the runtime. It does not include credentials. Provider, model, and workflow must be supported by the installed takt configuration; invalid values return a structured error.

## 5. Track work and inspect artifacts

```text
bons tasks list --status running
bons tasks get <task-id>
bons runs list --status running
bons runs get <run-id>
```

The corresponding MCP tools are `get_task`, `list_runs`, and `get_run`. A task view links to runtime state rather than replacing it. A run view identifies its source runtime and links to durable artifacts such as an issue, branch, commit, or PR.

Logs are fetched in a bounded range or as a tail. Results must not expose secret values.

## 6. Review the result

Compare the artifact with the original request and acceptance criteria:

```text
bons task review <task-id> --artifact <artifact-ref>
```

The proposed MCP tool is `evaluate_artifact(task_id, artifact_ref)`. It returns evidence for each acceptance criterion, unresolved concerns, and a clear outcome. Reviewing an artifact does not merge a PR or approve a deployment.

## 7. Cancel a runtime run

Cancellation is a runtime action and is offered only when the runtime supports it:

```text
bons runs cancel <run-id>
```

MCP: `cancel_run(run_id)`.

The response distinguishes a cancellation request from a confirmed stopped run. The runtime remains authoritative for the final state.

## Permission and state rules

- Listing and reading declarations, tasks, runs, and artifacts are read-only.
- Team evaluation is advisory and does not assign work.
- Delegation, run start, and cancellation are explicit actions with visible targets and inputs.
- Approval requirements come from the target interface and network policy.
- Agent identity and capability are read from the Agent's declaration; runtime execution state is read from that runtime.
- Every action returns references that let a person inspect the request and its result.


## Existing coordination MCP adapter

bons.ai now includes the imported `inter-delegate` stdio MCP adapter under `mcp/`. It provides a concrete first interface for local Agent coordination. See [mcp/README.md](../mcp/README.md) for setup and side effects.

Current tool names include:

- **Observe / route:** `delegate_detect`, `delegate_model`, `delegate_providers`, `delegate_status`, `delegate_config`, `kanban_list`, `kanban_board`, `team_list`, `wt_list`, `org_status`
- **Coordination state:** `kanban_reserve`, `kanban_claim`, `kanban_update`, `team_register`, `team_ping`
- **Runtime / worktree actions:** `delegate_route`, `kanban_dispatch`, `wt_create`, `wt_remove`, `wt_prune`

The tool names listed above are the imported server's actual contract. The higher-level names in the earlier examples (`evaluate_team`, `delegate_task`, `evaluate_artifact`) remain proposed bons.ai core interfaces. The Meta-Agent can use this adapter as an execution and coordination interface while keeping its network-level responsibilities broader than this one server.

Tools that reserve or update cards, register or ping an Agent, execute a dispatch, or mutate Git worktrees have local side effects. Review arguments and the adapter guide before calling them. `delegate_route` is non-executing unless `execute=true`; `kanban_dispatch` can also execute when explicitly requested.
