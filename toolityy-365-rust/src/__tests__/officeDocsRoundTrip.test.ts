// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import DOMPurify from 'dompurify';
// @ts-expect-error -- UMD vendor bundle without .d.ts
import * as JSZipMod from '../../public/vendor/jszip.min.js';
import '../../public/modules/office-docs.js';

const w = window as any;
w.JSZip = (JSZipMod as any).default || (JSZipMod as any).JSZip;
w.DOMPurify = DOMPurify;
const io = w.t365DocxIo;
const clean = (h: string) => DOMPurify.sanitize(h, { USE_PROFILES: { html: true }, ADD_ATTR: ['contenteditable'] });

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:c="urn:c" xmlns:m="urn:m" mc:Ignorable="w14"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const blocks = {
  title: '<w:p w14:paraId="00000001"><w:pPr><w:pStyle w:val="Titre1"/><w:keepNext/></w:pPr><w:bookmarkStart w:id="0" w:name="_Toc123"/><w:r><w:t>Titre</w:t></w:r><w:bookmarkEnd w:id="0"/></w:p>',
  text: '<w:p w14:paraId="00000002" w:rsidR="00AA"><w:pPr><w:tabs><w:tab w:val="left" w:pos="900"/></w:tabs><w:spacing w:before="333"/><w:jc w:val="center"/></w:pPr><w:r w:rsidR="00BB"><w:rPr><w:rStyle w:val="Fort"/><w:spacing w:val="20"/><w:lang w:val="en-GB"/></w:rPr><w:t xml:space="preserve">Bonjour  le</w:t></w:r><w:r><w:tab/><w:t>monde</w:t></w:r><w:r><w:rPr><w:rStyle w:val="Appel"/></w:rPr><w:footnoteReference w:id="2"/></w:r><w:commentRangeStart w:id="5"/><w:r><w:t>vu</w:t></w:r><w:commentRangeEnd w:id="5"/><w:r><w:commentReference w:id="5"/></w:r></w:p>',
  chart: '<w:p><w:r><w:drawing><c:chart r:id="rId9"/></w:drawing></w:r><w:r><w:t>sous le graphique</w:t></w:r><m:oMath><m:r><m:t>x=1</m:t></m:r></m:oMath><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> DATE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>hier</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>',
  mark: '<w:bookmarkStart w:id="7" w:name="zone"/>',
  li1: '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="3"/></w:numPr></w:pPr><w:r><w:t>un</w:t></w:r></w:p>',
  li2: '<w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="3"/></w:numPr></w:pPr><w:r><w:t>deux</w:t></w:r></w:p>',
  li3: '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="3"/></w:numPr></w:pPr><w:r><w:t>trois</w:t></w:r></w:p>',
  mark2: '<w:bookmarkEnd w:id="7"/>',
  tbl: '<w:tbl><w:tblPr><w:tblStyle w:val="Grille"/><w:tblW w:w="5000" w:type="pct"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/><w:vAlign w:val="center"/></w:tcPr><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
  sect: '<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rId3"/><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:cols w:num="2"/></w:sectPr></w:pPr><w:r><w:t>fin de section</w:t></w:r></w:p>',
  sdt: '<w:sdt><w:sdtPr><w:id w:val="42"/></w:sdtPr><w:sdtContent><w:p><w:r><w:t>controle</w:t></w:r></w:p></w:sdtContent></w:sdt>',
  last: '<w:p><w:r><w:t>dernier</w:t></w:r></w:p>'
};
type Key = keyof typeof blocks;
const FINAL = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n';
const documentXml = (body: string) => `${HEAD}<w:document ${NS}><w:body>${body}${FINAL}</w:body></w:document>`;
const FULL = Object.values(blocks).join('');
const PARTS: Record<string, string> = {
  '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  '_rels/.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
  'word/_rels/document.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${[['rId1', 'styles', 'styles.xml'], ['rId2', 'numbering', 'numbering.xml'], ['rId3', 'header', 'header1.xml'], ['rId4', 'footnotes', 'footnotes.xml'], ['rId5', 'comments', 'comments.xml'], ['rId9', 'chart', 'charts/chart1.xml']].map(([i, t, p]) => `<Relationship Id="${i}" Type="${REL}/${t}" Target="${p}"/>`).join('')}</Relationships>`,
  'word/styles.xml': `<w:styles ${NS}><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Titre1"><w:name w:val="heading 1"/></w:style><w:style w:type="character" w:styleId="Fort"><w:name w:val="Strong"/><w:rPr><w:b/></w:rPr></w:style></w:styles>`,
  'word/numbering.xml': `<w:numbering ${NS}><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum><w:num w:numId="3"><w:abstractNumId w:val="1"/></w:num></w:numbering>`,
  'word/header1.xml': `<w:hdr ${NS}><w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:t>Société</w:t></w:r></w:p></w:hdr>`,
  'word/footnotes.xml': `<w:footnotes ${NS}><w:footnote w:type="separator" w:id="-1"><w:p/></w:footnote><w:footnote w:id="2"><w:p><w:r><w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> note deux</w:t></w:r></w:p></w:footnote></w:footnotes>`,
  'word/comments.xml': `<w:comments ${NS}><w:comment w:id="5" w:author="Alice" w:date="2026-01-02T03:04:05Z"><w:p><w:r><w:t>à revoir</w:t></w:r></w:p></w:comment></w:comments>`,
  'word/charts/chart1.xml': '<c/>'
};
const make = async (body: string, more: Record<string, string | null> = {}) => {
  const z = new w.JSZip();
  for (const [k, v] of Object.entries({ ...PARTS, 'word/document.xml': documentXml(body), ...more })) if (v !== null) z.file(k, v);
  return z.generateAsync({ type: 'uint8array' });
};
const toBytes = (b: Blob) => new Promise<Uint8Array>((res) => { const fr = new FileReader(); fr.onload = () => res(new Uint8Array(fr.result as ArrayBuffer)); fr.readAsArrayBuffer(b); });
async function open(bytes: Uint8Array) {
  const r = await io.readRealDocx(bytes, clean);
  const page = document.createElement('div');
  page.innerHTML = r.html;
  const save = async (state: any = {}, opts: any = {}) => {
    const out = await io.exportRealDocx('t', page, { pkg: r.pkg, state, ...opts });
    const outBytes = await toBytes(out.blob);
    const zip = await w.JSZip.loadAsync(outBytes);
    const read = async (n: string) => (zip.file(n) ? await zip.file(n).async('string') as string : '');
    return { ...out, bytes: outBytes, zip, read, xml: await read('word/document.xml') };
  };
  const find = (t: string) => Array.from(page.querySelectorAll<HTMLElement>('[data-b]')).filter((e) => e.textContent!.includes(t)).pop()!;
  const typeIn = (t: string, add: string) => {
    const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.nodeValue!.includes(t)) { n.nodeValue = n.nodeValue!.replace(t, t + add); return; }
    throw new Error(`absent: ${t}`);
  };
  return { ...r, page, save, find, typeIn };
}
const except = (...keys: Key[]) => Object.entries(blocks).filter(([k]) => !keys.includes(k as Key)).map(([, v]) => v);

