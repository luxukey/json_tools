<p align="center">
<img src="./src/app/icon.svg" height="150">
</p>

<h1 align="center">
JSON For You
</h1>
<p align="center">
The best JSON visualization and processing tool.
<br />

<p align="center">
<a href="https://json4u.com/editor"><b>Try it now</b></a> · <a href="https://json4u.cn">中文网址</a>
</p>

## Features

- Graph and Table view modes.
- Structured and text comparisons.
- Validate with error context.
- Nested parsing.
- Supporting [jq](https://jqlang.github.io/jq).
- Import and export CSV file.
- Well-designed and easy-to-use UI.

<table>
<tr>
<td><img src="./public/example/jq.gif"></td>
<td><img src="./public/example/nest-parse.webp"></td>
</tr>
<tr>
<td><img src="./public/example/graph.webp"></td>
<td><img src="./public/example/table.webp"></td>
</tr>
</table>

## Roadmap

- [x] Improve performance to support large files (>= 1mb).
  - [x] Only render visible nodes in graph mode.
  - [x] Optimize performance of table mode (see [discussion](https://github.com/loggerhead/json4u/discussions/55)).
  - [ ] ~~Use wasm in web worker for parsing (use rust)~~.
  - [ ] ~~Consider [changing the editor to Ace](https://medium.com/miro-engineering/how-we-integrated-a-code-editor-on-the-miro-canvas-a41e0eff7f21).~~
- [x] Improve interoperability between left and right panels.
  - [x] Support search in graph mode (synchronize reveal between left and right panels).
  - [ ] ~~Support search via JSON path (synchronize reveal)~~.
  - [x] Support modifications in view mode.
  - [ ] ~~Support synchronize fold and unfold between left and right panels~~.
  - [x] Support displaying the key count of an object/array node after folding.
- [ ] Add a group API to support file upload and retrieval.
  - [ ] Support share with an expiration date.
  - [ ] Support auto upload local files to server.
  - [ ] Provide a command line tool ([#24](https://github.com/loggerhead/json4u/issues/24)).
  - [ ] Provide vscode plugin.
  - [ ] Support preprocessing via jq before fetch.
- [ ] Integrating AI to provide certain functions (under research).
  - [ ] Integrating basic AI capabilities in server side.
- [ ] Experience enhancement
  - [x] Support [JSON HERO](https://jsonhero.io/) like value preview
    - [x] Support for timestamp and date strings.
    - [x] Support URL parsing.
    - [x] Support image preview.
    - [ ] ~~Support for previewing leaf nodes at the same level.~~
  - [ ] Support jsonc and jsonl.
    - [ ] Design the UI for jsonl.
  - [ ] Support collapsing blocks with no differences in comparison results.
  - [ ] Change the switch to dropdown menu in comparison button.
    - [ ] Support key comparison for object nodes.
  - [ ] Support operations at the node dimension.
    - [ ] Support copy a node.
    - [ ] Support delete a node.
    - [ ] Consider supporting the ability to move a node.
    - [ ] Consider supporting the elevation of node levels.

## Setup

1. `git clone --depth 100 https://github.com/loggerhead/json4u`
2. Run `pnpm install` in repo's root folder.
3. Run `pnpm dev` to run the development server.
4. Open [http://localhost.json4u.com:3000](http://localhost.json4u.com:3000) with your browser to see the result.
5. Make changes to the code and see the result in the browser.

If you want to test webhook:

1. Install whcli: `npm install -g @webhooksite/cli`.
2. Get token from [webhook.site](https://webhook.site/).
3. Run `whcli forward --target=http://localhost.json4u.com:3000 --token=TOKEN_YOU_GET`

## Contribution Guide

I'm really excited that you are interested in contributing to JSON For You. Before submitting your contribution, please make sure to take a moment and read through the following guide:

1. Search for the `TODO` keyword in the code first. If it's found, then you can work base on it directly.
2. Otherwise:

   - If you want to add a new feature, provide a convincing reason to add this feature. Ideally, you should open a suggestion issue first and have it approved before working on it.
   - If fixing bug, provide a description of the bug in the PR.
   - Other minor changes that don't affect the logic of the code, such as fixing typos, translating comments into English, and adding comments, are all welcome. Just submit a PR.

3. I wish to keep JSON For You lightweight and fast. Please being aware of the number of npm dependencies and their size and don't add **unnecessary** dependencies.
4. Run `pnpm test` to make sure your code pass the core tests.

## Acknowledgment

- Famous library that most people know: [React](https://react.dev/), [Tailwind CSS](https://tailwindcss.com/), [Next.js](https://nextjs.org/), [Zustand](https://zustand-demo.pmnd.rs/) and [Zod](https://zod.dev/).
- [React Flow](https://github.com/xyflow/xyflow): Extensible and customizable library for building interactive graphs.
- [next-intl](https://github.com/amannn/next-intl): An out-of-the-box i18n library for Next.js that considers almost all of your usage scenarios.
- [Vitest](https://vitest.dev/): A blazing fast unit testing framework for JavaScript.
- And all the developers who contributed to open source!

## License

[Apache](./LICENSE) License © 2022-Present [loggerhead](https://github.com/loggerhead)

## macOS desktop app

JSON4U 3.7.10 targets Apple Silicon Macs running macOS 13 or later. Mount the
DMG and drag **JSON4U.app** to **Applications**. The release build is placed under
`dist/installers/JSON4U_3.7.10_aarch64.dmg` together with `SHA256SUMS`. This
build uses an ad-hoc signature and is intended for local distribution.

The toolbar's leftmost button opens the **Files and editing** sidebar. The robot
button opens the **AI Assistant** on the right. Drag the vertical dividers to
resize the sidebars and the source/graph split. The outer dividers also respond
to the left and right arrow keys when focused. Closing and reopening a sidebar
restores its preferred width for the current session.

Multi-file editing keeps each tab's text, undo history, and save state separate.
If a file changes on disk, you can keep editing, save a copy, or reload the disk
version after confirming how to handle unsaved edits.

The 3.7.10 desktop workspace also includes:

- **In-app version entry**: open **About JSON4U…** from the Files and editing sidebar, the app menu's **About JSON4U** item, or read the installed version at the bottom of the Settings dialog. The version comes from the bundle metadata at runtime with the build-time package version as a browser fallback.
- **Multi-format native editing**: JSON, JSONL/NDJSON, YAML, TOML, CSV/TSV, Python/JavaScript literals and mixed logs are detected on open, edited in place, diagnostically validated, formatted, minified, sorted, converted and saved back in their native format.
- **Streaming large-file views**: read-only previews add streaming structure diagrams, a searchable flattened structure index and a data-flow view for very large files, with on-load cancellation and memory-pressure fallbacks.
- **AI yq and local recursive extraction**: the AI Assistant can generate yq expressions from the current document with a local preview, copy, apply-to-document and open-in-new-tab actions; nested JSON strings can be recursively compacted and cursor-adjacent JSON extracted with origin provenance.
- **Graph workspace upgrades**: focus-subgraph mode, minimap, in-canvas editing, table nodes and graph-to-table drill-down, plus large-file graph virtualization and layout-fingerprint reuse.
- **Document insights and navigation**: document info panel, example documents, hover previews for values, URL loading, a read-only raw viewer and shareable `https://json4u.com/editor?...` deep-link sessions with startup-argument handling.
- **Column navigation** with history, breadcrumb, keyboard copy, large-collection windows and per-tab/draft persistence.
- **Draft recovery and settings**: recent files, split widths, theme, word wrap, indent and common view; local drafts with conflict prompts, recovery, save-as and discard.
- **Conversion and outputs**: CSV import/export previews, YAML/TOML/CSV/JSON output formats with conversion warnings, nested string extraction, JSONL/NDJSON record parsing, on-demand log JSON extraction, yq, and TypeScript/Go/Rust/Python/Java/Kotlin/C#/Swift/Dart/Ruby/PHP type generation.
- **Local value previews** for colors, dates, URLs, Base64, Unicode, JWT (marked unverified) and safe images, plus PNG export of the graph viewport.
- **Graph layout cache**: virtualized viewport loading plus reusable layout geometry when formatting-only edits keep the layout fingerprint unchanged.

The Tauri desktop app bundles the editor and its workers for offline use. Use
**File → Open** to load a UTF-8 JSON file, **Save** to write it back, or
**Save As** to choose another path. **Repair JSON** previews the proposed
syntax changes. Apply the repair in the editor and save when ready.

Large JSON files open in a separate, read-only preview with 64 KiB pages and byte
offset navigation. Up to eight previews can stay open with independent positions.
Files above 32 MiB and documents with very long lines use this
preview. Files above 10 MiB up to 32 MiB, plus unusually complex smaller
documents, use lightweight text editing when their line lengths allow it. In that
mode, Rust validates JSON at save time. The current editor stays available while
a file is being opened, and the import can be cancelled. When macOS reports
warning-level memory pressure, documents from 1 MiB up to 10 MiB keep normal
structured editing, comparison and diagnostics; only larger or over-budget files
fall back to lightweight or read-only previews.

The desktop **AI Assistant** connects to an OpenAI-compatible Chat Completions
API. Configure the base URL, model ID, and optional API key for the current
session. Click Send or press Enter to submit an instruction. Shift+Enter inserts a line
break. The default context is empty. A valid JSON response can open in a new tab
for review and local saving.

To build on macOS, install the Xcode Command Line Tools, Rust, and the pnpm version
declared in this repo. Run `pnpm install --frozen-lockfile` and then
`pnpm desktop:build`. The app and disk image are emitted under
`src-tauri/target/release/bundle/`. Use `pnpm desktop:dev` for development.

If the installed linker rejects the default SDK, set `SDKROOT` to a compatible
installed SDK before building. For example, use
`SDKROOT="$(xcrun --sdk macosx26.5 --show-sdk-path)" pnpm desktop:build`
on a system with the macOS 26.5 SDK.
