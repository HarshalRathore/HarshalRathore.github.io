// build-writing.mjs: turn the scraped legacy posts (.txt) into static pages under
// public/writing/: one page per post plus an index. Node ESM, no dependencies.
//
// Source format (a scrape of the old Hugo blog):
// - line 1 is the title, then an indented header block: date, "N-minute read", author, tags split by "•"
// - a section heading is a line indented 2 to 4 spaces followed by a whitespace-only line
// - a code block is a gutter of line numbers 1..N, a blank line, then exactly N code lines
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = resolve(ROOT, 'public', 'writing')
// Sources live in-repo so CI runners can build (no machine-specific paths).
const SRC_DIR = resolve(ROOT, 'content-sources')
const AUTHOR = 'Harshal Rathore'

const POSTS = [
  {
    slug: 'linked-lists',
    file: 'linked-lists-unleashed-mastering-the-art-of-dynamic-data-structures.txt',
    summary: 'Singly, doubly and circular linked lists in C++: insert, display, delete and reverse, plus common doubts.',
  },
  {
    slug: 'git-for-beginners',
    file: 'git-for-beginners-by-me.txt',
    summary: 'The git commands I use every day, and an SSH config for two GitHub accounts on one machine.',
  },
  {
    slug: 'linux-shell-guide',
    file: 'linux-shell-guide.txt',
    summary: 'Shell commands I kept looking up, then pacman, the AUR and adding users on Arch Linux.',
  },
]

const escapeHtml = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
/** Escapes text, then turns bare http(s) URLs into links. */
const inline = (s) => escapeHtml(s).replace(/https?:\/\/[^\s<]+/g, (url) => `<a href="${url}">${url}</a>`)
const slugify = (s) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
const isBlank = (line) => line === undefined || line.trim() === ''

const gutterValue = (line) => {
  const s = line.trim()
  return /^\d+$/.test(s) ? Number.parseInt(s, 10) : null
}

/** A code block at lines[i]: gutter 1..N, a blank line, then exactly N code lines (they may include blank lines). */
function matchCodeBlock(lines, i) {
  if (gutterValue(lines[i]) !== 1) return null
  let n = 0
  while (gutterValue(lines[i + n] ?? '') === n + 1) n += 1
  const start = i + n + 1
  if (!isBlank(lines[i + n]) || start + n > lines.length) return null
  const code = lines.slice(start, start + n).map((line) => line.trimEnd())
  return { next: start + n, code: code.join('\n') }
}

/** A section heading: indented 2 to 4 spaces, followed by a whitespace-only (not empty) line. */
const isSection = (lines, i) => /^ {2,4}\S/.test(lines[i]) && /^\s+$/.test(lines[i + 1] ?? '')

/** Every word longer than three letters starts with a capital: "Insertion at the End or in the Middle". */
function isTitleCase(text) {
  const long = text.split(/\s+/).filter((word) => word.length > 3)
  return long.length > 0 && long.every((word) => /^[A-Z]/.test(word))
}

/** A sub-heading: a short title-case line on its own with no full stop. Prose like "Here's an example in C++:" fails. */
function isSubheading(line) {
  const text = line.trim().replace(/:$/, '')
  return text.length <= 60 && !/[.?!]$/.test(text) && !/^(Q|A|NOTE|Note)\b/.test(text) && isTitleCase(text)
}

/** True when the next non-blank line after lines[i] starts a code block: then lines[i] is a caption, not a heading. */
function captionsCode(lines, i) {
  let next = i + 1
  while (next < lines.length && isBlank(lines[next])) next += 1
  return next < lines.length && matchCodeBlock(lines, next) !== null
}

function codeLanguage(code) {
  if (/\[\w+\]\s*->/.test(code)) return 'diagram'
  if (/^Host\s/m.test(code)) return 'ssh config'
  if (/^%?[A-Za-z_]+\s+ALL=\(ALL\)/.test(code)) return 'sudoers'
  if (/(->|::|cout|\bstruct\b|\bvoid\b|\bint\b)/.test(code) && /[{};]\s*$/m.test(code)) return 'c++'
  return 'sh'
}

