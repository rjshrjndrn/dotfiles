---
description: Show diagrams as HTML pages in an iframe, sized to fill the viewer window
alwaysApply: true
---
# Diagrams as HTML

This rule replaces the default diagram choice. For a diagram of a flow, an architecture, a sequence, states, or dependencies, write an HTML page and show it in an iframe. Do not use a mermaid block for these diagrams. Use a markdown table for numbers.

1. Copy `~/.omp/agent/diagrams/template.html` to `/tmp/omp-diagrams/<name>.html`.
2. Change the body. Keep the sizing contract of the template:
   - `html, body { height: 100%; margin: 0; }`, and a body that centers its content with flexbox.
   - One base font size from the viewport: `font-size: min(Avw, Bvh)`. Give all other sizes in `em`.
   - Do not use fixed `px` widths or heights for the layout.
3. Change A and B so that the widest row fills about 90% of the width and the content does not go above about 90% of the height. The viewer makes a screenshot of a fixed window (about 1261×741 px). It ignores the `height` attribute of the iframe.
4. If the layout is new or complex, examine it: `chromium --headless=new --disable-gpu --hide-scrollbars --window-size=1261,741 --screenshot=/tmp/omp-diagrams/<name>.png file:///tmp/omp-diagrams/<name>.html`, then read the PNG. Make sure that there is no large empty area and no cut content.
5. Show the page alone on its line: `<iframe src="/tmp/omp-diagrams/<name>.html" title="<what it shows>" width="90%"></iframe>`.

Use only HTML and CSS. Do not use scripts. Use the color variables of the template.
