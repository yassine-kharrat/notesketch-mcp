# NoteSketch MCP: an MCP server for AI-drawn study diagrams

AI assistants draw auto-laid-out diagrams on a study whiteboard, check them for overlaps and arrow crossings, and push updates live to your browser.

![NoteSketch MCP RAG Architecture Demo — Prompt -> Live Containers + LaTeX + Code -> Step Playback](docs/demo.gif)

---

## How It Works

![NoteSketch MCP Architecture — AI Client -> MCP Server -> Dagre Layout & Routing -> Validator -> Live Browser Board or render_whiteboard](docs/how-it-works.png)

---

## Setup

### One-Command Local Install
Requires Node 22.13+.
```bash
git clone https://github.com/yassine-kharrat/notesketch-mcp.git && cd notesketch-mcp && npm ci && npm start
```
Runs at `http://127.0.0.1:3456` (Windows users can also double-click `start.bat` or run `npm run shortcut` for a Desktop icon).

### Connect an MCP Client
Register `mcp-server.js` in Claude Desktop, Claude Code, or Antigravity (replacing `/path/to/notesketch-mcp`):
```json
{
  "mcpServers": {
    "notesketch": {
      "command": "node",
      "args": ["/path/to/notesketch-mcp/mcp-server.js"],
      "env": { "NOTESKETCH_URL": "http://127.0.0.1:3456" }
    }
  }
}
```

### Run Verification Locally
```bash
npm test                 # 11/11 unit, MCP integration & security tests
npm run bench:tokens     # cl100k_base BPE ablation + pixel vision cost
npm run bench:diagrams   # 20-diagram comparison + failure PNG generation
npm run eval:scenarios   # 10 scripted stdio MCP scenarios
```

---

## Benchmarks

### 20-Task Diagram Suite (`npm run bench:diagrams`)
Evaluated across 20 fixed specs (`D01` linear chains to `D20` multi-container cycles with long wrapping labels). `heuristic_baseline` computes BFS-layered coordinates, single-line box widths, and straight center-to-center arrows without Dagre or obstacle routing; `validateWhiteboard()` checks **shape overlaps**, **clipped text**, and **arrows crossing through shapes**.

| Strategy | Pass Rate (`0` issues) | Overlaps | Clipped Texts | Edge Crossings | Avg Calls | Avg Tokens (`cl100k_base` + Vision) | Total time (20 diagrams) |
|---|---:|---:|---:|---:|---:|---:|---:|
| `heuristic_baseline` (BFS + straight edges) | `12/20` (`60%`) | `0` | `6` | `21` | `1.0` | `947` | `39ms` |
| `dagre` (`draw_diagram`) | **`20/20` (`100%`)** | **`0`** | **`0`** | **`0`** | **`1.0`** | **`533`** | **`90ms`** |

*I wrote these 20 cases and tuned the layout against them: 20/20 means no known failures on this set, not general reliability.*

### Token Optimization Ablation (`npm run bench:tokens`)
Real BPE token counts (`js-tiktoken` `cl100k_base`) on the 49-element RAG note fixture, separating each optimization step:

| `read_note` Stage | `cl100k_base` Tokens | Step Delta | Cumulative |
|---|---:|---:|---:|
| 0. Pretty JSON (raw, incl. duplicate `plainText`) | `5,369` | baseline | baseline |
| 1. Compact JSON (`JSON.stringify`) | `3,509` | `-35%` | `-35%` |
| 2. + Drop duplicate `plainText` | `3,417` | `-3%` | `-36%` |
| 3. + Normalize whiteboard to flat table (Compact JSON) | `1,541` | `-55%` | `-71%` |
| 4. + **TOON** on normalized payload (default `read_note`) | **`1,077`** | **`-30%`** | **`-80%`** |
| 5. + Scoped read (`sections: ["notes"]`, TOON) | **`245`** | `-77%` | **`-95%`** |

