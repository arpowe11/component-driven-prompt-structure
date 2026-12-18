# .pmdx

Write Claude Code prompts in **MDX** (Markdown + JSX) and compile them to plain Markdown that Claude Code can read.

Claude Code reads `.md` files, not JSX. With `.pmdx` you can use `export const` variables, `{ ... }` expressions, and reusable components in your prompts. The build step turns them into flat `.md` files in `.pmdx/dist/`.

> **Just for fun:** `.pmdx` isn't meant to be a serious tool. It gives developers a way to feel like they're still coding while working with Claude: variables, expressions, components, and a build step, all for writing prompts.

The compiler and its `node_modules/` stay inside `.pmdx/`, so it works in any repository (Python, Go, C#, Java, JS, …) without touching the project's own toolchain. This file is to be `.gitignored` (see below step).

---

## Requirements

- **Node.js 18 or newer** (uses ES modules and top-level `await`)
- **npm** (comes with Node)
- **Claude Code CLI** (`claude` on your `PATH`), only needed for the `--run` option

Check your versions:

```bash
node -v
npm -v
claude --version
```

---

## Install

1. Copy the `.pmdx/` folder into the root of your repository.
2. Install its dependencies (`@mdx-js/mdx`, `react`, `react-dom`):

   ```bash
   cd .pmdx
   npm install
   ```

3. Keep it out of version control by adding this line to your repo's `.gitignore`:

   ```gitignore
   .pmdx/
   ```

   (In this repo it is committed on purpose, as a template to copy.)

4. Add the `$name` rules to `CLAUDE.local.md` at the repo root (create the file if it doesn't exist):

   ```markdown
   ## Local Prompts (`.pmdx`)

   Compiled prompts are stored in `.pmdx/dist/` and referenced with the `$` prefix
   (e.g. `$test` maps to `.pmdx/dist/test.md`).

   - When I mention `$<name>`, follow `.pmdx/dist/<name>.md`. The `.pmdx/hook.mjs` hook
     usually adds it to my message in a `<pmdx-prompt>` block; if it did, use that and
     don't read the file again. If it didn't, read the file yourself.
   - Apply the prompt's frontmatter before acting:
     - `permissionMode: plan` → enter plan mode first and present a plan before making changes.
     - `tools` / `allowed-tools` → use only those tools; `disallowed-tools` → don't use those.
     - `model` → if it differs from the current model, tell me to run `/model <name>`.
   - Do not read raw sources in `.pmdx/prompts/` unless I ask you to edit or inspect them.
   - If `.pmdx/dist/<name>.md` doesn't exist, tell me to run `node .pmdx/build.mjs <name>`.
   ```

5. Turn on the hook in `.claude/settings.local.json` (create the file if it doesn't exist; if it already has settings, merge the `hooks` key into them):

   ```json
   {
     "hooks": {
       "UserPromptSubmit": [
         {
           "hooks": [
             {
               "type": "command",
               "command": "node \"$CLAUDE_PROJECT_DIR/.pmdx/hook.mjs\""
             }
           ]
         }
       ]
     }
   }
   ```

   Restart Claude Code (or open `/hooks` to check it's listed) so the hook is picked up.

6. Optional: to keep all of this out of git without editing the shared `.gitignore`, add these lines to `.git/info/exclude` (it works like `.gitignore` but is never committed):

   ```text
   .pmdx/
   CLAUDE.local.md
   .claude/settings.local.json
   ```

Everything then lives in `.pmdx/` and the two `.local` files, so nothing your teammates see changes.

---

## Usage

### 1. Write a prompt

Create `.pmdx/prompts/<name>.mdx`. Frontmatter is optional. It is copied unchanged to the output, and the hook turns supported keys into instructions (see [How the hook works](#how-the-hook-works)).

```mdx
---
title: Bug Fix
permissionMode: plan
tools: [Read, Grep, Edit, Bash]
---

export const meta = { lang: "TypeScript", area: "auth" }

# Fix a bug in {meta.area}

Find the failing {meta.lang} tests in the {meta.area} module and fix the cause.
```

### 2. Build it

From the repo root:

```bash
node .pmdx/build.mjs <name>          # e.g. node .pmdx/build.mjs bugfix
```

This writes `.pmdx/dist/<name>.md`. Builds compile one prompt at a time; with no name given it builds `test`.

### 3. Use it

- In a Claude Code session, type `$<name>` anywhere in your message (e.g. `$bugfix the login test`). The hook adds the compiled prompt and its frontmatter instructions to your message.
- Or build and launch Claude Code with the prompt in one step:

  ```bash
  node .pmdx/build.mjs <name> --run
  ```

From inside `.pmdx/` you can also use the npm scripts: `npm run build -- <name>` and `npm run run -- <name>`.

---

## How the hook works

Claude Code only applies frontmatter as settings in its own config files (`.claude/agents/`, `.claude/commands/`, skills). For a file in `.pmdx/dist/`, the YAML at the top is just text. `.pmdx/hook.mjs` gives it a meaning:

1. On every message you send, Claude Code runs the hook (a `UserPromptSubmit` hook).
2. The hook looks for `$<name>` tokens. A token with no matching prompt (like `$HOME`) is ignored.
3. For each match it reads `.pmdx/dist/<name>.md`, turns the frontmatter into plain instructions, and adds them with the prompt to what Claude receives.
4. If `prompts/<name>.mdx` is newer than the compiled file, or was never built, Claude is told to remind you to run the build.

Supported frontmatter keys:

| Key | What Claude is told |
| --- | --- |
| `permissionMode: plan` | Enter plan mode first and present a plan before making changes |
| `permissionMode: acceptEdits` / `default` | Make edits directly / ask before making changes |
| `tools` or `allowed-tools` | Use only the listed tools |
| `disallowed-tools` | Don't use the listed tools |
| `model` | If it's a different model, tell you to run `/model <name>` |
| `title`, `description` | Shown as labels only |
| anything else | Passed along as-is, for Claude to interpret |

Lists can be written inline (`tools: [Read, Grep]`) or as a YAML list.

**Limits:** these are instructions to Claude, not enforced settings. A hook can add text to your message but can't switch the permission mode or model itself. To force plan mode for every session, set `"permissions": { "defaultMode": "plan" }` in `.claude/settings.local.json`, which applies to the whole project rather than one prompt.

Test the hook without Claude Code:

```bash
echo '{"prompt":"$hello_world"}' | node .pmdx/hook.mjs
```

The hook uses only Node built-ins, so it runs even before `npm install`. If anything goes wrong it prints to stderr and exits cleanly, so it never blocks a message.

---

## Folder structure

```text
.pmdx/
├── package.json       # Private local package with the MDX dependencies
├── build.mjs          # Compiler, plus the optional Claude launcher (--run)
├── hook.mjs           # UserPromptSubmit hook that expands $name and its frontmatter
├── components/        # Reusable prompt components / helpers
├── prompts/           # Your .mdx prompt sources
└── dist/              # Compiled .md output that Claude Code reads
```

---

## What gets converted

The compiler renders the MDX to HTML and then back to Markdown. It keeps headings (`#`–`###`), paragraphs, lists, **bold**, *italic*, inline code, and code blocks. Other HTML tags are stripped, so keep prompts to those elements.
