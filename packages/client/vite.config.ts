import { readFileSync } from 'node:fs'
import { defineConfig, type Plugin } from 'vitest/config'

// The version the page says it is, as package.json names it.
const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }

// Where the development and preview servers find tmag serve, and other
// computers, each `name=url` in TMAG_COMPUTERS. They proxy /v2/ to the one
// and /NAME/v2/ to the other's /v2/ as tailscale serve does: the Host kept,
// the path joined to the target.
const serve = process.env.TMAG_SERVE ?? 'http://127.0.0.1:7777'
const proxy = {
  '/v2': serve,
  ...Object.fromEntries(
    (process.env.TMAG_COMPUTERS ?? '')
      .split(',')
      .filter(Boolean)
      .map((pair) => {
        const [name = '', target = ''] = pair.split('=')
        return [`/${name}/v2`, { target, rewrite: (path: string) => path.slice(name.length + 1) }]
      }),
  ),
}

// The built page loads nothing but its own files, and styles only from its
// own stylesheet: what differs from one element to another, as a screen's
// colours, it sets through the CSS object model, which the policy allows.
// The development server injects styles inline, so only the build carries
// the policy.
const policy = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "connect-src 'self'",
  "img-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

const contentSecurityPolicy: Plugin = {
  name: 'content-security-policy',
  apply: 'build',
  transformIndexHtml: () => [
    { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: policy }, injectTo: 'head-prepend' },
  ],
}

export default defineConfig({
  plugins: [contentSecurityPolicy],
  define: { 'import.meta.env.VERSION': JSON.stringify(version) },
  oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
  server: { proxy },
  preview: { proxy },
  test: { include: ['src/**/*.test.ts'], setupFiles: ['src/test-setup.ts'] },
})
