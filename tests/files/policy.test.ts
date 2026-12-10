/**
 * The file policy: what may be stored, the checksum, the link lifetime and the read rule (#469, B2).
 * Each refusal is asserted by its reason, so a refusal for the wrong reason cannot pass.
 *
 * Any type is accepted (the owner's decision, 15 October 2026). The only refusals are an empty file and one above the limit.
 */
import { describe, expect, it } from 'vitest'
import {
  canReadObject,
  checkUpload,
  decodeUpload,
  linkTtlSeconds,
  MAX_OBJECT_BYTES,
  MAX_TITLE_CHARS,
  MAX_UPLOAD_BYTES,
  sha256Hex,
  uploadName,
  uploadSizeRefusal,
} from '../../src/files/policy.ts'

// A name the policy accepts, so its title and extension can be read; a refusal here fails the test by its reason.
const named = (raw: string): { title: string; ext: string } => {
  const r = uploadName(raw)
  if (!r.ok) throw new Error(`refused: ${r.reason}`)
  return r
}

const enc = (s: string) => new TextEncoder().encode(s)
const PDF = enc('%PDF-1.7\n%âã\n')

describe('checkUpload: any type is stored as it arrived; only empty and oversize files are refused', () => {
  it('accepts a PDF whose name, declared type and contents agree', () => {
    expect(checkUpload({ name: 'quote.pdf', mime: 'application/pdf', bytes: PDF })).toEqual({
      ok: true,
    })
  })

  it('refuses an empty file, by its reason', () => {
    expect(
      checkUpload({ name: 'a.pdf', mime: 'application/pdf', bytes: new Uint8Array(0) }),
    ).toEqual({ ok: false, reason: 'empty' })
  })

  it('refuses a file over the object limit without reading it', () => {
    const huge = { byteLength: MAX_OBJECT_BYTES + 1 } as unknown as Uint8Array
    expect(checkUpload({ name: 'a.pdf', mime: 'application/pdf', bytes: huge })).toEqual({
      ok: false,
      reason: 'too large',
    })
  })

  it.each([
    ['an HTML page', 'page.html', 'text/html', enc('<script>x()</script>')],
    ['an XHTML page', 'page.xhtml', 'application/xhtml+xml', enc('<html/>')],
    ['an SVG image with script', 'logo.svg', 'image/svg+xml', enc('<svg onload="x()"/>')],
    ['a JavaScript file', 'run.js', 'application/javascript', enc('alert(1)')],
    ['a Windows program', 'setup.exe', 'application/x-msdownload', Uint8Array.from([0x4d, 0x5a])],
    ['an unknown type with no extension', 'blob', 'application/x-something', enc('anything')],
  ])('accepts %s', (_, name, mime, bytes) => {
    expect(checkUpload({ name, mime, bytes })).toEqual({ ok: true })
  })

  it('accepts a PDF name whose contents are HTML: the contents are stored as they are', () => {
    expect(
      checkUpload({ name: 'report.pdf', mime: 'application/pdf', bytes: enc('<html>hi</html>') }),
    ).toEqual({ ok: true })
  })

  it('accepts a file whose name and declared type disagree', () => {
    expect(checkUpload({ name: 'quote.exe', mime: 'application/pdf', bytes: PDF })).toEqual({
      ok: true,
    })
  })
})

/*
  The edges of an upload (1183): empty, malformed, very large, and names that are hostile. Each refusal is asserted by its
  exact sentence, so a refusal a person cannot act on fails here.
*/
const MIB = 1024 * 1024
const loneSurrogate = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/