/** Mutes comments in a code block without a highlighter: `//` in C++, `#` after whitespace in shell. */
function renderCode(code, lang) {
  const comment = lang === 'c++' ? /(\/\/.*)$/ : lang === 'sh' ? /(^|\s)(#.*)$/ : null
  return code
    .split('\n')
    .map((line) => {
      const html = escapeHtml(line)
      if (!comment) return html
      return lang === 'sh' ? html.replace(comment, '$1<span class="comment">$2</span>') : html.replace(comment, '<span class="comment">$1</span>')
    })
    .join('\n')
}

function parseHeader(lines) {
  let idx = 0
  while (isBlank(lines[idx])) idx += 1
  const title = lines[idx].trim()
  idx += 1
  const meta = { date: null, minutes: null, tags: [] }
  // The header block: blank lines and lines indented 4+ spaces, up to the first section heading.
  while (idx < lines.length && (isBlank(lines[idx]) || /^ {4,}\S/.test(lines[idx])) && !isSection(lines, idx)) {
    const text = lines[idx].trim()
    idx += 1
    if (!text || text === '•' || text === AUTHOR) continue
    const minutes = /^(\d+)-minute read$/.exec(text)
    if (minutes) meta.minutes = Number(minutes[1])
    else if (/^[A-Z][a-z]+ \d{1,2}, \d{4}$/.test(text)) meta.date = new Date(`${text} UTC`)
    else meta.tags.push(text.toLowerCase())
  }
  if (!meta.date || !meta.minutes) throw new Error(`header of "${title}" has no date or read time`)
  return { title, meta, idx }
}

function convertBody(lines, start, title) {
  const out = []
  const headings = []
  let paragraph = []
  const flush = () => {
    if (paragraph.length === 0) return
    const text = paragraph.join(' ')
    paragraph = []
    if (/^Q:/.test(text)) out.push(`<p class="q">${inline(text)}</p>`)
    else if (/^(NOTE|Note)\b/.test(text)) out.push(`<p class="note">${inline(text)}</p>`)
    else {
      // "Fixed Size: Arrays have..." gets a bold lead.
      const lead = /^([^:]{3,40}):\s+(.+)$/.exec(text)
      out.push(lead && isTitleCase(lead[1]) ? `<p><b>${escapeHtml(lead[1])}:</b> ${inline(lead[2])}</p>` : `<p>${inline(text)}</p>`)
    }
  }
  const pushDiagram = (text) =>
    out.push(`<div class="figure"><span class="lang">diagram</span><pre class="diagram">${escapeHtml(text)}</pre></div>`)

  let idx = start
  while (idx < lines.length) {
    const line = lines[idx]
    if (isBlank(line)) {
      flush()
      idx += 1
      continue
    }
    const block = matchCodeBlock(lines, idx)
    if (block) {
      flush()
      const lang = codeLanguage(block.code)
      const oneLine = block.code.includes('\n') ? '' : ' one-line'
      if (lang === 'diagram') pushDiagram(block.code)
      else
        out.push(
          `<div class="code${oneLine}"><span class="lang">${lang}</span><pre><code>${renderCode(block.code, lang)}</code></pre></div>`,
        )
      idx = block.next
      continue
    }
    if (isSection(lines, idx)) {
      flush()
      const text = line.trim().replace(/:$/, '')
      idx += 2
      if (text === 'Content') {
        // The scraped table of contents: skip it, a real one is built from the headings.
        while (idx < lines.length && !isSection(lines, idx)) idx += 1
      } else if (text.toLowerCase() !== title.toLowerCase()) {
        const id = slugify(text)
        headings.push({ id, text })
        out.push(`<h2 id="${id}">${escapeHtml(text)}</h2>`)
      }
      continue
    }
    // A one-line diagram such as "List:  [data1] -> [data2] -> nullptr" keeps its spacing.
    if (line.includes('->') && line.includes('[') && isBlank(lines[idx + 1])) {
      flush()
      pushDiagram(line.trimEnd())
      idx += 1
      continue
    }
    if (paragraph.length === 0 && isBlank(lines[idx + 1]) && isSubheading(line) && !captionsCode(lines, idx)) {
      out.push(`<h3>${escapeHtml(line.trim().replace(/:$/, ''))}</h3>`)
      idx += 1
      continue
    }
    paragraph.push(line.trim())
    idx += 1
  }
  flush()
  // A heading with nothing under it is a scrape leftover (a trailing link title).
  while (out.length > 0 && /^<h[23]/.test(out[out.length - 1])) out.pop()
  return { html: groupSteps(out).join('\n'), headings }
}

/** "...follow these steps:" then one-sentence paragraphs become a numbered list, up to "Here's an example". */
function groupSteps(out) {
  const result = []
  for (let i = 0; i < out.length; i++) {
    result.push(out[i])
    if (!/steps:<\/p>$/.test(out[i])) continue
    const items = []
    while (i + 1 < out.length && /^<p>(?!Here)[^<]*[.:]<\/p>$/.test(out[i + 1])) items.push(out[++i].slice(3, -4))
    if (items.length > 0) result.push(`<ol class="steps">\n${items.map((item) => `<li>${item}</li>`).join('\n')}\n</ol>`)
  }
  return result
}

const formatDate = (date) =>
  date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const isoDate = (date) => date.toISOString().slice(0, 10)

const STYLE = `
      :root {
        --bg: #1a1917;
        --ink: #f6efe6;
        --koi: #e86038;
        --soft: rgba(246, 239, 230, 0.88);
        --muted: rgba(246, 239, 230, 0.55);
        --faint: rgba(246, 239, 230, 0.52);
        --rule: rgba(246, 239, 230, 0.1);
      }
      html { background: var(--bg); color: var(--ink); scroll-behavior: smooth; }
      body {
        margin: 0;
        font-family: OpenMono, ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 15px;
        line-height: 1.65;
      }
      nav { display: flex; justify-content: center; gap: 32px; padding: 32px 20px 0; font-size: 13px; }
      nav a { color: var(--ink); opacity: 0.5; text-decoration: none; }
      nav a:hover, nav a[aria-current="page"] { opacity: 1; }
      nav a.here { opacity: 0.85; }
      main { max-width: 68ch; margin: 0 auto; padding: 48px 20px 96px; }
      a { color: var(--koi); text-decoration-thickness: 1px; text-underline-offset: 4px; text-decoration-color: rgba(232, 96, 56, 0.45); }
      main a { overflow-wrap: anywhere; }
      a:hover { text-decoration-color: var(--koi); }
      a:focus-visible, summary:focus-visible, button:focus-visible { outline: 1px solid var(--koi); outline-offset: 3px; border-radius: 2px; }
      .back { display: inline-block; margin-bottom: 24px; font-size: 13px; color: var(--muted); text-decoration: none; }
      .back:hover { color: var(--koi); }
      h1 { font-size: 22px; font-weight: 700; line-height: 1.3; margin: 0 0 12px; }
      h2 { font-size: 17px; font-weight: 700; line-height: 1.35; margin: 44px 0 14px; scroll-margin-top: 24px; }
      h3 { font-size: 15px; font-weight: 700; line-height: 1.4; margin: 28px 0 10px; color: rgba(246, 239, 230, 0.94); }
      p { margin: 0 0 16px; color: var(--soft); }
      p b { color: var(--ink); }
      p.q { margin-bottom: 6px; font-weight: 700; color: var(--ink); }
      p + p.q { margin-top: 24px; }
      p.note { font-style: italic; color: rgba(246, 239, 230, 0.72); border-left: 2px solid rgba(232, 96, 56, 0.55); padding-left: 12px; }
      p:not(.note):not(.q):has(+ .code, + .figure) { margin-bottom: 6px; color: rgba(246, 239, 230, 0.94); }
      p.note:has(+ .code, + .figure) { margin-bottom: 8px; }
      .code + p, .figure + p { margin-top: 22px; }
      ol.steps { margin: 0 0 18px; padding-left: 26px; color: var(--soft); }
      ol.steps li { margin-bottom: 6px; padding-left: 4px; }
      ol.steps li::marker { color: var(--muted); }
      .meta { font-size: 13px; color: var(--muted); margin: 0 0 32px; padding-bottom: 24px; border-bottom: 1px solid var(--rule); }
      .toc { margin: 0 0 32px; padding: 10px 14px; border: 1px solid var(--rule); border-radius: 3px; }
      .toc summary { font-size: 13px; color: rgba(246, 239, 230, 0.65); cursor: pointer; user-select: none; }
      .toc ol { margin: 12px 0 4px; padding-left: 24px; font-size: 13.5px; line-height: 1.75; }
      .toc a { color: rgba(246, 239, 230, 0.78); text-decoration: none; }
      .toc a:hover { color: var(--koi); text-decoration: underline; }
      .code, .figure { position: relative; margin: 12px 0 22px; }
      .code.one-line { margin: 8px 0 18px; }
      pre {
        margin: 0; padding: 26px 14px 12px; overflow-x: auto; font: inherit; font-size: 13.5px; line-height: 1.55;
        background: rgba(246, 239, 230, 0.035); border: 1px solid var(--rule); border-left: 2px solid rgba(246, 239, 230, 0.22);
        border-radius: 3px;
      }
      .one-line pre { padding: 22px 14px 8px; }
      pre.diagram { background: transparent; border: 1px dashed rgba(246, 239, 230, 0.15); line-height: 1.45; }
      .comment { color: var(--muted); font-style: italic; }
      .lang, .copy { position: absolute; top: 6px; right: 12px; font-size: 11px; line-height: 1.4; color: var(--faint); }
      .copy { font: inherit; font-size: 11px; background: none; border: 0; padding: 0 2px; cursor: pointer; opacity: 0; }
      .code:hover .copy, .copy:focus-visible { opacity: 1; }
      .code:hover .lang:has(+ pre + .copy), .code:has(.copy:focus-visible) .lang { opacity: 0; }
      .copy:hover { color: var(--koi); }
      @media (hover: none), (pointer: coarse), (max-width: 640px) {
        .copy { opacity: 1; }
        .code:has(.copy) .lang, .code:hover .lang:has(+ pre + .copy), .code:has(.copy:focus-visible) .lang { opacity: 1; right: 64px; }
      }
      .post-nav {
        display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: 16px; margin-top: 56px; padding-top: 20px;
        border-top: 1px solid var(--rule); font-size: 13px;
      }
      .post-nav > :last-child { justify-self: end; }
      .post-nav a { color: rgba(246, 239, 230, 0.6); text-decoration: none; }
      .post-nav a:hover { color: var(--koi); }
      .intro { font-size: 14px; color: rgba(246, 239, 230, 0.6); margin: 0 0 36px; }
      .posts { list-style: none; margin: 0; padding: 0; }
      .posts li { display: grid; grid-template-columns: 11ch 1fr; column-gap: 24px; padding: 18px 0; border-top: 1px solid var(--rule); }
      .posts li:last-child { border-bottom: 1px solid var(--rule); }
      .posts time { font-size: 13px; color: rgba(246, 239, 230, 0.5); font-variant-numeric: tabular-nums; padding-top: 1px; }
      .posts a { font-weight: 700; color: var(--ink); text-decoration: none; }
      .posts a:hover { color: var(--koi); text-decoration: underline; }
      .posts p { font-size: 14px; line-height: 1.55; color: rgba(246, 239, 230, 0.68); margin: 4px 0 6px; }
      .posts .tags { font-size: 12px; color: var(--faint); margin: 0; }
      @media (max-width: 640px) {
        nav { gap: 18px; padding-top: 20px; }
        main { padding: 32px 16px 64px; }
        .posts li { grid-template-columns: 1fr; row-gap: 4px; }
      }`

/** Copy buttons on code blocks; the page works without it. */
const COPY_SCRIPT = `
    <script>
      for (const pre of document.querySelectorAll('.code pre')) {
        const button = Object.assign(document.createElement('button'), { type: 'button', className: 'copy', textContent: 'copy' })
        button.setAttribute('aria-label', 'Copy code')
        let reset = 0
        button.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(pre.innerText)
            button.textContent = 'copied'
          } catch {
            button.textContent = 'failed'
          }
          clearTimeout(reset)
          reset = setTimeout(() => (button.textContent = 'copy'), 1500)
        })
        pre.after(button)
      }
    </script>`

/** `isIndex` marks the writing link as the current page; on a post it is only highlighted. */
function renderShell({ title, description, canonical, body, isIndex, script = '' }) {
  const writing = isIndex ? 'aria-current="page"' : 'class="here"'
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="description" content="${escapeHtml(description)}" />
    <meta name="darkreader-lock" />
    <link rel="canonical" href="https://harshalrathore.github.io${canonical}" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <link rel="preload" href="/fonts/openmono-regular-latin.woff2" as="font" type="font/woff2" crossorigin />
    <link rel="stylesheet" href="/fonts/openmono.css" />
    <title>${escapeHtml(title)}</title>
    <style>${STYLE}
    </style>
  </head>
  <body>
    <nav>
      <a href="/">pond</a><a href="/projects/">projects</a><a href="/writing/" ${writing}>writing</a
      ><a href="/resume/Harshal-Rathore-Resume.pdf">résumé</a>
    </nav>
    <main>
${body}
    </main>${script}
  </body>
</html>
`
}

function renderPost(post, newer, older) {
  const { title, meta } = post
  const toc =
    post.headings.length >= 4
      ? `<details class="toc"><summary>contents (${post.headings.length})</summary><ol>
${post.headings.map((h) => `<li><a href="#${h.id}">${escapeHtml(h.text)}</a></li>`).join('\n')}
</ol></details>`
      : ''
  const link = (p, label) => (p ? `<a href="/writing/${p.slug}/">${label}</a>` : '<span></span>')
  const body = `<article>
<a class="back" href="/writing/">← all writing</a>
<h1>${escapeHtml(title)}</h1>
<p class="meta"><time datetime="${isoDate(meta.date)}">${formatDate(meta.date)}</time> · ${meta.minutes} min read · ${meta.tags.map(escapeHtml).join(' / ')}</p>
${toc}
${post.html}
<footer class="post-nav">
${link(older, '← older')}
<a href="#">↑ top</a>
${link(newer, 'newer →')}
</footer>
</article>`
  return renderShell({
    title: `${title} · Harshal Rathore`,
    description: post.summary,
    canonical: `/writing/${post.slug}/`,
    body,
    isIndex: false,
    script: COPY_SCRIPT,
  })
}

function renderIndex(posts) {
  const years = posts.map((p) => p.meta.date.getUTCFullYear())
  const span = Math.min(...years) === Math.max(...years) ? `${years[0]}` : `${Math.min(...years)} to ${Math.max(...years)}`
  const rows = posts
    .map(
      (p) => `<li>
<time datetime="${isoDate(p.meta.date)}">${isoDate(p.meta.date)}</time>
<div>
<a href="/writing/${p.slug}/">${escapeHtml(p.title)}</a>
<p>${escapeHtml(p.summary)}</p>
<p class="tags">${p.meta.minutes} min read · ${p.meta.tags.map(escapeHtml).join(' / ')}</p>
</div>
</li>`,
    )
    .join('\n')
  const body = `<h1>Writing</h1>
<p class="intro">Notes I wrote while learning data structures, git and Linux. ${posts.length} posts, ${span}.</p>
<ul class="posts">
${rows}
</ul>`
  return renderShell({
    title: 'Writing · Harshal Rathore',
    description: 'Notes by Harshal Rathore on data structures, git and Linux.',
    canonical: '/writing/',
    body,
    isIndex: true,
  })
}

const posts = POSTS.map((post) => {
  const lines = readFileSync(resolve(SRC_DIR, post.file), 'utf8').split('\n')
  const { title, meta, idx } = parseHeader(lines)
  return { ...post, title, meta, ...convertBody(lines, idx, title) }
}).sort((a, b) => b.meta.date - a.meta.date)

let failures = 0
posts.forEach((post, i) => {
  const html = renderPost(post, posts[i - 1], posts[i + 1])
  const dir = resolve(OUT_DIR, post.slug)
  mkdirSync(dir, { recursive: true })
  writeFileSync(resolve(dir, 'index.html'), html)
  const pres = (html.match(/<pre>/g) ?? []).length
  if (html.length < 2000 || pres === 0) {
    console.error(`FAIL ${post.slug}: bytes=${html.length} pre=${pres}`)
    failures += 1
  } else console.log(`ok ${post.slug}: ${pres} code blocks, ${post.headings.length} sections, ${formatDate(post.meta.date)}`)
})
writeFileSync(resolve(OUT_DIR, 'index.html'), renderIndex(posts))
if (failures > 0) process.exitCode = 1
