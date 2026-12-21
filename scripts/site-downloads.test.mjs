import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { JSDOM } from 'jsdom'

const source = readFileSync(new URL('../site/lazunox/app.js', import.meta.url), 'utf8')
const html = readFileSync(new URL('../site/lazunox/index.html', import.meta.url), 'utf8')
const manifest = {
  version: '2.3.4',
  files: {
    mac: { file: 'Lazunox-2.3.4-arm64.dmg', size: 123456789, sha256: 'a'.repeat(64) },
    win: { file: 'Lazunox-Setup-2.3.4-x64.exe', size: 234567890, sha256: 'b'.repeat(64) }
  }
}

async function render(m) {
  const { window } = new JSDOM(html, { runScripts: 'outside-only' })
  window.fetch = async () => ({ ok: true, json: async () => m })
  window.eval(source)
  await new Promise((resolve) => setImmediate(resolve))
  return (id) => window.document.getElementById(id)
}

test('el manifiesto actualiza botones, enlaces de instalación, comandos y huellas en el HTML real', async () => {
  const get = await render(manifest)
  for (const [os, { file, sha256 }] of Object.entries(manifest.files)) {
    for (const id of ['dl-', 'install-']) assert.equal(get(id + os).getAttribute('href'), 'descargas/' + file)
    assert.equal(get('sha-' + os).textContent, sha256)
  }
  assert.equal(get('cmd-mac').textContent, 'shasum -a 256 ~/Downloads/Lazunox-2.3.4-arm64.dmg')
  assert.equal(get('cmd-win').textContent, 'Get-FileHash "$HOME\\Downloads\\Lazunox-Setup-2.3.4-x64.exe" -Algorithm SHA256')
})

test('si falla un archivo se conserva el HTML coherente con el enlace a SHA256SUMS', async () => {
  for (const patch of [{ sha256: 'inventada' }, { file: 'Lazunox-Setup-2.3.5-x64.exe' }, { size: -3 }]) {
    const invalid = structuredClone(manifest)
    Object.assign(invalid.files.win, patch)
    const get = await render(invalid)
    const mac = get('dl-mac').getAttribute('href')
    const version = mac.match(/^descargas\/Lazunox-(\d+\.\d+\.\d+)-arm64\.dmg$/)[1]
    assert.notEqual(version, manifest.version)
    assert.equal(get('dl-win').getAttribute('href'), 'descargas/Lazunox-Setup-' + version + '-x64.exe')
    for (const os of ['mac', 'win']) {
      const href = get('dl-' + os).getAttribute('href')
      assert.equal(get('install-' + os).getAttribute('href'), href)
      assert.ok(get('cmd-' + os).textContent.includes(href.split('/')[1]))
      assert.equal(
        get('sha-' + os)
          .querySelector('a')
          .getAttribute('href'),
        'descargas/SHA256SUMS'
      )
    }
  }
})
