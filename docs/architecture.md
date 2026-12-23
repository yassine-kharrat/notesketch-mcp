# Architecture & Methodology

## System Architecture

```text
+-----------------------------------------------------------------------+
|  AI Host (Claude Desktop / Claude Code / Antigravity)                 |
+-----------------------------------------------------------------------+
          |  MCP over stdio (JSON-RPC 2.0, 19 tools)
          v
+-----------------------------------------------------------------------+
|  mcp-server.js                                                        |
|  - Auto-bootstraps local server.js if offline                         |
|  - Dagre compound layout + obstacle-avoiding connector routing        |
|  - Non-destructive appending (getAppendY) below existing content      |
|  - Hybrid serializer: TOON (tabular lists) + Compact JSON (nested/raw)|
+-----------------------------------------------------------------------+
          |  Local HTTP API (127.0.0.1:3456, Host/Origin/SSRF guarded)
          v
+-----------------------------------------------------------------------+
|  server.js + lib/*                                                    |
|  - layout.js       Dagre layout, text wrap, routing, 3-way validator  |
|  - board-render.js Server-side SVG -> PNG (@resvg/resvg-js)           |
|  - toon.js         @toon-format/toon + schema normalization           |
|  - latex.js        TeX -> SVG (mathjax-full)                          |
|  - charts.js       Recursive-descent math parser & equation plotter   |
|  - mermaid.js      Mermaid (flowchart/sequence/mindmap) -> native     |
|  - templates.js    Sequence, Mind Map, Neural Net, Bit-Packet layouts |
|  - assets.js       DNS-pinned SSRF fetch, magic bytes, pdfjs slides   |
|  - Atomic persistence (tmp + rename -> data/db.json) + SSE /api/events|
+-----------------------------------------------------------------------+
          |  Server-Sent Events (sourceClientId-deduped live push)
          v
+-----------------------------------------------------------------------+
|  Browser UI (public/index.html, app.js, whiteboard.js)                |
|  Notes Mode  <-->  Resizable Split Mode  <-->  Whiteboard Mode        |
+-----------------------------------------------------------------------+
```

---

## Token Ablation & Vision Methodology (`npm run bench:tokens`)

Text tokens are measured with `js-tiktoken` (`cl100k_base` BPE) on a deterministic 49-element RAG note fixture (`scripts/benchmark-tokens.js`). Vision tokens are computed from pixel dimensions (`width * height`), not base64 string length:
- Anthropic formula: `ceil((w * h) / 750)` (after fitting long edge <= 1568)
- OpenAI `high` detail formula: `85 + 170 * ceil(w/512) * ceil(h/512)` (after fitting 2048 & shortest side 768)

| Stage | `cl100k_base` Tokens | Step Delta | Cumulative |
|---|---:|---:|---:|
| 0. Pretty JSON (raw, incl. `plainText`) | `5,369` | baseline | baseline |
| 1. Compact JSON (`JSON.stringify`) | `3,509` | `-35%` | `-35%` |
| 2. + Drop duplicate `plainText` | `3,417` | `-3%` | `-36%` |
| 3. + Normalize WB to flat columns (Compact JSON) | `1,541` | `-55%` | `-71%` |
| 4. + **TOON** on normalized payload (default `read_note`) | **`1,077`** | **`-30%`** | **`-80%`** |
| 5. + Scoped read (`sections: ["notes"]`, TOON) | **`245`** | `-77%` | **`-95%`** |

### Where TOON Wins vs. Loses
- `list_notes` (4 uniform rows): Pretty `392` -> Compact `260` -> TOON **`199`** (`-23%` vs Compact)
- Raw heterogeneous whiteboard elements (nested `points[]`, `waypoints[]`, `startBinding{}`): Compact `3,050` -> TOON **`3,838`** (**`+26%` worse in TOON**, which is why `raw: true` uses Compact JSON)
- `tools/list` (19 tools): `2,828` `cl100k_base` (`2,939` `o200k_base`) tokens
- `render_whiteboard` PNG: HighRes `1400x512` (`716,800 px`, `~956` Anthropic / `595` OpenAI high) -> Default `960x351` (`336,960 px`, `~450` Anthropic / `425` OpenAI high, `-53%` pixels)

---

## 10 Scripted End-to-End MCP Scenarios (`npm run eval:scenarios`)

Executed over real `stdio` JSON-RPC 2.0 against a live ephemeral `server.js` + `mcp-server.js` (`scripts/eval-scenarios.js`). Note: tool sequences are scripted deterministic workflows (no live LLM API key is required in CI).

| ID | Scenario | Status | Calls | `cl100k_base` + Vision Tokens | Time |
|---|---|---|---:|---:|---:|
| `T01` | Draw TCP 3-way handshake (stepped + animated) | PASS | `2` | `494` | `57ms` |
| `T02` | Build 2-container RAG diagram + highlighted note | PASS | `2` | `625` | `27ms` |
| `T03` | Detect overlap, inspect PNG via `render_whiteboard`, repair via `update_element` | PASS | `4` | `483` | `191ms` |
| `T04` | Import PDF slides and summarize extracted text into note + diagram | PASS | `4` | `1,294` | `382ms` |
| `T05` | Add LaTeX equation (`mathjax-full`) + damped oscillation plot | PASS | `3` | `283` | `28ms` |
| `T06` | Convert Mermaid flowchart (subgraph/diamond/cylinder) to native elements | PASS | `2` | `382` | `14ms` |
| `T07` | Generate 32-bit IPv4 packet header layout | PASS | `2` | `945` | `13ms` |
| `T08` | Generate MLP template + PyTorch code card | PASS | `3` | `928` | `22ms` |
| `T09` | Download image URL, keep `sourceUrl`, insert in note & board | PASS | `3` | `439` | `32ms` |
| `T10` | Generate study quiz and record mastery review | PASS | `4` | `384` | `15ms` |
| **Total** | **10 / 10** | **`100%`** | **Avg `2.9`** | **Avg `626`** | **`781ms`** |

---

## 19 MCP Tools

| Domain | Tools |
|---|---|
| **Notes & Highlights** | `list_notes`, `read_note`, `create_note`, `update_note` |
| **Diagrams & Inspection** | `draw_diagram`, `draw_whiteboard_elements`, `render_whiteboard`, `update_element`, `delete_element`, `validate_whiteboard`, `clear_whiteboard` |
| **Rich Content & Templates** | `add_latex`, `add_code_block`, `add_chart`, `add_template`, `import_mermaid`, `add_image` |
| **Coursework Study** | `import_pdf_slides`, `manage_quiz` |
