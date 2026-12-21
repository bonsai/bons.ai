# bons.ai

**bons.ai is one Agent in the Bonsai world, with the role of Meta-Agent for the Agent Network.**

It is not an Agent OS above other repositories. Each repository is an Agent; bons.ai is one of them. As a Meta-Agent, bons.ai observes the network, evaluates which capabilities a goal needs, coordinates Agents through their declared interfaces, and reviews outcomes.

## Model

```text
repo = Agent
agent.md = Agent declaration
list = Agent collection
Skill = Agent capability
System = relation / cooperation among Agents
Meta-Agent = Agent responsible for observing and coordinating an Agent Network
World = field in which Agents exist
```

The basic rule is:

> **1 repo = 1 Agent**

Every Agent describes itself with `agent.md`.

## bons.ai

bons.ai connects people, repositories, skills, sessions, and interfaces through a shared GitHub-centered working environment. It observes the world, thinks, forms hypotheses, acts through declared interfaces, and observes again.

```text
World
  ↓
observe
  ↓
think
  ↓
hypothesis
  ↓
select / coordinate
  ↓
action
  ↓
World'
  ↓
observe
  ↺
```

bons.ai is not a subagent and is not defined by one runtime. takt is one possible coding-task runtime that bons.ai can use through an adapter.

Read the [Meta-Agent declaration](docs/meta-agent-declaration.md) for bons.ai's identity and boundaries, the [usage guide](docs/usage.md) for CLI and MCP workflows, and the [inter-delegate MCP guide](mcp/README.md) for the imported coordination adapter. Higher-level CLI and MCP commands remain proposed until implemented.

## Agent

An Agent has complementary aspects:

- **Entity / 実体** — the repository and its contents
- **Behavior / 挙動** — what it does
- **Awareness / 意識** — what it notices and cares about

These are not separate layers. They are complementary aspects of one Agent.

See [`agent.md`](agent.md) for bons.ai's self-declaration.

## Skills

A Skill is an Agent capability.

Skills are not limited to executable actions. Thinking capabilities such as observing, classifying, hypothesizing, and reasoning can also be Skills.

## Relations

Agents cooperate through relationships.

```text
Agent ←→ Agent
   ↕
System
   ↕
World
```

A System is a relation among Agents, not a higher-level Agent.

## Lists

Lists are the exception to the 1-repo-1-agent rule.

A list may enumerate Agents, but it does not become an Agent merely by containing Agent references.

```text
agents.yaml
agents.json
agents.md
    ↓
Agent list
```

## GitHub

GitHub is the canonical shared state.

- repository = Agent
- `agent.md` = self-declaration
- Issue = work
- PR = implementation artifact
- Actions / AW = execution
- list = collection / index

The repository itself remains the source of truth.

## Principle

> **1 repo = 1 Agent.**

> **bons.ai is one Agent among Agents, serving as the network's Meta-Agent.**
