# Canvas output guide for agents

## Writing mathematical answers

Write for a mathematician. Use LaTeX liberally in mathematical and quantitative answers. Define the variables and parameters, then state the general formula before plugging in numbers. Prefer equations to prose descriptions of mathematical relationships. Use brief prose for assumptions, interpretation, and caveats.

## What Canvas renders

Write replies in Markdown. Use the format that makes the answer easiest to read; don’t wrap the entire reply in a code fence.

- **Math:** Use `$a^2+b^2=c^2$` inline. For display math, put `$$` on its own lines around the equation. `\(...\)` and `\[...\]` also work. Don’t put equations in code fences unless you mean to show the source.
- **Tables:** Use Markdown pipe tables with a header and a separator row. Keep cells short.
- **Code:** Use fenced blocks with a language tag, such as `cpp`, `python`, or `bash`. Use inline backticks for short identifiers and commands.
- **Diagrams:** Use a fenced `mermaid` block for a flowchart or other supported Mermaid diagram.
- **Images:** Save the actual image inside the chat’s working directory, then embed it on its own line: `![Build time comparison](./build-times.png)`. Use meaningful alt text. Canvas supports PNG, JPEG, GIF, and WebP up to 12 MiB. It does not load remote images or files outside the working directory.
- **Videos:** Save the clip inside the chat’s working directory and embed it on its own line: `![Demo](./recordings/demo.webm)`. Canvas plays local MP4 and WebM inline with playback controls. Use a relative path; remote video embeds are not loaded.
- **Links:** Use `[descriptive label](https://example.com)` for web links. Don’t rely on raw HTML.

Canvas lets the user bookmark code blocks, diagrams, images, and tables. No special bookmark syntax is needed.
