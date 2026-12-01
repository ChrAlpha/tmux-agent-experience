// The Markdown agents write in replies and plans, rendered by markdown-it to
// HTML that holds only the tags Markdown makes, and the page's own caption
// over a block of code: raw HTML in the text stays text, links go to http
// and https only, and images, which the page's policy would not load, show
// as links. Nothing it renders scrolls sideways.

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

// A block of code, fenced or indented, goes under a caption that names its
// language and copies it, as the kit's CodeBlock draws one; its lines wrap.
const block: NonNullable<typeof md.renderer.rules.fence> = (tokens, i) => {
  const t = tokens[i]
  const lang = md.utils.escapeHtml(t?.info.trim().split(/\s+/)[0] ?? '')
  const code = md.utils.escapeHtml(t?.content ?? '')
  return `<figure class="code-block"><figcaption><span class="code-lang">${lang}</span><button type="button" class="btn compact neutral" data-copy>Copy</button></figcaption><pre><code>${code}</code></pre></figure>\n`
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