- **Vision token cost (pixel-based, not base64 length)**: Default `render_whiteboard` caps width at `960px` (`960x351` = `~450` Anthropic / `425` OpenAI high tokens) vs. `1400x512` (`~956` Anthropic / `595` OpenAI high, `-53%` pixels).
- **10 scripted end-to-end MCP scenarios (`npm run eval:scenarios`)**: **`10/10` (`100%`)** over real `stdio` JSON-RPC 2.0, avg `2.9` tool calls, avg `626` `cl100k_base` + vision tokens, `781ms` total *(scripted deterministic MCP scenarios; no live LLM sampling in CI)*.

---

## Three Design Decisions

1. **Offload 2D Geometry & Routing to Dagre (`lib/layout.js`)**: My heuristic baseline fails 8 of the 20 diagrams, with 21 arrow crossings and 6 clipped labels. Accepting high-level `{nodes, edges, containers}` specs, wrapping text (`sizeNodeForText`), and routing detours around obstacles uses 44% fewer tokens than that baseline (`947 -> 533`) and hits `20/20`.
2. **PNG rendering is on demand**: geometry checks run on every write. Rendering adds about 0.23 s and ~354 vision tokens per diagram, so it is kept for visual inspection.

   ![Render-and-check verification loop](docs/render-check.gif)
   *Injected error: validator detects it, agent fixes it.*

3. **Hybrid TOON + Compact JSON (`lib/toon.js`)**: Using TOON (`@toon-format/toon`) everywhere backfires on raw nested whiteboard JSON (`3,838` vs. `3,050` `cl100k_base` tokens, `+26%` worse). We use **TOON** strictly for uniform tabular arrays (`list_notes`, normalized `read_note` elements `-30%`, `manage_quiz` lists) and **Compact JSON** for raw nested objects and mutations—plus stripping inline `data:image/...;base64,...` bombs from HTML reads.

---

## Limitations & Failure Cases (`docs/failures/`)

1. **Heuristic Placement & Long Wrapping Labels (`D08`) — Fixed**: Single-line width heuristics clip long labels; solved by `sizeNodeForText` + Dagre ranking. Our scenario runner also caught a `2px` overflow on `"Flags (3)"` in the 3-bit IPv4 packet field (`T07`), fixed by widening the packet ruler from `640px` to `768px`.
   | Heuristic Baseline Placement | Fixed with Dagre + Text Wrapping |
   |---|---|
   | ![Manual clipping failure](docs/failures/failure_1_manual_clipping.png) | ![Fixed Dagre layout](docs/failures/failure_1_fixed_dagre.png) |

2. **Multi-Back-Edge Crossings in Dense FSMs (`D14`) — Open Limitation**: Shape boxes do not overlap and arrows avoid box interiors (`edgeCrossings: 0`), but multiple bottom feedback cycles (`rst`, `reopen`) share port lanes and cross each other. Orthogonal channel staggering is not yet implemented.
   ![Dense back-edge crossing](docs/failures/failure_2_dense_edge_labels.png)

3. **Detour Lanes Brushing Neighbor Shapes (`D20`) — Open Limitation**: Expanding `cloud` padding fixed cloud-label collisions, but `routeConnector` only checks blockers along the original direct segment, so a detour (`backoff`) can still pass close to an adjacent box (`Auth Service`).
   ![Cross-container detour lane](docs/failures/failure_3_cross_container.png)

---

## Further Documentation

- [docs/architecture.md](docs/architecture.md) — Full system diagram, 19-tool MCP inventory, token methodology, and 10 scripted scenario results
- [docs/security.md](docs/security.md) — DNS-pinned SSRF protection, browser `Host`/`Origin` isolation, and PDF path containment
- [.github/workflows/ci.yml](.github/workflows/ci.yml) — Automated CI across Node 22 and 24
- [LICENSE](LICENSE) — MIT License