describe('uploadSizeRefusal: empty and over the limit, each as a sentence with the real size', () => {
  it('refuses an empty file in words', () => {
    expect(uploadSizeRefusal(0)).toBe('that file is empty')
  })

  it('accepts one byte, and a file of exactly the 8 MiB limit', () => {
    expect(MAX_UPLOAD_BYTES).toBe(8 * MIB)
    expect(uploadSizeRefusal(1)).toBeNull()
    expect(uploadSizeRefusal(MAX_UPLOAD_BYTES)).toBeNull()
  })

  it('refuses a file ONE byte over the limit, and never says its size is the limit', () => {
    const said = uploadSizeRefusal(MAX_UPLOAD_BYTES + 1)
    expect(said).toBe(
      'that file is 8.1 MB and the limit here is 8 MB. Attach it to a source the office can read instead (Drive or Notion).',
    )
  })

  it('names the size of a much larger file, rounded up', () => {
    expect(uploadSizeRefusal(50 * MIB + 1)).toMatch(
      /^that file is 50\.1 MB and the limit here is 8 MB\./,
    )
    expect(uploadSizeRefusal(MAX_OBJECT_BYTES + 1)).toMatch(/^that file is 100\.1 MB/)
  })

  it('the gateway limit is inside the object limit, so storage never refuses what the gateway accepts', () => {
    expect(MAX_UPLOAD_BYTES).toBeLessThan(MAX_OBJECT_BYTES)
    expect(checkUpload({ name: 'a', mime: 'x', bytes: new Uint8Array(MAX_UPLOAD_BYTES) })).toEqual({
      ok: true,
    })
  })
})

describe('decodeUpload: the bytes behind the base64, with or without the browser prefix', () => {
  it('decodes plain base64 and a data URL to the same bytes', () => {
    expect([...(decodeUpload(btoa('hello')) ?? [])]).toEqual([...enc('hello')])
    expect([...(decodeUpload(`data:text/plain;base64,${btoa('hello')}`) ?? [])]).toEqual([
      ...enc('hello'),
    ])
  })

  it('reads an empty payload (Team HQ) and a bare prefix (the classic page) as zero bytes, for the size rule to name', () => {
    expect(decodeUpload('')?.byteLength).toBe(0)
    expect(decodeUpload('data:application/pdf;base64,')?.byteLength).toBe(0)
  })

  it('answers null for text that is not base64, rather than throwing', () => {
    expect(decodeUpload('%%% this is not base64 %%%')).toBeNull()
  })

  it('keeps every byte value, so a binary file is not mangled on the way in', () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i)
    expect([...(decodeUpload(btoa(String.fromCharCode(...all))) ?? [])]).toEqual([...all])
  })
})

