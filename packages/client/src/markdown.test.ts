import { describe, expect, it } from 'vitest'
import { highlight, markdown, tokens } from './markdown'

describe('markdown', () => {
  // Whatever a reply holds, the page shows it as text: no markup but what
  // Markdown makes, and links to http and https only.
  it('keeps markup in a reply as text', () => {
    const html = markdown(
      [
        '<img src=x onerror=alert(1)> **<b>x</b>** `<i>`',
        '[a](javascript:alert(1)) [b](https://ok.example/"onmouseover="x) <javascript:alert(2)>',
        '[c](data:text/html,<script>alert(3)</script>) ![d](https://tracker.example/pixel.png)',
        '',
        '```',
        '</code><script>alert(4)</script>',
        '```',
        '',
        '```ts',
        'const x = "</code><script>alert(5)</script>" // <b>',
        '```',
      ].join('\n'),
    )
    expect(html).not.toMatch(/<img|<script|<b>|<i>|href="(javascript|data)|" ?on\w+=/)
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).toContain('[a](javascript:alert(1))')
    expect(html).toContain('<pre><code>&lt;/code&gt;&lt;script&gt;alert(4)&lt;/script&gt;\n</code></pre>')
    expect(html).toContain('<span class="tk-s">&quot;&lt;/code&gt;&lt;script&gt;alert(5)&lt;/script&gt;&quot;</span>')
    expect(html).toContain('<span class="tk-c">// &lt;b&gt;</span>')
    expect(html).toContain('!<a href="https://tracker.example/pixel.png"')
  })

  it('renders what agents write: steps with code, tables, quotes and links', () => {
    expect(markdown('1. Build it:\n   ```sh\n   go build\n   ```\n2. Run it')).toMatch(
      /^<ol>\n<li>Build it:<figure class="code"><figcaption class="code-head"><span class="code-lang">sh<\/span><button type="button" class="code-copy" data-copy><svg class="i i-sm cp-ready" [^>]*aria-hidden="true">.*<\/svg><span class="cp-ready">Copy<\/span><span class="cp-done">Copied<\/span><\/button><\/figcaption><pre><code>go build\n<\/code><\/pre><\/figure>\n<\/li>\n<li>Run it<\/li>\n<\/ol>\n$/,
    )
    expect(markdown('3. third\n4. fourth')).toContain('<ol start="3">')
    expect(markdown('| a | b |\n| --- | ---: |\n| 1 | 2 |')).toMatch(/^<div class="table"><table>\n<thead>/)
    // A column's alignment is a class: the page's policy refuses style attributes.
    const aligned = markdown('| a | b | c |\n| :-- | :-: | --: |\n| 1 | 2 | 3 |')
    expect(aligned).not.toContain('style=')
    expect(aligned).toContain('<th class="align-left">a</th>')
    expect(aligned).toContain('<td class="align-center">2</td>')
    expect(aligned).toContain('<td class="align-right">3</td>')
    expect(markdown('Tom &amp; Jerry, \\*not italic\\*')).toBe('<p>Tom &amp; Jerry, *not italic*</p>\n')
    expect(markdown('See https://example.com/a?b=1&c=2. Or README.md')).toBe(
      '<p>See <a href="https://example.com/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">https://example.com/a?b=1&amp;c=2</a>. Or README.md</p>\n',
    )
    expect(markdown('line one\nline two')).toBe('<p>line one<br>\nline two</p>\n')
  })
})

describe('highlight', () => {
  const k = (w: string) => `<span class="tk-k">${w}</span>`

  // A language the page knows is coloured: comments, strings, numbers, its
  // keywords and the names it calls.
  it('colours the pieces of a language it knows', () => {
    expect(highlight('func Parse(s string) int { return 42 } // done', 'go')).toBe(
      `${k('func')} <span class="tk-f">Parse</span>(s string) int { ${k('return')} <span class="tk-n">42</span> } <span class="tk-c">// done</span>`,
    )
    expect(highlight('x = f"{a}"  # note', 'python')).toBe(
      'x = f<span class="tk-s">&quot;{a}&quot;</span>  <span class="tk-c"># note</span>',
    )
    expect(highlight('SELECT 1 -- one', 'SQL')).toBe(
      `${k('SELECT')} <span class="tk-n">1</span> <span class="tk-c">-- one</span>`,
    )
    expect(highlight('/* a\nb */ let y', 'ts')).toBe(`<span class="tk-c">/* a\nb */</span> ${k('let')} y`)
  })

  // What a piece holds stays in it: a string with // in it, a comment with
  // a quote, a keyword inside a longer name, a digit inside one.
  it('keeps each piece whole', () => {
    expect(highlight('u := "http://x" // it\'s', 'go')).toBe(
      `u := <span class="tk-s">&quot;http://x&quot;</span> <span class="tk-c">// it's</span>`,
    )
    expect(highlight('format(x1, iffy)', 'ts')).toBe('<span class="tk-f">format</span>(x1, iffy)')
    const shell = ['echo $# $', '{#a} # count'].join('')
    expect(highlight(shell, 'sh')).toBe(`${shell.slice(0, -7)}<span class="tk-c"># count</span>`)
    expect(highlight('x := "#"', 'go')).toBe('x := <span class="tk-s">&quot;#&quot;</span>')
  })

  // A block in no language, or one the page does not know, is only escaped.
  it('only escapes what it does not know, and colours no word of another language', () => {
    expect(highlight('go build ./... # all', 'sh')).toBe('go build ./... <span class="tk-c"># all</span>')
    expect(highlight('if a < b { return "x" }', '')).toBe('if a &lt; b { return &quot;x&quot; }')
    expect(highlight('ok  \tgithub.com/x\t0.4s', 'text')).toBe('ok  \tgithub.com/x\t0.4s')
  })
})

describe('tokens', () => {
  // The runs cover the code exactly, in its order, whatever it holds.
  it('reads a block of code into runs whose text is the code', () => {
    const code = 'func Parse(s string) int {\n\treturn 42 // "done"\n}\n/* a\nb */ x := `raw`'
    const runs = tokens(code, 'go')
    expect(runs.map((r) => r.text).join('')).toBe(code)
    expect(runs.filter((r) => r.kind)).toEqual([
      { text: 'func', kind: 'k' },
      { text: 'Parse', kind: 'f' },
      { text: 'return', kind: 'k' },
      { text: '42', kind: 'n' },
      { text: '// "done"', kind: 'c' },
      { text: '/* a\nb */', kind: 'c' },
      { text: '`raw`', kind: 's' },
    ])
    // What lies between two coloured runs is one plain run.
    expect(runs.slice(0, 3)).toEqual([
      { text: 'func', kind: 'k' },
      { text: ' ', kind: '' },
      { text: 'Parse', kind: 'f' },
    ])
    expect(tokens('', 'go')).toEqual([])
  })

  // A language the page does not know is one plain run.
  it('reads code in a language it does not know as one plain run', () => {
    expect(tokens('if a < b { return "x" }', 'text')).toEqual([{ text: 'if a < b { return "x" }', kind: '' }])
    expect(tokens('select 1', '')).toEqual([{ text: 'select 1', kind: '' }])
  })
})
