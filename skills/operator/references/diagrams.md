# Diagrams in the terminal

A diagram goes in a reply or in a Markdown file as a fenced block. With shark-overdrive, Claude Code draws these
fences as pictures, in replies and in the document reader (`show_document`). Without it, the fence shows as source
text, so write a source that a person can also read as text. A fence that the drawer cannot read keeps its source,
so a reply never shows a wrong picture.

## What draws

| Fence | Use it for | Syntax that is read |
| --- | --- | --- |
| ` ```mermaid ` `flowchart TD` | Layers, data flow, who calls whom | Nodes `A`, `A[text]`, `A(text)`, `A((text))`, `A{text}`, `A>text]`. Edges `-->`, `---`, `-.->`, `==>`, with `-->|label|` or `-- label -->`. Chains `A --> B --> C`. Fan-in `A & B --> C`. |
| ` ```mermaid ` `gantt` | Timelines, races, the order of steps | `section <name>`; tasks `name : [crit\|done\|active,] [id,] start\|after id, end\|duration`. Use `dateFormat X` (a number axis) for milliseconds or steps. Calendar dates are not read. |
| ` ```shark-zones ` | Property × axis status (debugger board) | A Markdown table. The first row names the axes. Cells: `holds`, `broken C1`, `running`, `human` or `?`, `-`. |

Node colours are drawn: `classDef name fill:#…,stroke:#…,color:#…`, `class A,B name`, `style A …` and `A:::name`.
`stroke` colours the border, `fill` the box, `color` the label (with no `color`, the label is black or white, for
contrast). Only hex values (`#rgb`, `#rrggbb`) are read. A node with no style takes the colour of its layer.

These are skipped, not drawn: `subgraph`/`end`, `linkStyle`, `click`, `direction`, and
`%%` comments. Sequence, class, state and ER diagrams are not drawn: use a flowchart or a table.

## How the flowchart is laid out

- **Always top-down, in layers.** Each node goes one layer below its deepest parent. `LR` is read but drawn as
  `TD`.
- **No loops.** A cycle (A → B → A, or a longer one) breaks the layering: nodes land in confusing layers. Point
  every arrow one way, for example from the actor to the thing that it acts on. Say "reads" and "writes" in edge
  labels, not with a second, opposite arrow.
- **Layer width:** at most 3 to 4 nodes in one layer. The label width is the screen width (40 to 110 columns) divided
  by the nodes in the widest layer, minus 6. Longer labels are cut at the end.
- **Short labels:** the name first, then a few details after a colon: `K[Kit scripts: health, grade]`. Put the
  explanation in the text below the diagram, not in the box.
- **Edges that skip a layer** or go upward show as a list under the picture. Keep them few.

## Check before you show it

The node and layer order is decided by `layersOf()` in `mods/shark-overdrive/src/model/diagrams/flow.ts`, which ships
with the kit. To check a diagram without looking at the screen (Node 22.6 or later):

```bash
KIT="${CLAUDE_PLUGIN_ROOT:-<directory of this skill>/../..}"
FLOW="$KIT/mods/shark-overdrive/src/model/diagrams/flow.ts" node --experimental-strip-types --input-type=module -e '
const { parseFlow, layersOf } = await import(process.env.FLOW);
import { readFileSync } from "node:fs";
const src = /```mermaid\n([\s\S]*?)```/.exec(readFileSync(process.argv[1], "utf8"))?.[1] ?? "";
const f = parseFlow(src);
console.log(f && layersOf(f).map((l) => l.map((n) => n.id)));
' <file.md>
```

`null` means the drawer cannot read it. Otherwise, check that the layers are in the order that the story needs.
For example, `[["P","S","H"],["U"],["M"],["K"],["R"]]` reads from the actors at the top down to the stored state.

## Example

```mermaid
flowchart TD
  P[shark-overdrive: side pane, reader] -->|fills a prompt line| U[Person]
  P -->|runs, reads the JSON| K[Kit scripts: health, grade, decisions]
  U -->|asks, answers| M[Model in any agent]
  M -->|runs| K
  K -->|the only writer| R[Repository state: AGENTS.md, .shark/]
```

Seen 2026-11-29: the first version of this diagram had arrows both ways (K → R and R → K, K → P and P → U → M → K).
The layout put the pane in the second layer and the kit last, and the owner could not read it.
