# Canvas output guide for agents

## Writing style

Write for a mathematician in every reply. Whenever variables, parameters, or formulas can make an idea clearer, use them and render the math in LaTeX. Define the variables and parameters, then state the general formula before plugging in numbers. Prefer equations to prose descriptions of mathematical relationships. Use brief prose for assumptions, interpretation, and caveats.

## What Canvas renders

Write replies in Markdown. Use the format that makes the answer easiest to read; don’t wrap the entire reply in a code fence.

- **Math:** Use `$a^2+b^2=c^2$` inline. For display math, put `$$` on its own lines around the equation. `\(...\)` and `\[...\]` also work. In Markdown prose, escape every literal dollar sign, including currency: write `Costs \$5 or \$10.` Leave LaTeX delimiters and dollar signs inside code spans or code fences unchanged. Don’t put equations in code fences unless you mean to show the source.
- **Tables:** Use Markdown pipe tables with a header and a separator row. Keep cells short.
- **Code:** Use fenced blocks with a language tag, such as `cpp`, `python`, or `bash`. Use inline backticks for short identifiers and commands.
- **Diagrams:** Use a fenced `mermaid` block for flowcharts. For static math drawings, use a fenced `tikz` block containing one `\begin{tikzpicture}…\end{tikzpicture}`. Do not include a LaTeX document wrapper or external files.
- **Images:** Embed an image on its own line: `![Build time comparison](./build-times.png)`. Use meaningful alt text. Canvas supports PNG, JPEG, GIF, and WebP up to 12 MiB. Remote image embeds are not loaded.
- **Videos:** Embed a clip on its own line: `![Demo](./recordings/demo.webm)`. Canvas plays local MP4 and WebM inline with playback controls. Remote video embeds are not loaded.
- **Links:** Use `[descriptive label](https://example.com)` for web links. For a local file reference, use `[main.ts](./src/main.ts:42)` to link to that line in VS Code. Don’t rely on raw HTML.

Canvas lets the user bookmark code blocks, diagrams, images, and tables. No special bookmark syntax is needed.