describe('opened .docx saved again', () => {
  it('gives back the same file when nothing was edited', async () => {
    const bytes = await make(FULL);
    const d = await open(bytes);
    expect(d.warnings).toEqual([]);
    const s = await d.save();
    expect(s.changed).toBe(false);
    expect(Array.from(s.bytes)).toEqual(Array.from(bytes));
  });

  it('writes again only the edited paragraph, with its properties and placeholders', async () => {
    const d = await open(await make(FULL));
    d.typeIn('monde', ' entier');
    const s = await d.save();
    except('text').forEach((b) => expect(s.xml).toContain(b));
    expect(s.xml.startsWith(`${HEAD}<w:document ${NS}><w:body>`)).toBe(true);
    const p = s.xml.match(/<w:p w14:paraId="00000002"[\s\S]*?<\/w:p>/)![0];
    expect(p).toBe(blocks.text.replace(' w:rsidR="00BB"', '').replace('monde</w:t>', 'monde entier</w:t>').replace(/<w:t>/g, '<w:t xml:space="preserve">'));
    for (const n of Object.keys(PARTS)) expect(await s.read(n), n).toBe(PARTS[n]);
  });

  it('keeps a chart, an equation and a field in an edited paragraph', async () => {
    const d = await open(await make(FULL));
    d.typeIn('sous le graphique', ' !');
    const s = await d.save();
    expect(s.xml).toContain(blocks.chart.replace('<w:t>sous le graphique', '<w:t xml:space="preserve">sous le graphique !'));
  });

  it('changes only what the user changed in the format', async () => {
    const d = await open(await make(FULL));
    const p = d.find('Bonjour');
    p.style.textAlign = 'right';
    const span = p.querySelector('[data-f]')!;
    span.innerHTML = `<i>${span.innerHTML}</i>`;
    const s = await d.save();
    expect(s.xml).toContain('<w:rPr><w:rStyle w:val="Fort"/><w:i/><w:spacing w:val="20"/><w:lang w:val="en-GB"/></w:rPr>');
    expect(s.xml).toContain('<w:spacing w:before="333"/><w:jc w:val="right"/></w:pPr>');
  });

  it('handles split, copied, deleted and moved blocks', async () => {
    const d = await open(await make(FULL));
    const p = d.find('Bonjour');
    const copy = p.cloneNode(true) as HTMLElement;
    p.after(copy); // same identifiers twice
    const li = d.find('trois');
    const half = li.cloneNode(false) as HTMLElement;
    half.textContent = 'quatre';
    li.after(half);
    d.find('controle').remove();
    d.page.prepend(d.find('dernier'));
    const s = await d.save();
    expect(s.xml).toContain(blocks.text);
    expect(s.xml.match(/w14:paraId="00000002"/g)).toHaveLength(1);
    expect(s.xml.match(/<w:commentReference /g)).toHaveLength(1);
    // The copied note has its own number.
    expect(s.xml).toContain('<w:footnoteReference w:id="3"/>');
    expect(await s.read('word/footnotes.xml')).toMatch(/w:id="3">.*note deux/);
    expect(s.xml).toContain(`${blocks.li3}${blocks.mark2}<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="3"/></w:numPr></w:pPr><w:r><w:t xml:space="preserve">quatre`);
    expect(s.xml).not.toContain('<w:sdt>');
    expect(s.xml.indexOf('dernier')).toBeLessThan(s.xml.indexOf('Titre<'));
    expect(s.xml).toContain(blocks.mark);
  });

  it('writes only the edited cell of a table, and accepts a deleted row', async () => {
    const d = await open(await make(FULL));
    (d.page.querySelectorAll('td')[1].querySelector('[data-b]')!).textContent = 'Bis';
    const s = await d.save();
    expect(s.xml).toContain(blocks.tbl.replace('<w:t>B', '<w:t xml:space="preserve">Bis'));
    const two = blocks.tbl.replace('</w:tbl>', '<w:tr><w:tc><w:p><w:r><w:t>C</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>D</w:t></w:r></w:p></w:tc></w:tr></w:tbl>');
    const e = await open(await make(two + blocks.last));
    e.page.querySelector('table')!.rows[1].remove();
    expect((await e.save()).xml).toContain(blocks.tbl);
  });

  it('keeps sections, numbering and the content control around edited blocks', async () => {
    const d = await open(await make(FULL));
    d.typeIn('fin de section', '.');
    d.typeIn('deux', ' bis');
    d.typeIn('controle', ' ok');
    const s = await d.save();
    expect(s.xml).toContain(blocks.sect.replace('<w:t>fin de section', '<w:t xml:space="preserve">fin de section.'));
    expect(s.xml).toContain(blocks.li2.replace('<w:t>deux', '<w:t xml:space="preserve">deux bis'));
    expect(s.xml).toContain(blocks.sdt.replace('<w:t>controle', '<w:t xml:space="preserve">controle ok'));
    except('sect', 'li2', 'sdt').forEach((b) => expect(s.xml).toContain(b));
  });

  it('adds lists, links and images to the existing package', async () => {
    const d = await open(await make(FULL));
    const extra = document.createElement('div');
    extra.innerHTML = '<ul><li>puce</li></ul><p><a href="https://a.fr/">lien</a><img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="></p><h2>Sous-titre</h2>';
    d.page.append(...Array.from(extra.childNodes));
    const s = await d.save();
    expect(s.xml).toContain(FULL);
    expect(s.xml).toContain('<w:numId w:val="4"/>');
    const num = await s.read('word/numbering.xml');
    expect(num).toMatch(/w:abstractNumId="1".*w:abstractNumId="2".*<w:num w:numId="3">.*<w:num w:numId="4">/);
    const rels = await s.read('word/_rels/document.xml.rels');
    for (const id of s.xml.match(/rTy\d+/g)!) expect(rels).toContain(`Id="${id}"`);
    expect(await s.read('[Content_Types].xml')).toContain('Extension="png"');
    expect(await s.read('word/styles.xml')).toContain('w:styleId="Heading2"');
    // Opened and saved a second time, nothing moves.
    const again = await (await open(s.bytes)).save();
    expect(again.xml).toBe(s.xml);
  });

  it('never leaves half a field or half a range', async () => {
    const f = (t: string) => `<w:r><w:fldChar w:fldCharType="${t}"/></w:r>`;
    const d = await open(await make(`<w:p>${f('begin')}<w:r><w:instrText> INDEX </w:instrText></w:r>${f('separate')}<w:r><w:t>debut</w:t></w:r></w:p><w:p><w:bookmarkStart w:id="1" w:name="a"/><w:r><w:t>milieu</w:t></w:r></w:p><w:p><w:r><w:t>bout</w:t></w:r><w:bookmarkEnd w:id="1"/>${f('end')}</w:p>`));
    d.find('bout').remove();
    const s = await d.save();
    expect(s.xml).toContain('debut');
    expect(s.xml).not.toMatch(/fldChar|instrText|bookmark/);
  });

  it('never takes XML from the page', async () => {
    const d = await open(await make(blocks.last));
    d.page.insertAdjacentHTML('beforeend', '<p><span data-k="faux" class="od-chip">&lt;w:evil/&gt;</span><ins data-tc="ins" data-a="&quot;/&gt;&lt;w:x" data-d="&quot;" data-i="1">z</ins></p>');
    const s = await d.save();
    expect(s.xml).not.toContain('<w:evil');
    expect(s.xml).toContain('w:author="&quot;/&gt;&lt;w:x">');
  });

  it('keeps macros and the type of the file, and removes a broken signature', async () => {
    const types = PARTS['[Content_Types].xml'].replace('application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml', 'application/vnd.ms-word.document.macroEnabled.main+xml').replace('</Types>', '<Override PartName="/_xmlsignatures/sig1.xml" ContentType="application/x"/></Types>');
    const rels = PARTS['_rels/.rels'].replace('</Relationships>', '<Relationship Id="s" Type="http://schemas.openxmlformats.org/package/2006/relationships/digital-signature/origin" Target="_xmlsignatures/origin.sigs"/></Relationships>');
    const d = await open(await make(blocks.last, { '[Content_Types].xml': types, '_rels/.rels': rels, 'word/vbaProject.bin': 'VBA', '_xmlsignatures/sig1.xml': '<s/>', '_xmlsignatures/origin.sigs': '' }));
    expect(d.warnings.join()).toContain('signature');
    expect((await d.save()).zip.file('_xmlsignatures/sig1.xml')).toBeTruthy();
    d.typeIn('dernier', '!');
    const s = await d.save();
    expect(s.ext).toBe('docm');
    expect(await s.read('word/vbaProject.bin')).toBe('VBA');
    expect(s.zip.file('_xmlsignatures/sig1.xml')).toBeNull();
    expect(await s.read('_rels/.rels')).toBe(PARTS['_rels/.rels']);
    expect(await s.read('[Content_Types].xml')).toContain('macroEnabled.main+xml');
    expect(await s.read('[Content_Types].xml')).not.toContain('_xmlsignatures');
  });
});

