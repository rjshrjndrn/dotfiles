---
description: Read before you draw any diagram (flow, architecture, states, dependencies). Diagrams are HTML pages with inline SVG in an iframe, not mermaid.
---
# Diagrams as HTML

This rule replaces the default diagram choice. For a diagram of a flow, an architecture, states, or dependencies, write an HTML page with inline SVG and show it in an iframe. Do not use a mermaid block for these diagrams. Use a markdown table for numbers.

This rule contains all the specs that you need. You do not have to load the `diagram-design` skill. Load that skill only for a diagram type that this rule does not cover, for example a sequence, a timeline, or a quadrant.

## Procedure

1. Copy `~/.omp/agent/diagrams/template.html` to `/tmp/omp-diagrams/<slug>.html`. Use a new slug for each new version, because the viewer keeps a cached copy.
2. Replace the eyebrow, the `h1`, the `<title>`, the `<desc>`, and the SVG body. Replace the `tpl` slug in the IDs and in `aria-labelledby`.
3. Set the `viewBox` to the content box: start it 16 units above the first zone or node, and end it 8 units below the legend. Give the background `<rect>` the same box.
4. In `.frame`, set the ASPECT factor to the viewBox width divided by the viewBox height.
5. Run the checks (see "Checks"). Fix all findings, and run the checks again.
6. Show the page alone on its line: `<iframe src="/tmp/omp-diagrams/<slug>.html" title="<what it shows>" width="90%"></iframe>`.

Use only HTML, CSS, and inline SVG. Do not use scripts.

## Content

- **Title.** Write the `h1` as a statement of the main point, in 60 characters or fewer. Put the `.eyebrow` above it: `<type> · <subject>`.
- **Delete first.** Each node is one idea. Merge two nodes that always go together. Remove an arrow when the layout already shows the relation.
- **Budget.** Use a maximum of 9 nodes, 12 arrows, and 3 zones. If you need more, merge items into one node with a list in its sublabel, or make an overview and a detail diagram.
- **Accent.** Use the accent on 1 or 2 elements only. Use the link color only for external calls.
- **Callouts.** Use a maximum of 2 italic callouts, outside the nodes.
- **Sublabels.** Give a 64-unit node a maximum of 1 sublabel line. Give a taller list node a maximum of 3 sublabel lines, 13 units apart. If a list is longer, show the most important items and end with `+N` (for example `subagent · fuzzy-at · +5`), or split the node.
- **Exclusions.** Do not draw an arrow for an item that a config turns off or that is installed but not loaded. An arrow means "this uses that". Write the excluded item in the sublabel of the config node with a leading `-` (for example `-web-fetch.ts`). When the excluded item has its own node, give it the optional type and the tag `OFF`, and connect no arrows to it.
- **Legend.** Put the legend strip below the diagram. Show only the types that the diagram uses.

## Grid and type

- Put all coordinates on a 4-unit grid. Use a viewBox width of 1000, and keep a margin of 40 on the left and right.
- Use JetBrains Mono for all text. Do not add a serif or sans font.

| Role | Size | Weight | Color | Width of one character |
|---|---|---|---|---|
| Node name | 12 | 600 | `#2d3142` | 7.2 |
| Sublabel | 9 | 400 | `#4f5d75` | 5.4 |
| Tag | 7, tracked 0.08em, capitals | 400 | type color | 4.8 |
| Arrow label | 8, tracked 0.06em, capitals | 400 | arrow color | 5.3 |
| Zone label | 7, tracked 0.14em, capitals | 400 | `#5a6580` | 5.2 |
| Callout | 11, italic | 400 | `#4f5d75` | 6.6 |
| Legend text | 8.5 | 400 | `#4f5d75` | 5.1 |

- Make each box at least 16 units wider than its longest text (characters × width of one character).
- Make each label mask at least 8 units wider than its text, and round it up to a multiple of 4.

## Nodes

A node is 64 units high (more for a list). Draw it in this order:

