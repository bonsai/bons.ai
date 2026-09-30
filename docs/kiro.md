# Kiro × bons.ai

Kiro の Agent / Crew / runtime の考え方を、bons.ai の既存モデルに接続するためのメモ。

## 1. Idea

Kiro を bons.ai の上位概念にしない。

> **bons.ai を Kiro 化するのではなく、Kiro を bons.ai の Runtime Adapter として扱う。**

Kiro は Agent を実行・編成するための runtime。
bons.ai は Agent の意味、関係、状態、世界を定義する。

Kiro Crew のような実行時の編成と、bons.ai の System（Agent 間の関係）は同一ではない。

- System = semantic relation
- Crew = runtime execution
- Agent = repository
- Skill = capability
- World = field
- GitHub = canonical shared state

Kiro の agent definition は、bons.ai の canonical な `agent.md` から投影できる。

```text
agent.md
   ↓
Runtime Adapter
   ↓
Kiro V3 Agent
   ↓
Kiro / Crew runtime
```

## 2. Scheme

### Canonical

```text
bons.ai
├── World
├── Dictionary
├── Ontology
├── Type
├── System
├── Agents
├── Skills
├── Workflows
└── Interfaces / Runtimes
    ├── CLI
    ├── HTTP
    ├── MCP
    ├── GitHub Actions
    ├── OpenCode
    └── Kiro
        ├── V3 Agent
        └── Crew
```

### Agent projection

Kiro V3 の Agent は、bons.ai の Agent declaration を runtime-specific な形へ変換したものとして扱う。

```text
repo
 └── agent.md                 # canonical declaration

      ↓ adapter/compiler

.kiro/
└── agents/
    └── <agent>.md            # Kiro projection
```

Kiro 固有の model / tools / permissions / MCP / resources は Interface / Runtime 側の設定として扱う。

### Execution

```text
World
 ↓
observe
 ↓
think
 ↓
hypothesis
 ↓
action
 ↓
Runtime Adapter
 ↓
Kiro Agent / Crew
 ↓
Issue / PR / file / state
 ↓
World'
```

Crew は複数 Agent の実行を担当できるが、Agent の意味や System の定義を所有しない。

## 3. Ontology

### Core entities

| Entity | Meaning |
|---|---|
| Agent | 世界内で自律的に振る舞う実体。基本単位は repository |
| Skill | Agent が持つ capability |
| System | Agent 間の relation / cooperation |
| World | Agent と System が存在する field |
| Workflow | 行動を実行可能な手順へ定義したもの |
| Interface | Agent / System / World と外部 runtime を接続する境界 |
| Runtime | Agent / Workflow を実際に実行する環境 |
| Adapter | canonical model を特定 runtime に投影する変換層 |
| Crew | Runtime における Agent の実行編成 |
| Session | Runtime 上での一時的な実行文脈 |

### Important distinction

```text
Ontology
  Agent
  Skill
  System
  World

Runtime
  Runtime
  Adapter
  Crew
  Session
```

**Crew を Ontology の中心へ昇格させない。**

Crew は Kiro の runtime concept であり、bons.ai の世界モデルにおける普遍的な上位概念ではない。

## 4. Kiro から取り込むアイデア

Kiro の現在の Agent 構造では、agent definition に model、prompt、tools、permissions、resources、MCP servers などを結び付けられる。また Markdown + YAML frontmatter による Agent 定義も使われている。

bons.ai ではこれをそのまま正典にせず、

```text
agent.md
  ├── identity / declaration
  ├── ontology references
  ├── capabilities
  └── behavioral contract

runtime projection
  ├── model
  ├── tools
  ├── permissions
  ├── resources
  └── MCP
```

という二段構成として捉える。

つまり、

> **Meaning is canonical; execution is projected.**

## 5. Design principles

1. **1 repo = 1 Agent** を維持する。
2. GitHub を shared canonical state とする。
3. `agent.md` を Agent の自己宣言として維持する。
4. Kiro の設定を bons.ai の Ontology に直接混ぜない。
5. Kiro は Runtime Adapter / Interface として追加する。
6. System と Crew を混同しない。
7. Agent definition と runtime configuration を分離する。
8. 同じ Agent を Kiro / OpenCode / Codex / MCP / GitHub Actions へ投影可能にする。
9. runtime-specific configuration は生成物・投影物として扱えるようにする。
10. canonical model は runtime に依存しない。

## 6. One-line model

```text
bons.ai = semantic world model
Kiro    = one execution runtime
Crew    = Kiro runtime orchestration
agent.md = canonical Agent declaration
```

このメモは Kiro の機能を bons.ai に取り込むための設計メモであり、現時点では実装仕様ではない。