describe('review of an opened .docx', () => {
  const TC = '<w:p><w:r><w:t>garde</w:t></w:r><w:ins w:id="1" w:author="Bob" w:date="2026-01-01T00:00:00Z"><w:r><w:t>ajout</w:t></w:r></w:ins><w:del w:id="2" w:author="Bob"><w:r><w:rPr><w:b/></w:rPr><w:delText>retrait</w:delText></w:r></w:del></w:p>';
  it('shows, accepts and rejects tracked changes', async () => {
    const d = await open(await make(TC + blocks.last));
    expect(d.page.querySelector('ins')!.getAttribute('data-a')).toBe('Bob');
    expect(d.page.querySelector('del')!.textContent).toBe('retrait');
    io.settleAll(d.page, true);
    const s = await d.save();
    expect(s.xml).toContain('garde');
    expect(s.xml).toContain('ajout');
    expect(s.xml).not.toMatch(/<w:ins|<w:del|retrait/);
    expect(s.xml).toContain(blocks.last);
    const e = await open(await make(TC));
    io.settleAll(e.page, false);
    const r = await e.save();
    expect(r.xml).toContain('<w:rPr><w:b/></w:rPr><w:t xml:space="preserve">retrait');
    expect(r.xml).not.toMatch(/<w:ins|<w:del|ajout/);
  });

  it('records typing and deleting as real revisions', async () => {
    const d = await open(await make(TC + blocks.last));
    const t = d.find('dernier').querySelector('[data-f]')?.firstChild || d.find('dernier').firstChild!;
    const at = (a: number, b: number) => { const r = document.createRange(); r.setStart(t, a); r.setEnd(t, b); return r; };
    io.trackDelete(d.page, at(4, 7), 'Moi');
    const c = io.trackInsert(at(4, 4), 'X', 'Moi');
    const r = document.createRange(); r.setStart(c.node, c.offset);
    io.trackInsert(r, 'Y', 'Moi');
    const s = await d.save();
    expect(s.xml).toContain(TC);
    expect(s.xml).toMatch(/dern<\/w:t><\/w:r><w:ins [^>]*w:author="Moi"[^>]*><w:r><w:t xml:space="preserve">XY<\/w:t><\/w:r><\/w:ins><w:del [^>]*><w:r><w:delText xml:space="preserve">ier<\/w:delText>/);
  });

  it('merges paragraphs when a deleted paragraph mark is accepted', async () => {
    const d = await open(await make('<w:p><w:pPr><w:rPr><w:del w:id="1" w:author="B"/></w:rPr></w:pPr><w:r><w:t>un</w:t></w:r></w:p><w:p><w:r><w:t>deux</w:t></w:r></w:p>'));
    io.settleAll(d.page, true);
    expect(d.page.querySelectorAll('p')).toHaveLength(1);
    const s = await d.save();
    expect(s.xml).toMatch(/<w:p><w:r><w:t[^>]*>un<\/w:t><\/w:r><w:r><w:t[^>]*>deux/);
  });

  it('accepts or rejects changes of formatting', async () => {
    const x = '<w:p><w:r><w:rPr><w:b/><w:rPrChange w:id="1" w:author="B"><w:rPr><w:i/></w:rPr></w:rPrChange></w:rPr><w:t>f</w:t></w:r></w:p>';
    expect((await (await open(await make(x))).save({ fmt: 'accept' })).xml).toContain('<w:rPr><w:b/></w:rPr>');
    expect((await (await open(await make(x))).save({ fmt: 'reject' })).xml).toContain('<w:rPr><w:i/></w:rPr>');
  });

  it('reads, adds, answers and deletes comments', async () => {
    const d = await open(await make(FULL));
    expect(d.pkg.comments[0]).toMatchObject({ id: '5', author: 'Alice', text: 'à revoir' });
    const p = d.find('dernier');
    p.insertAdjacentHTML('afterbegin', '<span data-cs="6"></span>');
    p.insertAdjacentHTML('beforeend', '<span data-ce="6"></span><sup data-cr="6">💬</sup><span data-cs="7"></span><span data-ce="7"></span><sup data-cr="7">💬</sup>');
    const add = [{ id: '6', author: 'Moi', date: '2026-02-02T00:00:00Z', text: 'ligne 1\nligne <2>', parent: null }, { id: '7', author: 'Moi', date: '2026-02-02T00:00:00Z', text: 'réponse', parent: '6' }];
    const s = await d.save({ comments: add });
    const again = await open(s.bytes);
    expect(again.pkg.comments.map((c: any) => [c.id, c.text, c.parent])).toEqual([['5', 'à revoir', null], ['6', 'ligne 1\nligne <2>', null], ['7', 'réponse', '6']]);
    expect(s.xml).toContain(blocks.text);
    d.page.querySelectorAll('[data-cs="5"],[data-ce="5"],[data-cr="5"]').forEach((x: Element) => x.remove());
    const del = await d.save({ comments: add, deleted: ['5'] });
    expect(await del.read('word/comments.xml')).not.toContain('à revoir');
    expect(del.xml).not.toMatch(/comment\w+ w:id="5"/);
  });

  it('edits and adds footnotes, header and orientation', async () => {
    const d = await open(await make(FULL));
    const note = await d.pkg.container('f2');
    const head = await d.pkg.container('h0');
    expect(head.html).toContain('Société');
    d.find('dernier').insertAdjacentHTML('beforeend', '<sup data-fn="f3">2</sup>');
    const s = await d.save({ notes: { f2: note.html.replace('note deux', 'note 2'), f3: '<p>nouvelle</p>' }, parts: { h0: head.html.replace('Société', 'Société SA <span data-pg="PAGE">#</span>') }, footer: '<p>bas</p>', orient: 'landscape' });
    const notes = await s.read('word/footnotes.xml');
    expect(notes).toContain('<w:r><w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> note 2</w:t></w:r>');
    expect(notes).toMatch(/<w:footnote w:id="3"><w:p><w:r>.*<w:footnoteRef\/>.*nouvelle/);
    expect(s.xml).toContain('<w:footnoteReference w:id="3"/>');
    const h = await s.read('word/header1.xml');
    expect(h).toContain('<w:pPr><w:jc w:val="right"/></w:pPr>');
    expect(h).toContain('<w:fldSimple w:instr=" PAGE ">');
    expect(s.xml).toMatch(/<w:sectPr><w:footerReference w:type="default" r:id="rTy\d+"\/><w:headerReference/);
    expect(s.xml).toContain('<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/></w:sectPr></w:body>');
    const again = await open(s.bytes);
    expect(again.pkg.hf.map((x: any) => x.kind)).toEqual(['footer', 'header']);
  });

  it('writes a real table of contents', async () => {
    const d = await open(await make(FULL));
    d.page.insertAdjacentHTML('afterbegin', '<div data-toc="1" contenteditable="false"></div>');
    d.page.insertAdjacentHTML('beforeend', '<h2>Suite</h2>');
    const s = await d.save();
    expect(s.xml).toContain('TOC \\o "1-3"');
    expect(s.xml).toContain('<w:hyperlink w:anchor="_Toc123"');
    expect(s.xml).toContain(blocks.title);
    const name = s.xml.match(/w:anchor="(_Toc9\d+)"/)![1];
    expect(s.xml).toContain(`w:name="${name}"`);
    const again = await open(s.bytes);
    expect(again.page.querySelector('.od-toc')!.textContent).toContain('Suite');
    expect((await again.save()).changed).toBe(false);
  });
});

