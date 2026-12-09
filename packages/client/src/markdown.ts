// The Markdown agents write in replies and plans, rendered by markdown-it to
// HTML that holds only the tags Markdown makes, and the page's own head
// over a block of code: raw HTML in the text stays text, links go to http
// and https only, and images, which the page's policy would not load, show
// as links. A block of code in a language the page knows is lightly
// coloured: its comments, strings, numbers, keywords and the names it
// calls, each piece escaped before it is wrapped.

import MarkdownIt from 'markdown-it'

const md = new MarkdownIt({ html: false, linkify: true, breaks: true })

// Bare addresses become links only with their scheme or www., so that
// README.md or main.go stay words.
md.linkify.set({ fuzzyLink: false, fuzzyEmail: false })
md.validateLink = (url) => /^https?:\/\//i.test(url)
md.disable('image')

md.renderer.rules.link_open = (tokens, i, options, _env, self) => {
  tokens[i]?.attrSet('target', '_blank')
  tokens[i]?.attrSet('rel', 'noopener noreferrer')
  return self.renderToken(tokens, i, options)
}

const escaped = md.utils.escapeHtml

// The languages the page colours, by how they write a comment to the end
// of a line and the words that steer them: C's family after // (with /* */
// besides), shells, Python and their kin after # where it starts a word,
// SQL and Lua after --, whose words are a keyword in any case.
interface Family {
  comment: string
  keywords: ReadonlySet<string>
  anyCase?: boolean
}
const family = (comment: string, keywords: string, anyCase = false): Family => ({
  comment,
  keywords: new Set(keywords.split(/\s+/)),
  anyCase,
})
const slash = family(
  String.raw`\/\/[^\n]*|\/\*[\s\S]*?\*\/`,
  `if else for while do switch case default break continue return func function fn class struct interface type
  enum impl trait const let var val mut pub import export from package module use as in of new delete try catch
  finally throw throws async await yield go defer select chan range static public private protected extends
  implements match where self this super nil null true false undefined void`,
)
const hash = family(
  String.raw`(?<![^\s])#[^\n]*`,
  `if else elif for while do done then fi case esac in function return local export def class import from as
  with try except finally raise lambda yield async await not and or is pass None True False self nil true false
  end begin module require unless`,
)
const dash = family(
  '--[^\\n]*',
  `select from where join left right inner outer on group by order having limit insert into values update set
  delete create table index drop alter and or not null is in as case when then else end local function return
  if for while do true false nil`,
  true,
)
const languages: [Family, string][] = [
  [
    slash,
    'go js jsx mjs cjs ts tsx mts javascript typescript json jsonc json5 c h cc cpp cxx hpp c++ cs csharp java kotlin kt kts swift rust rs scala dart zig css scss less php proto groovy gradle',
  ],
  [
    hash,
    'sh bash zsh fish shell py python rb ruby yaml yml toml make makefile mk dockerfile docker perl pl r nix ex exs elixir tf hcl ps1 powershell',
  ],
  [dash, 'sql lua hs haskell elm'],
]
const families = new Map(languages.flatMap(([f, names]) => names.split(' ').map((name) => [name, f] as const)))

const strings = String.raw`"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\x60(?:[^\x60\\]|\\.)*\x60`
const numbers = String.raw`\b(?:0[xX][0-9a-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)\b`
const words = String.raw`\b[A-Za-z_]\w*`
const pieces = new Map(
  [slash, hash, dash].map((f) => [f, new RegExp(`(${f.comment})|(${strings})|(${numbers})|(${words})`, 'g')]),
)

/** A run of a block of code: its text, and what the page colours it as, where it colours it. */
export interface Run {
  text: string
  /** A comment, a string, a number, a keyword, a name it calls; '' for the rest. */
  kind: '' | 'c' | 's' | 'n' | 'k' | 'f'
}

// tokens reads a block of code into runs that cover it exactly: where its
// language is one the page knows, its comments, strings, numbers, keywords
// and the names it calls, with what lies between them plain; else one
// plain run. A reply's blocks and a patch's lines are coloured from them.
export function tokens(code: string, lang: string): Run[] {
  const f = families.get(lang.toLowerCase())
  const re = f && pieces.get(f)
  if (!f || !re) return [{ text: code, kind: '' }]
  re.lastIndex = 0
  const runs: Run[] = []
  let last = 0
  for (let m = re.exec(code); m; m = re.exec(code)) {
    const [all, comment, string, number, word] = m
    const kind = comment
      ? 'c'
      : string
        ? 's'
        : number
          ? 'n'
          : word && f.keywords.has(f.anyCase ? word.toLowerCase() : word)
            ? 'k'
            : word && code[m.index + all.length] === '('
              ? 'f'
              : ''
    if (!kind) continue
    if (m.index > last) runs.push({ text: code.slice(last, m.index), kind: '' })
    runs.push({ text: all, kind })
    last = m.index + all.length
  }
  if (last < code.length) runs.push({ text: code.slice(last), kind: '' })
  return runs
}

// highlight is a block of code as HTML, its runs coloured where its
// language is one the page knows, and every character escaped.
export const highlight = (code: string, lang: string): string =>
  tokens(code, lang)
    .map((r) => (r.kind ? `<span class="tk-${r.kind}">${escaped(r.text)}</span>` : escaped(r.text)))
    .join('')

// What the button that copies a block of code says, as the page's own
// controls that copy say it (kit/copy.tsx): Copy, and Copied once it did.
const copyLabel =
  '<svg class="i i-sm cp-ready" viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.75"/><path d="M10.5 3.25A.75.75 0 0 0 9.75 2.5h-6.5a.75.75 0 0 0-.75.75v6.5c0 .41.34.75.75.75"/></svg>' +
  '<svg class="i i-sm cp-done" viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7"/></svg>' +
  '<span class="cp-ready">Copy</span><span class="cp-done">Copied</span>'

// A block of code, fenced or indented, goes under a head that names its
// language and copies it.
const block: NonNullable<typeof md.renderer.rules.fence> = (tokens, i) => {
  const t = tokens[i]
  const lang = t?.info.trim().split(/\s+/)[0] ?? ''
  return `<figure class="code"><figcaption class="code-head"><span class="code-lang">${escaped(lang)}</span><button type="button" class="code-copy" data-copy>${copyLabel}</button></figcaption><pre><code>${highlight(t?.content ?? '', lang)}</code></pre></figure>\n`
}
md.renderer.rules.fence = block
md.renderer.rules.code_block = block

// A table fills the width and wraps its cells. A column's alignment is a
// class, which the page's policy allows where a style attribute it would
// not.
const aligned: NonNullable<typeof md.renderer.rules.td_open> = (tokens, i, options, _env, self) => {
  const t = tokens[i]
  const style = t?.attrGet('style')
  if (t && style) {
    t.attrs = (t.attrs ?? []).filter(([k]) => k !== 'style')
    const side = /text-align:\s*(left|right|center)/.exec(String(style))?.[1]
    if (side) t.attrJoin('class', `align-${side}`)
  }
  return self.renderToken(tokens, i, options)
}
md.renderer.rules.th_open = aligned
md.renderer.rules.td_open = aligned
md.renderer.rules.table_open = () => '<div class="table"><table>\n'
md.renderer.rules.table_close = () => '</table></div>\n'

export const markdown = (src: string): string => md.render(src)
