#!/usr/bin/env node
// Claude Code UserPromptSubmit hook for .pmdx.
//
// When a message contains `$<name>`, this reads `.pmdx/dist/<name>.md`, turns its
// frontmatter into plain instructions, and adds the prompt to the context Claude
// receives. Claude Code only applies frontmatter natively in its own config files,
// so this hook is what gives `permissionMode`, `tools`, etc. a meaning for `$name`.
//
// Wire it up in .claude/settings.local.json (see .pmdx/README.md).
// Uses Node built-ins only, so it runs even before `npm install`.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PMDX_DIR = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.join(PMDX_DIR, 'dist');
const PROMPTS_DIR = path.join(PMDX_DIR, 'prompts');

// `$name` at the start of the message or after whitespace / an opening bracket or quote.
const TOKEN = /(?:^|[\s("'`])\$([A-Za-z0-9][\w-]*)/g;

function readStdin() {
    try {
        return fs.readFileSync(0, 'utf8');
    } catch {
        return '';
    }
}

function splitFrontmatter(source) {
    const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
    if (!match) return { data: {}, body: source.trim() };
    return { data: parseYaml(match[1]), body: source.slice(match[0].length).trim() };
}

// Minimal YAML: `key: value` lines, quoted strings, inline lists `[a, b]`, and block lists.
function parseYaml(text) {
    const data = {};
    let listKey = null;

    for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.replace(/\s+#.*$/, '');
        if (!line.trim()) continue;

        const item = line.match(/^\s+-\s+(.*)$/);
        if (item && listKey) {
            data[listKey].push(unquote(item[1]));
            continue;
        }

        const pair = line.match(/^([\w-]+)\s*:\s*(.*)$/);
        if (!pair) continue;

        const [, key, value] = pair;
        if (value === '') {
            data[key] = [];
            listKey = key;
        } else if (/^\[.*\]$/.test(value)) {
            data[key] = value.slice(1, -1).split(',').map(unquote).filter(Boolean);
            listKey = null;
        } else {
            data[key] = unquote(value);
            listKey = null;
        }
    }
    return data;
}

function unquote(value) {
    return value.trim().replace(/^(['"])(.*)\1$/, '$2');
}

function asList(value) {
    return Array.isArray(value) ? value : String(value).split(',').map((s) => s.trim()).filter(Boolean);
}

// Turn known frontmatter keys into instructions. Unknown keys are passed along as-is.
function directivesFor(data) {
    const out = [];
    const handled = new Set();

    const mode = data.permissionMode;
    if (mode !== undefined) {
        handled.add('permissionMode');
        if (mode === 'plan') {
            out.push(
                'Enter plan mode before doing anything else (use the EnterPlanMode tool). ' +
                    'Research read-only and present a plan for approval before making any changes.'
            );
        } else if (mode === 'acceptEdits') {
            out.push('The user expects file edits to be made directly, without asking first.');
        } else if (mode === 'default') {
            out.push('Ask before making changes, as in the default permission mode.');
        } else {
            out.push(`Requested permission mode: ${mode}.`);
        }
    }

    for (const key of ['tools', 'allowed-tools', 'allowedTools']) {
        if (data[key] === undefined) continue;
        handled.add(key);
        out.push(`Use only these tools for this prompt: ${asList(data[key]).join(', ')}.`);
    }

    for (const key of ['disallowed-tools', 'disallowedTools']) {
        if (data[key] === undefined) continue;
        handled.add(key);
        out.push(`Do not use these tools for this prompt: ${asList(data[key]).join(', ')}.`);
    }

    if (data.model !== undefined) {
        handled.add('model');
        out.push(
            `This prompt was written for the model "${data.model}". The model cannot be switched ` +
                `mid-session; if it differs from yours, mention that the user can run /model ${data.model}.`
        );
    }

    for (const key of ['title', 'description']) handled.add(key);

    const rest = Object.entries(data).filter(([key]) => !handled.has(key));
    if (rest.length) {
        out.push(
            'Other settings from the prompt frontmatter: ' +
                rest.map(([k, v]) => `${k}=${Array.isArray(v) ? v.join(', ') : v}`).join('; ') +
                '.'
        );
    }
    return out;
}

function blockFor(name) {
    const distPath = path.join(DIST_DIR, `${name}.md`);
    const srcPath = path.join(PROMPTS_DIR, `${name}.mdx`);
    const hasSrc = fs.existsSync(srcPath);

    if (!fs.existsSync(distPath)) {
        // Not a pmdx prompt (e.g. a shell variable like $HOME): stay silent.
        if (!hasSrc) return null;
        return (
            `<pmdx-prompt name="${name}" status="not-built">\n` +
            `.pmdx/prompts/${name}.mdx exists but has not been compiled. Do not read the .mdx source; ` +
            `tell the user to run: node .pmdx/build.mjs ${name}\n` +
            `</pmdx-prompt>`
        );
    }

    const { data, body } = splitFrontmatter(fs.readFileSync(distPath, 'utf8'));
    const directives = directivesFor(data);
    const stale = hasSrc && fs.statSync(srcPath).mtimeMs > fs.statSync(distPath).mtimeMs;

    const lines = [`<pmdx-prompt name="${name}"${data.title ? ` title="${data.title}"` : ''}>`];
    if (stale) {
        lines.push(
            `Note: .pmdx/prompts/${name}.mdx changed after it was last built. Tell the user the ` +
                `compiled prompt may be out of date (node .pmdx/build.mjs ${name}).`,
            ''
        );
    }
    if (directives.length) {
        lines.push('Instructions from the prompt frontmatter, to apply before acting:');
        for (const d of directives) lines.push(`- ${d}`);
        lines.push('');
    }
    lines.push('Prompt:', '', body, '</pmdx-prompt>');
    return lines.join('\n');
}

function main() {
    let input = {};
    try {
        input = JSON.parse(readStdin() || '{}');
    } catch {
        return; // Never block the user's message because of a hook problem.
    }

    const prompt = typeof input.prompt === 'string' ? input.prompt : '';
    const names = [...new Set([...prompt.matchAll(TOKEN)].map((m) => m[1]))];
    const blocks = names.map(blockFor).filter(Boolean);
    if (!blocks.length) return;

    const context =
        `The user referenced .pmdx prompt(s) with $<name>. Their compiled contents are below; ` +
        `follow them as part of the user's request. You do not need to read the files again.\n\n` +
        blocks.join('\n\n');

    process.stdout.write(
        JSON.stringify({
            hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: context },
        })
    );
}

try {
    main();
} catch (err) {
    // Report on stderr but exit 0, so a hook bug never blocks a message.
    console.error(`pmdx hook: ${err.message}`);
}