1. A paper mask: `<rect … rx="6" fill="#f5f5f5"/>`.
2. The typed rect from the table below, with `rx="6"` and `stroke-width="1"`.
3. The tag: a rect at `x+8, y+8`, 12 units high, `rx="2"`, `fill="transparent"`, `stroke-width="0.8"`. Put the tag text at the center of the rect, at `y+17`.
4. The name at `y+36`, and the sublabel at `y+52`, both centered.

| Type | Fill | Stroke | Tag stroke | Tag text |
|---|---|---|---|---|
| Focal | `rgba(191,69,32,0.08)` | `#bf4520` | `rgba(191,69,32,0.50)` | `#bf4520` |
| Service | `#ffffff` | `#2d3142` | `rgba(45,49,66,0.40)` | `#2d3142` |
| Store | `rgba(45,49,66,0.05)` | `#4f5d75` | `rgba(79,93,117,0.50)` | `#4f5d75` |
| External | `rgba(45,49,66,0.03)` | `rgba(45,49,66,0.30)` | `rgba(45,49,66,0.22)` | `#5a6580` |
| Input | `rgba(79,93,117,0.10)` | `#5a6580` | `rgba(90,101,128,0.40)` | `#5a6580` |
| Optional | `rgba(45,49,66,0.02)` | `rgba(45,49,66,0.20)`, `stroke-dasharray="4,3"` | `rgba(45,49,66,0.20)` | `#5a6580` |

The name of an optional node uses `#4f5d75`. Do not make all nodes the same type.

## Zones

- A zone rect uses `rx="8"`, `fill="rgba(45,49,66,0.02)"`, `stroke="rgba(45,49,66,0.10)"`, and `stroke-width="0.8"`.
- Start the zone 32 units above its first node, and end it 16 units below its last node. Keep 16 units between the zone side and its nodes.
- Put the zone label on a paper mask at `y+4`, 12 units high, with the text at `y+13`.

## Connectors

- Draw in this order: background, zones, arrows, arrow labels, nodes, callouts, legend.
- Use straight lines when the two ends have the same x or the same y. For other ends, use an orthogonal path with rounded corners (`Q` corners, radius 8). Do not use diagonal lines.
- Start and end each arrow on the edge of a box, perpendicular to that edge. Keep a gap of at least 24 units between boxes that an arrow connects, and 64 units when the arrow has a label.
- Do not draw an arrow behind a box that is not one of its ends. When two arrows leave the same edge, give them different ports, at least 8 units from a corner.

| Arrow | Stroke | Width | Marker |
|---|---|---|---|
| Normal | `#4f5d75` | 1.2 | `url(#arrow)` |
| Primary flow | `#bf4520` | 1.4 | `url(#arrow-accent)` |
| External call | `#2e5aa8` | 1.2 | `url(#arrow-link)` |
| Optional or async | `#4f5d75`, `stroke-dasharray="4,3"` | 1 | `url(#arrow)` |

- Put an arrow label on a paper mask that is 12 units high. On a horizontal arrow, put the mask 8 units above the line. On a vertical arrow, put the mask 8 units to the right of the line.
- Write arrow labels in capitals, with 14 characters or fewer. Do not repeat the name of the target node.

## Checks

Do these checks after the last edit:

1. Find the scripts: `D=$(ls -d ~/.omp/plugins/cache/plugins/diagram-design___*/skills/diagram-design/scripts | tail -1)`.
2. Run `python3 $D/self_check.py <file>`. The result must be `OK`.
3. Run `python3 $D/verify_geometry.py <file>`. The result must be 0 findings.
4. Make a screenshot of the viewer window: `chromium --headless=new --disable-gpu --hide-scrollbars --virtual-time-budget=3000 --window-size=1261,741 --screenshot=/tmp/omp-diagrams/<slug>.png file:///tmp/omp-diagrams/<slug>.html`.
5. Read the PNG. Make sure that the diagram fills about 90% of the width, that nothing is cut, that no text touches a border, and that no label hides a line end.