describe('mail merge', () => {
  it('reads .csv and .xlsx data', async () => {
    expect(io.toRecords(io.parseCsv('\ufeffNom;"Ville ; code"\r\n"Du ""Pont""";Paris\r\n\r\nLéa;"A\nB"\r\n'))).toEqual({
      fields: ['Nom', 'Ville ; code'], records: [{ Nom: 'Du "Pont"', 'Ville ; code': 'Paris' }, { Nom: 'Léa', 'Ville ; code': 'A\nB' }]
    });
    const z = new w.JSZip();
    z.file('xl/workbook.xml', '<workbook xmlns:r="r"><sheets><sheet name="a" r:id="q"/></sheets></workbook>');
    z.file('xl/_rels/workbook.xml.rels', '<R><Relationship Id="q" Target="worksheets/s.xml"/></R>');
    z.file('xl/sharedStrings.xml', '<sst><si><t>Nom</t></si></sst>');
    z.file('xl/styles.xml', '<s><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></s>');
    z.file('xl/worksheets/s.xml', '<ws><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>Date</t></is></c></row><row><c r="A2"><v>1.5</v></c><c r="C2" s="1"><v>46023</v></c></row></sheetData></ws>');
    expect(await io.parseXlsx(await z.generateAsync({ type: 'uint8array' }))).toEqual([['Nom', '', 'Date'], ['1,5', '', '01/01/2026']]);
  });

  it('makes one document with a page per record', async () => {
    const d = await open(await make(`<w:p><w:r><w:t>Bonjour {{Nom}} {{Inconnu}}</w:t></w:r></w:p>${blocks.text}${blocks.sdt}`));
    const unknown = new Set<string>();
    const roots = ['Léa', 'A & B'].map((Nom) => io.fillFields(d.page, { Nom }, unknown));
    expect([...unknown]).toEqual(['Inconnu']);
    const s = await d.save({}, { roots });
    expect(s.xml).toContain('Bonjour Léa');
    expect(s.xml).toContain('Bonjour A &amp; B');
    expect(s.xml.match(/w:type="page"/g)).toHaveLength(1);
    expect(s.xml.match(/w14:paraId="00000002"/g)).toHaveLength(1);
    expect(s.xml.match(/<w:sectPr/g)).toHaveLength(1);
  });
});