describe('uploadName: the title is the person words; the stored path never is', () => {
  it('keeps an ordinary name and takes its extension', () => {
    expect(uploadName('Floor plan v2.PDF')).toEqual({
      ok: true,
      title: 'Floor plan v2.PDF',
      ext: 'pdf',
    })
  })

  it('keeps a traversal-shaped name as a title, and nothing of it can reach the stored path', () => {
    expect(uploadName('../../x')).toEqual({ ok: true, title: '../../x', ext: '' })
    expect(uploadName('..\\..\\Windows\\evil.dll')).toEqual({
      ok: true,
      title: '..\\..\\Windows\\evil.dll',
      ext: 'dll',
    })
    // The extension is taken from the LAST segment only, so a dot in a folder name is not an extension.
    expect(uploadName('../etc.d/passwd')).toEqual({ ok: true, title: '../etc.d/passwd', ext: '' })
    expect(named('report.p/../../df').ext).toBe('')
  })

  it('scrubs an extension to at most eight letters and digits', () => {
    expect(named('a.tar.gz').ext).toBe('gz')
    expect(named('weird.ex$e%20').ext).toBe('exe20')
    expect(named('long.abcdefghijklmnop').ext).toBe('abcdefgh')
    expect(uploadName('.bashrc')).toEqual({ ok: true, title: '.bashrc', ext: '' })
  })

  it('takes out a NUL and other control characters, which cannot be stored in a title', () => {
    expect(uploadName(`evil${String.fromCharCode(0)}name.pdf`)).toEqual({
      ok: true,
      title: 'evilname.pdf',
      ext: 'pdf',
    })
    expect(named('tab\there\nnewline.txt').title).toBe('tabherenewline.txt')
  })

  it('takes out a right-to-left override, so a program cannot pass itself off as a PDF', () => {
    const spoof = `invoice${String.fromCharCode(0x202e)}fdp.exe`
    expect(uploadName(spoof)).toEqual({ ok: true, title: 'invoicefdp.exe', ext: 'exe' })
  })

  it('refuses a name with nothing left in it, by the same sentence as a blank one', () => {
    expect(uploadName('')).toEqual({ ok: false, reason: 'the file needs a name' })
    expect(uploadName('   ')).toEqual({ ok: false, reason: 'the file needs a name' })
    expect(uploadName(String.fromCharCode(0, 1, 0x202e))).toEqual({
      ok: false,
      reason: 'the file needs a name',
    })
  })

  it('keeps unicode names whole: accents, right-to-left scripts, combining marks and emoji', () => {
    for (const name of ['Café crème.docx', 'تقرير نهائي.pdf', 'été.txt', '📎 notes 🗂️.md']) {
      const r = uploadName(name)
      expect(r.ok && r.title).toBe(name)
    }
  })

  it('cuts a very long name at 200 whole characters, never half an emoji', () => {
    const long = `a${'😀'.repeat(400)}.pdf`
    const r = uploadName(long)
    if (!r.ok) throw new Error('refused')
    expect(Array.from(r.title)).toHaveLength(MAX_TITLE_CHARS)
    expect(loneSurrogate.test(r.title)).toBe(false)
    expect(r.ext).toBe('pdf')
    // The UTF-16 cut the gateway used to make (slice 0..200) splits the pair after an odd number of units.
    expect(loneSurrogate.test(long.slice(0, 200))).toBe(true)
  })

  it('turns half an emoji the browser sent into the replacement character, not an unstorable title', () => {
    const r = uploadName(`broken${'😀'.slice(0, 1)}.txt`)
    expect(r.ok && loneSurrogate.test(r.title)).toBe(false)
    expect(r.ok && r.title).toBe(`broken${String.fromCharCode(0xfffd)}.txt`)
  })
})

describe('sha256Hex', () => {
  it('matches the published SHA-256 of "abc"', async () => {
    expect(await sha256Hex(enc('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
  })

  it('changes when one byte changes', async () => {
    expect(await sha256Hex(enc('abc'))).not.toBe(await sha256Hex(enc('abd')))
  })
})

describe('linkTtlSeconds', () => {
  it('defaults to ten minutes, the longest allowed', () => {
    expect(linkTtlSeconds(undefined)).toBe(600)
    expect(linkTtlSeconds(null)).toBe(600)
    expect(linkTtlSeconds(Number.NaN)).toBe(600)
  })

  it('clamps a request to between one minute and ten', () => {
    expect(linkTtlSeconds(1)).toBe(60)
    expect(linkTtlSeconds(9_999)).toBe(600)
    expect(linkTtlSeconds(300.9)).toBe(300)
  })
})

describe('canReadObject: the same office AND the same project', () => {
  const object = { office: 'office-a', project: 'proj-1' }

  it('lets a member of the office and of the project read it', () => {
    expect(canReadObject(object, { office: 'office-a', projects: ['proj-1', 'proj-2'] })).toBe(true)
  })

  it('refuses a member of the office who is not on the project: being in the office is not enough', () => {
    expect(canReadObject(object, { office: 'office-a', projects: ['proj-2'] })).toBe(false)
  })

  it('refuses a member of another office, even if they are on a project with the same id', () => {
    expect(canReadObject(object, { office: 'office-b', projects: ['proj-1'] })).toBe(false)
  })

  it('refuses a person with no office, and an object with no owner, rather than sharing them', () => {
    expect(canReadObject(object, { office: null, projects: ['proj-1'] })).toBe(false)
    expect(
      canReadObject(
        { office: null, project: 'proj-1' },
        { office: 'office-a', projects: ['proj-1'] },
      ),
    ).toBe(false)
    expect(
      canReadObject(
        { office: 'office-a', project: null },
        { office: 'office-a', projects: ['proj-1'] },
      ),
    ).toBe(false)
  })
})
