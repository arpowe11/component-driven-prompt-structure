import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { compile } from '@mdx-js/mdx';

const PMDX_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROMPTS_DIR = path.join(PMDX_DIR, 'prompts');
const DIST_DIR = path.join(PMDX_DIR, 'dist');
const TMP_DIR = path.join(PROMPTS_DIR, '.tmp');

function stripFrontmatter(source) {
    return source.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/, '');
}

function decodeEntities(text) {
    return text
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'");
}

function toMarkdown(html) {
    const converted = html
        .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, (_, t) => `# ${t.trim()}\n\n`)
        .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, (_, t) => `## ${t.trim()}\n\n`)
        .replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, (_, t) => `### ${t.trim()}\n\n`)
        .replace(
            /<pre[^>]*><code[^>]*>([\s\S]*?)<\/code><\/pre>/gi,
            (_, c) => `\`\`\`\n${decodeEntities(c).trim()}\n\`\`\`\n\n`
        )
        .replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_, c) => `\`${decodeEntities(c)}\``)
        .replace(/<strong[^>]*>([\s\S]*?)<\/strong>/gi, (_, t) => `**${t.trim()}**`)
        .replace(/<em[^>]*>([\s\S]*?)<\/em>/gi, (_, t) => `*${t.trim()}*`)
        .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, t) => `- ${t.trim()}\n`)
        .replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, (_, t) => `${t.trim()}\n\n`)
        .replace(/<[^>]+>/g, '');

    return decodeEntities(converted).replace(/\n{3,}/g, '\n\n').trim();
}

function splitFrontmatter(source) {
    const match = source.match(/^---\r?\n[\s\S]*?\r?\n---(?=\r?\n|$)/);
    if (!match) {
        return { frontmatter: '', body: source };
    }

    const frontmatter = match[0].replace(/\r\n/g, '\n');
    const body = source.slice(match[0].length).replace(/^\r?\n*/, '');
    return { frontmatter, body };
}

async function loadMdxComponent(promptName, body) {
    const compiled = await compile(body, {
        outputFormat: 'program',
        development: false,
    });

    fs.mkdirSync(TMP_DIR, { recursive: true });
    const tempModule = path.join(
        TMP_DIR,
        `${promptName}-${process.pid}-${Date.now()}.mjs`
    );

    fs.writeFileSync(tempModule, String(compiled), 'utf8');

    try {
        const mod = await import(pathToFileURL(tempModule).href);
        if (typeof mod.default !== 'function') {
            throw new Error(`Compiled MDX for "${promptName}" did not export a component.`);
        }
        return mod.default;
    } finally {
        fs.rmSync(tempModule, { force: true });
        try {
            if (fs.existsSync(TMP_DIR) && fs.readdirSync(TMP_DIR).length === 0) {
                fs.rmdirSync(TMP_DIR);
            }
        } catch {
            // Ignore cleanup races
        }
    }
}


async function buildPrompt(promptName) {
    const srcPath = path.join(PROMPTS_DIR, `${promptName}.mdx`);
    const outPath = path.join(DIST_DIR, `${promptName}.md`);

    const raw = fs.readFileSync(srcPath, 'utf8');
    const { frontmatter, body } = splitFrontmatter(raw);

    const MDXContent = await loadMdxComponent(promptName, body);

    const markup = renderToStaticMarkup(React.createElement(MDXContent));
    const markdown = toMarkdown(markup);

    const output = frontmatter ? `${frontmatter}\n\n${markdown}\n` : `${markdown}\n`;

    fs.mkdirSync(DIST_DIR, { recursive: true });
    fs.writeFileSync(outPath, output, 'utf8');

    console.log(
        `Built ${path.relative(process.cwd(), srcPath)} -> ${path.relative(process.cwd(), outPath)}`
    );

    return outPath;
}


function launchClaude(outPath) {
    const result = spawnSync('claude', [`@${outPath}`], {
        stdio: 'inherit',
        shell: process.platform === 'win32',
    });

    if (result.error) {
        console.error(`Failed to launch claude: ${result.error.message}`);
        process.exit(1);
    }

    process.exit(result.status ?? 0);
}

const args = process.argv.slice(2);
const shouldRun = args.includes('--run');
const promptName = args.find((arg) => !arg.startsWith('-')) || 'test';

const outPath = await buildPrompt(promptName);

if (shouldRun) {
    launchClaude(outPath);
}
