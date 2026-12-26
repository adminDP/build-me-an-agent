// readDocument: inbox confinement, limits, PDF pass-through, LibreOffice
// conversion inside the sandbox-exec profile, and proof that the profile really
// blocks network, home-directory reads and stray writes.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { readDocument, sandboxProfile, SOFFICE } from '../src/docs'

const MAC = process.platform === 'darwin'
const HAVE_LO = MAC && existsSync(SOFFICE)
const inbox = realpathSync(mkdtempSync(join(tmpdir(), 'agent-inbox-')))

let hits = 0
let srv: ReturnType<typeof Bun.serve>
beforeAll(() => {
  srv = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => { hits++; return new Response('x') } })
})
afterAll(() => srv.stop(true))

/** A minimal .docx, built with /usr/bin/zip into a fresh file (zip updates an existing archive in place). */
function makeDocx(out: string, text: string, imageUrl?: string) {
  // Without zip there is no LibreOffice to read the file either: any bytes will do.
  if (!existsSync('/usr/bin/zip')) return writeFileSync(out, text)
  const d = mkdtempSync(join(tmpdir(), 'mkdocx-'))
  mkdirSync(join(d, '_rels'))
  mkdirSync(join(d, 'word', '_rels'), { recursive: true })
  writeFileSync(join(d, '[Content_Types].xml'), '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
  writeFileSync(join(d, '_rels', '.rels'), '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
  const rel = imageUrl ? `<Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${imageUrl}" TargetMode="External"/>` : ''
  writeFileSync(join(d, 'word', '_rels', 'document.xml.rels'), `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel}</Relationships>`)
  const img = imageUrl
    ? '<w:p><w:r><w:drawing><wp:inline><wp:extent cx="952500" cy="952500"/><wp:docPr id="1" name="Picture 1"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="x.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:link="rIdImg"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>'
    : ''
  writeFileSync(join(d, 'word', 'document.xml'), `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p>${img}</w:body></w:document>`)
  const p = Bun.spawnSync(['/usr/bin/zip', '-X', '-q', '-r', out, '[Content_Types].xml', '_rels', 'word'], { cwd: d })
  if (p.exitCode !== 0) throw new Error(`zip failed: ${p.stderr}`)
}

const MIN_PDF = '%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n'

describe('conversion', () => {
  test('a small generated .docx converts to a 1-page PDF inside the inbox', async () => {
    const f = join(inbox, 'F1_hello.docx')
    makeDocx(f, 'Hello from a test document')
    const r = await readDocument({ path: f }, { inboxDir: inbox })
    if (!HAVE_LO) {
      expect(r.ok).toBe(false)
      expect(r.text).toContain('Not available')
      return
    }
    expect(r.ok).toBe(true)
    expect(r.pages).toBe(1)
    expect(r.pdf!.startsWith(join(inbox, 'converted') + '/')).toBe(true)
    expect(Bun.file(r.pdf!).size).toBeGreaterThan(500)
    expect(r.text).toContain('UNTRUSTED')
  }, 90_000)

  test('a .docx with an external image link converts and never calls out', async () => {
    hits = 0
    const f = join(inbox, 'F2_image.docx')
    makeDocx(f, 'Has a linked picture', `http://127.0.0.1:${srv.port}/pixel.png`)
    const r = await readDocument({ path: f }, { inboxDir: inbox })
    expect(r.ok).toBe(HAVE_LO)
    expect(hits).toBe(0)
  }, 90_000)

  test('an .odt whose section links a local file does not pull that file in', async () => {
    const secret = `/private/tmp/agent-linked-secret-${process.pid}.txt`
    writeFileSync(secret, 'LINKED-SECRET-MARKER')
    const d = mkdtempSync(join(tmpdir(), 'mkodt-'))
    mkdirSync(join(d, 'META-INF'))
    writeFileSync(join(d, 'mimetype'), 'application/vnd.oasis.opendocument.text')
    writeFileSync(join(d, 'META-INF', 'manifest.xml'), '<?xml version="1.0" encoding="UTF-8"?><manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>')
    writeFileSync(join(d, 'content.xml'), `<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" office:version="1.2"><office:body><office:text><text:p>Visible para.</text:p><text:section text:name="S1"><text:section-source xlink:href="file://${secret}" xlink:type="simple" text:filter-name="Text"/><text:p>placeholder</text:p></text:section></office:text></office:body></office:document-content>`)
    const f = join(inbox, 'F10_linked.odt')
    expect(Bun.spawnSync(['/usr/bin/zip', '-X', '-0', '-q', f, 'mimetype'], { cwd: d }).exitCode).toBe(0)
    expect(Bun.spawnSync(['/usr/bin/zip', '-X', '-q', '-r', f, 'META-INF', 'content.xml'], { cwd: d }).exitCode).toBe(0)
    try {
      const r = await readDocument({ path: f }, { inboxDir: inbox })
      expect(r.ok).toBe(HAVE_LO)
      const pdftotext = ['/opt/homebrew/bin/pdftotext', '/usr/local/bin/pdftotext'].find(existsSync)
      if (r.ok && pdftotext) {
        const text = Bun.spawnSync([pdftotext, r.pdf!, '-']).stdout.toString()
        expect(text).toContain('Visible para.')
        expect(text).not.toContain('LINKED-SECRET-MARKER')
      }
    } finally {
      rmSync(secret, { force: true })
    }
  }, 90_000)

  test('a missing LibreOffice is a clean "not available"', async () => {
    const f = join(inbox, 'F3_x.docx')
    makeDocx(f, 'x')
    const r = await readDocument({ path: f }, { inboxDir: inbox, soffice: '/nonexistent/soffice' })
    expect(r.ok).toBe(false)
    expect(r.text).toContain('Not available')
  })

  // The box around the converter is built from macOS parts. Elsewhere the agent asks for a PDF instead.
  test('without the box around the converter a document is answered with "not available"', async () => {
    const f = join(inbox, 'F4_other.docx')
    makeDocx(f, 'x')
    // Outside macOS: a converter is installed, the box is missing, so nothing is converted.
    const r = await readDocument({ path: f }, { inboxDir: inbox, soffice: MAC ? '/nonexistent/soffice' : '/usr/bin/yes' })
    expect(r.ok).toBe(false)
    expect(r.text).toContain('Not available')
  })

  if (MAC) test('the timeout kills the converter', async () => {
    // /usr/bin/yes stands in for a hung LibreOffice: it ignores the arguments and
    // never exits. (A script in the temp dir would not do: the sandbox cannot read it.)
    const f = join(inbox, 'F4_slow.docx')
    makeDocx(f, 'slow')
    const t0 = Date.now()
    const r = await readDocument({ path: f }, { inboxDir: inbox, soffice: '/usr/bin/yes', timeoutMs: 1000 })
    expect(r.ok).toBe(false)
    expect(r.text).toContain('longer than')
    expect(Date.now() - t0).toBeLessThan(5000)
    let alive = true
    for (let i = 0; i < 20 && alive; i++) {
      alive = Bun.spawnSync(['ps', '-axo', 'command']).stdout.toString().split('\n').some(l => l.startsWith('/usr/bin/yes --headless'))
      if (alive) await Bun.sleep(100)
    }
    expect(alive).toBe(false) // no process left behind
  }, 20_000)
})

describe('inbox confinement and limits', () => {
  test('files outside the inbox are refused, including via a symlink or ../', async () => {
    expect((await readDocument({ path: '/etc/hosts' }, { inboxDir: inbox })).text).toContain('only files people sent')
    const link = join(inbox, 'F5_link.docx')
    symlinkSync(join(import.meta.dir, '..', 'package.json'), link)
    expect((await readDocument({ path: link }, { inboxDir: inbox })).text).toContain('only files people sent')
    expect((await readDocument({ path: join(inbox, '..', '..', 'etc', 'hosts') }, { inboxDir: inbox })).ok).toBe(false)
    expect((await readDocument({ path: '' }, { inboxDir: inbox })).ok).toBe(false)
    expect((await readDocument({ path: join(inbox, 'nope.docx') }, { inboxDir: inbox })).text).toContain('no such attachment')
  })

  test('size limit, unsupported types, fake PDFs', async () => {
    const big = join(inbox, 'F6_big.docx')
    writeFileSync(big, Buffer.alloc(2048))
    expect((await readDocument({ path: big }, { inboxDir: inbox, maxBytes: 1024 })).text).toContain('the limit is')
    const exe = join(inbox, 'F7_tool.exe')
    writeFileSync(exe, 'MZ')
    expect((await readDocument({ path: exe }, { inboxDir: inbox })).text).toContain('not a supported document')
    const fake = join(inbox, 'F8_fake.pdf')
    writeFileSync(fake, '<html>not a pdf</html>')
    expect((await readDocument({ path: fake }, { inboxDir: inbox })).text).toContain('not a PDF')
  })

  test('a PDF passes through unchanged with its page count', async () => {
    const pdf = join(inbox, 'F9_doc.pdf')
    writeFileSync(pdf, MIN_PDF)
    const r = await readDocument({ path: pdf }, { inboxDir: inbox })
    expect(r).toMatchObject({ ok: true, pdf, pages: 1 })
  })
})

if (MAC) describe('sandbox profile', () => {
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'agent-sb-')))
  const sb = join(work, 'p.sb')
  writeFileSync(sb, sandboxProfile(work))
  const boxed = (cmd: string[]) => Bun.spawn(['/usr/bin/sandbox-exec', '-f', sb, ...cmd], { stdout: 'pipe', stderr: 'pipe' })

  test('network: curl to a local server fails inside, works outside (control)', async () => {
    hits = 0
    const url = `http://127.0.0.1:${srv.port}/probe`
    const inside = boxed(['/usr/bin/curl', '-s', '-m', '3', url])
    expect(await inside.exited).not.toBe(0)
    expect(hits).toBe(0)
    const outside = Bun.spawn(['/usr/bin/curl', '-s', '-m', '3', url], { stdout: 'pipe' })
    expect(await outside.exited).toBe(0)
    expect(hits).toBe(1)
  })

  test('reads: nothing under /Users, but the work dir is readable', async () => {
    // A file under the home directory (the pre-push gate runs from a temp export, so not the repo).
    const homeDir = mkdtempSync(join(homedir(), '.agent-sb-test-'))
    try {
      writeFileSync(join(homeDir, 'secret.txt'), 'private')
      expect(await boxed(['/bin/cat', join(homeDir, 'secret.txt')]).exited).not.toBe(0)
    } finally {
      rmSync(homeDir, { recursive: true, force: true })
    }
    writeFileSync(join(work, 'ok.txt'), 'fine')
    expect(await boxed(['/bin/cat', join(work, 'ok.txt')]).exited).toBe(0)
  })

  test('reads: temp dirs (other attachments, tool output) are closed too', async () => {
    const other = realpathSync(mkdtempSync(join(tmpdir(), 'agent-other-')))
    writeFileSync(join(other, 'secret.txt'), 'private')
    expect(await boxed(['/bin/cat', join(other, 'secret.txt')]).exited).not.toBe(0)
    const probe = `/private/tmp/agent-sb-read-${process.pid}.txt`
    writeFileSync(probe, 'private')
    try {
      expect(await boxed(['/bin/cat', probe]).exited).not.toBe(0)
    } finally {
      rmSync(probe, { force: true })
    }
  })

  test('writes: only the work dir', async () => {
    expect(await boxed(['/usr/bin/touch', join(work, 'new.txt')]).exited).toBe(0)
    expect(await boxed(['/usr/bin/touch', `/private/tmp/agent-sb-probe-${process.pid}`]).exited).not.toBe(0)
    expect(await boxed(['/usr/bin/touch', join(tmpdir(), `agent-sb-probe-${process.pid}`)]).exited).not.toBe(0)
  })
})
