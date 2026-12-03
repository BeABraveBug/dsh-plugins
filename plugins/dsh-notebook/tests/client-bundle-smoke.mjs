import { access, readFile } from 'node:fs/promises'

const client = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const host = await import('../lib/index.js')

function check(condition, message) {
  if (!condition) {
    console.error(`client bundle smoke failed: ${message}`)
    process.exit(1)
  }
}

check(client.includes('__ModuleLoader__.load'), 'client bundle does not register through the DSH module loader')
check(client.includes('dsh-notebook'), 'client bundle does not declare the package id')
check(client.includes('.dshnb-layout'), 'client bundle does not include the Notebook stylesheet')
check(client.length > 400_000, 'client bundle is unexpectedly small; PDF.js may be missing')
check(typeof host.apply === 'function', 'host bundle does not export apply')
check(host.name === 'notebook', 'host bundle exports an unexpected name')
await access(new URL('../lib/pdfjs/cmaps', import.meta.url))
await access(new URL('../lib/pdfjs/standard_fonts', import.meta.url))
console.log('client bundle smoke PASS')
