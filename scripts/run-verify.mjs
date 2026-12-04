// 打包并运行 S11 迁移验收脚本。
// 用法：在 frontend 目录执行 `npm run verify:migration`（或仓库根 `make verify`）。
// 脚本本身放在仓外脚本目录 /workspace/scripts，打包产物写到 /tmp，不污染仓库。
import { createRequire } from 'node:module'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const require = createRequire('/workspace/frontend/package.json')
const esbuild = require('esbuild')

const here = dirname(fileURLToPath(import.meta.url))
const frontendSrc = '/workspace/frontend/src'
const outDir = '/tmp/s11-verify'
const outfile = resolve(outDir, 'verify-migration.mjs')
mkdirSync(outDir, { recursive: true })

const atAliasPlugin = {
  name: 'at-path-alias',
  setup(build) {
    build.onResolve({ filter: /^@\// }, (args) => {
      const base = resolve(frontendSrc, args.path.slice(2))
      const candidates = [base + '.ts', base + '.vue', resolve(base, 'index.ts')]
      const hit = candidates.find((candidate) => existsSync(candidate))
      return hit ? { path: hit } : { path: base }
    })
  },
}

await esbuild.build({
  entryPoints: [resolve(here, 'verify-migration.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile,
  plugins: [atAliasPlugin],
  logLevel: 'warning',
})

await import(pathToFileURL(outfile).href)
