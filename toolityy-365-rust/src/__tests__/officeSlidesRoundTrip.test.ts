// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error -- UMD vendor bundle without .d.ts
import * as JSZipMod from '../../public/vendor/jszip.min.js';
import '../../public/modules/office-slides.js';

const w = window as any;
w.JSZip = (JSZipMod as any).default || (JSZipMod as any).JSZip;
const io = w.t365PptxIo;
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const ctx = new Proxy({}, { get: (_t, k) => (k === 'measureText' ? () => ({ width: 1 }) : () => ({ addColorStop: () => {} })), set: () => true });
HTMLCanvasElement.prototype.getContext = (() => ctx) as any;
Object.defineProperty(HTMLImageElement.prototype, 'src', { configurable: true, set() { setTimeout(() => this.onload?.()); } });

const toBytes = (b: Blob) => new Promise<Uint8Array>((res) => {
  const fr = new FileReader();
  fr.onload = () => res(new Uint8Array(fr.result as ArrayBuffer));
  fr.readAsArrayBuffer(b);
});
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n';
const O = 'http://schemas.openxmlformats.org/';
const NS = `xmlns:a="${O}drawingml/2006/main" xmlns:r="${O}officeDocument/2006/relationships" xmlns:p="${O}presentationml/2006/main"`;
const rels = (list: string[][]) => `${HEAD}<Relationships xmlns="${O}package/2006/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${type.includes('/') ? type : `${O}officeDocument/2006/relationships/${type}`}" Target="${target}"/>`).join('')}</Relationships>`;
const xfrm = (x: number, y: number, cx: number, cy: number, p = 'a') => `<${p}:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></${p}:xfrm>`;
const sp = (id: number, name: string, paras: string, extra = '') => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(1000000, 1000000, 4000000, 1000000)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${extra}</p:spPr><p:txBody><a:bodyPr/><a:lstStyle/>${paras}</p:txBody></p:sp>`;
const slide = (shapes: string, tail = '') => `${HEAD}<p:sld ${NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>${tail}</p:sld>`;
const RICH = '<a:p><a:pPr marL="342900" indent="-342900"><a:buChar char="•"/></a:pPr><a:r><a:rPr lang="fr-FR" sz="2000"/><a:t>Prix </a:t></a:r><a:r><a:rPr lang="fr-FR" sz="3200" b="1"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:rPr><a:t>élevé</a:t></a:r></a:p><a:p><a:r><a:rPr lang="fr-FR" sz="2000" i="1"/><a:t>Fin</a:t></a:r></a:p>';
const effect = (sid: number, n: number) => `<p:par><p:cTn id="${n}" fill="hold"><p:stCondLst><p:cond delay="indefinite"/></p:stCondLst><p:childTnLst><p:par><p:cTn id="${n + 1}" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst><p:par><p:cTn id="${n + 2}" presetID="26" presetClass="emph" presetSubtype="0" fill="hold" nodeType="clickEffect"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst><p:animScale><p:cBhvr><p:cTn id="${n + 3}" dur="250"/><p:tgtEl><p:spTgt spid="${sid}"/></p:tgtEl></p:cBhvr><p:by x="105000" y="105000"/></p:animScale></p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par>`;
const TIMING = `<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>${effect(2, 3)}${effect(3, 7)}</p:childTnLst></p:cTn></p:seq></p:childTnLst></p:cTn></p:par></p:tnLst><p:bldLst><p:bldP spid="2" grpId="0"/></p:bldLst></p:timing>`;
const TRANSITION = `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main" Requires="p14"><p:transition spd="slow" p14:dur="2000"><p14:vortex dir="r"/></p:transition></mc:Choice><mc:Fallback><p:transition spd="slow"><p:fade/></p:transition></mc:Fallback></mc:AlternateContent>`;

// Three slides, 4:3, with a chart, a group, SmartArt, a video, a table, comments, sections, a custom show and notes.
async function sample(signed = false) {
  const z = new w.JSZip();
  const ct = (p: string, t: string) => `<Override PartName="/${p}" ContentType="application/vnd.openxmlformats-officedocument.${t}+xml"/>`;
  z.file('[Content_Types].xml', `${HEAD}<Types xmlns="${O}package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="xlsx" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"/><Default Extension="mp4" ContentType="video/mp4"/>${ct('ppt/presentation.xml', 'presentationml.presentation.main')}${[1, 2, 3].map((n) => ct(`ppt/slides/slide${n}.xml`, 'presentationml.slide')).join('')}${ct('ppt/slideLayouts/slideLayout1.xml', 'presentationml.slideLayout')}${ct('ppt/slideMasters/slideMaster1.xml', 'presentationml.slideMaster')}${ct('ppt/theme/theme1.xml', 'theme')}${ct('ppt/theme/theme2.xml', 'theme')}${ct('ppt/notesMasters/notesMaster1.xml', 'presentationml.notesMaster')}${ct('ppt/notesSlides/notesSlide1.xml', 'presentationml.notesSlide')}${ct('ppt/charts/chart1.xml', 'drawingml.chart')}${ct('ppt/comments/comment1.xml', 'presentationml.comments')}${ct('docProps/app.xml', 'extended-properties')}${ct('ppt/viewProps.xml', 'presentationml.viewProps')}</Types>`);
  z.file('_rels/.rels', rels([['rId1', 'officeDocument', 'ppt/presentation.xml'], ['rId2', 'extended-properties', 'docProps/app.xml'], ...(signed ? [['rId3', `${O}package/2006/relationships/digital-signature/origin`, '_xmlsignatures/origin.sigs']] : [])]));
  if (signed) z.file('_xmlsignatures/origin.sigs', '');
  z.file('docProps/app.xml', `${HEAD}<Properties xmlns="${O}officeDocument/2006/extended-properties" xmlns:vt="${O}officeDocument/2006/docPropsVTypes"><Slides>3</Slides><Notes>1</Notes><HeadingPairs><vt:vector size="4" baseType="variant"><vt:variant><vt:lpstr>Thème</vt:lpstr></vt:variant><vt:variant><vt:i4>1</vt:i4></vt:variant><vt:variant><vt:lpstr>Titres</vt:lpstr></vt:variant><vt:variant><vt:i4>3</vt:i4></vt:variant></vt:vector></HeadingPairs><TitlesOfParts><vt:vector size="4" baseType="lpstr"><vt:lpstr>Office</vt:lpstr><vt:lpstr>A</vt:lpstr><vt:lpstr>B</vt:lpstr><vt:lpstr>C</vt:lpstr></vt:vector></TitlesOfParts></Properties>`);
  z.file('ppt/presentation.xml', `${HEAD}<p:presentation ${NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:notesMasterIdLst><p:notesMasterId r:id="rId5"/></p:notesMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/><p:sldId id="258" r:id="rId4"/></p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/><p:custShowLst><p:custShow name="Court" id="0"><p:sldLst><p:sld r:id="rId2"/><p:sld r:id="rId3"/></p:sldLst></p:custShow></p:custShowLst><p:extLst><p:ext uri="{521415D9-36F7-43E2-AB2F-B90AF26B5E84}"><p14:sectionLst xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main"><p14:section name="Un" id="{A}"><p14:sldIdLst><p14:sldId id="256"/></p14:sldIdLst></p14:section><p14:section name="Deux" id="{B}"><p14:sldIdLst><p14:sldId id="257"/><p14:sldId id="258"/></p14:sldIdLst></p14:section></p14:sectionLst></p:ext></p:extLst></p:presentation>`);
  z.file('ppt/_rels/presentation.xml.rels', rels([['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'], ['rId2', 'slide', 'slides/slide1.xml'], ['rId3', 'slide', 'slides/slide2.xml'], ['rId4', 'slide', 'slides/slide3.xml'], ['rId5', 'notesMaster', 'notesMasters/notesMaster1.xml'], ['rId6', 'viewProps', 'viewProps.xml']]));
  z.file('ppt/viewProps.xml', `${HEAD}<p:viewPr ${NS}><p:outlineViewPr><p:cViewPr/><p:sldLst><p:sld r:id="rId1" collapse="1"/></p:sldLst></p:outlineViewPr></p:viewPr>`);
  z.file('ppt/_rels/viewProps.xml.rels', rels([['rId1', 'slide', 'slides/slide2.xml']]));
  const theme = `${HEAD}<a:theme xmlns:a="${O}drawingml/2006/main" name="Office"><a:themeElements><a:clrScheme name="x"><a:dk1><a:srgbClr val="111111"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:accent1><a:srgbClr val="4472C4"/></a:accent1></a:clrScheme></a:themeElements></a:theme>`;
  z.file('ppt/theme/theme1.xml', theme);
  z.file('ppt/theme/theme2.xml', theme);
  z.file('ppt/slideMasters/slideMaster1.xml', `${HEAD}<p:sldMaster ${NS}><p:cSld><p:spTree><p:pic><p:nvPicPr><p:cNvPr id="2" name="Logo"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId3"/></p:blipFill><p:spPr>${xfrm(0, 0, 500000, 500000)}</p:spPr></p:pic></p:spTree></p:cSld><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`);
  z.file('ppt/slideMasters/_rels/slideMaster1.xml.rels', rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'theme', '../theme/theme1.xml'], ['rId3', 'image', '../media/image1.png']]));
  z.file('ppt/slideLayouts/slideLayout1.xml', `${HEAD}<p:sldLayout ${NS}><p:cSld><p:spTree/></p:cSld></p:sldLayout>`);
  z.file('ppt/slideLayouts/_rels/slideLayout1.xml.rels', rels([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']]));
  z.file('ppt/notesMasters/notesMaster1.xml', `${HEAD}<p:notesMaster ${NS}><p:cSld><p:spTree/></p:cSld></p:notesMaster>`);
  z.file('ppt/notesMasters/_rels/notesMaster1.xml.rels', rels([['rId1', 'theme', '../theme/theme2.xml']]));
  z.file('ppt/media/image1.png', PNG, { base64: true });
  z.file('ppt/media/media1.mp4', 'video');
  z.file('ppt/embeddings/book1.xlsx', 'xlsx');

  z.file('ppt/slides/slide1.xml', slide(sp(2, 'Titre', RICH) + sp(3, 'Autre', '<a:p><a:r><a:t>Lien</a:t></a:r></a:p>', '<a:solidFill><a:schemeClr val="accent1"/></a:solidFill>').replace('name="Autre"/>', 'name="Autre"><a:hlinkClick r:id="rId4" action="ppaction://hlinksldjump"/></p:cNvPr>')
    + `<p:pic><p:nvPicPr><p:cNvPr id="4" name="Film"/><p:cNvPicPr/><p:nvPr><a:videoFile r:link="rId5"/></p:nvPr></p:nvPicPr><p:blipFill><a:blip r:embed="rId3"/></p:blipFill><p:spPr>${xfrm(0, 0, 900000, 900000)}</p:spPr></p:pic>`, TRANSITION + TIMING));
  z.file('ppt/slides/_rels/slide1.xml.rels', rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'notesSlide', '../notesSlides/notesSlide1.xml'], ['rId3', 'image', '../media/image1.png'], ['rId4', 'slide', 'slide2.xml'], ['rId5', 'video', '../media/media1.mp4'], ['rId6', 'comments', '../comments/comment1.xml']]));
  z.file('ppt/comments/comment1.xml', `${HEAD}<p:cmLst ${NS}/>`);
  z.file('ppt/notesSlides/notesSlide1.xml', `${HEAD}<p:notes ${NS}><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="3" name="n"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:p><a:r><a:rPr b="1"/><a:t>Note A</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`);
  z.file('ppt/notesSlides/_rels/notesSlide1.xml.rels', rels([['rId1', 'notesMaster', '../notesMasters/notesMaster1.xml'], ['rId2', 'slide', '../slides/slide1.xml']]));

  z.file('ppt/slides/slide2.xml', slide(`<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="2" name="Graph"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>${xfrm(914400, 685800, 4572000, 3429000, 'p')}<a:graphic><a:graphicData uri="${O}drawingml/2006/chart"><c:chart xmlns:c="${O}drawingml/2006/chart" r:id="rId2"/></a:graphicData></a:graphic></p:graphicFrame>`
    + `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="5" name="G"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2000000" cy="2000000"/><a:chOff x="0" y="0"/><a:chExt cx="8000000" cy="4000000"/></a:xfrm></p:grpSpPr>${sp(6, 'Dedans', '<a:p><a:r><a:rPr b="1"/><a:t>Interne</a:t></a:r></a:p>')}</p:grpSp>`));
  z.file('ppt/slides/_rels/slide2.xml.rels', rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'chart', '../charts/chart1.xml']]));
  const pts = (v: any[]) => v.map((x, i) => `<c:pt idx="${i}"><c:v>${x}</c:v></c:pt>`).join('');
  z.file('ppt/charts/chart1.xml', `${HEAD}<c:chartSpace xmlns:c="${O}drawingml/2006/chart" xmlns:a="${O}drawingml/2006/main" xmlns:r="${O}officeDocument/2006/relationships"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:ser><c:idx val="0"/><c:tx><c:strRef><c:strCache>${pts(['Ventes'])}</c:strCache></c:strRef></c:tx><c:cat><c:strRef><c:strCache>${pts(['T1', 'T2'])}</c:strCache></c:strRef></c:cat><c:val><c:numRef><c:numCache>${pts([3, 7.5])}</c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart><c:externalData r:id="rId1"/></c:chartSpace>`);
  z.file('ppt/charts/_rels/chart1.xml.rels', rels([['rId1', 'package', '../embeddings/book1.xlsx']]));

  z.file('ppt/slides/slide3.xml', slide(`<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="2" name="T"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>${xfrm(914400, 685800, 4572000, 740000, 'p')}<a:graphic><a:graphicData uri="${O}drawingml/2006/table"><a:tbl><a:tblPr firstRow="1"/><a:tblGrid><a:gridCol w="100"/><a:gridCol w="300"/></a:tblGrid><a:tr h="370000"><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:rPr b="1"/><a:t>A1</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>B1</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`));
  z.file('ppt/slides/_rels/slide3.xml.rels', rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml']]));
  return z.generateAsync({ type: 'uint8array' }) as Promise<Uint8Array>;
}

async function save(deck: any) {
  const res = await io.buildPptx(deck);
  const bytes = await toBytes(res.blob);
  const zip = await w.JSZip.loadAsync(bytes);
  const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
  const read = (n: string) => zip.file(n).async('string') as Promise<string>;
  const types = await read('[Content_Types].xml');
  for (const m of types.matchAll(/PartName="\/([^"]+)"/g)) expect(names, `type of ${m[1]}`).toContain(m[1]);
  for (const n of names) {
    if (!/\.(xml|rels)$/.test(n)) continue;
    const xml = await read(n);
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    expect(doc.getElementsByTagName('parsererror').length, n).toBe(0);
    if (n.endsWith('.rels')) {
      for (const r of Array.from(doc.getElementsByTagName('Relationship'))) {
        const target = new URL(r.getAttribute('Target')!, `http://x/${n.replace(/_rels\/[^/]+$/, '')}`).pathname.slice(1);
        expect(names, `${n} -> ${target}`).toContain(target);
      }
    } else if (n.startsWith('ppt/')) {
      expect(types).toContain(`PartName="/${n}"`);
      // Every relationship used in the part is declared.
      const list = zip.file(n.replace(/([^/]+)$/, '_rels/$1.rels'));
      const known = list ? await list.async('string') : '';
      for (const e of Array.from(doc.getElementsByTagName('*'))) for (const a of Array.from(e.attributes)) if (/relationships$/.test(a.namespaceURI || '')) expect(known, `${n} ${a.value}`).toContain(`Id="${a.value}"`);
    }
    if (/slides\/slide\d+\.xml$/.test(n)) {
      const ids = Array.from(doc.getElementsByTagNameNS('*', 'cNvPr')).map((e) => e.getAttribute('id'));
      expect(new Set(ids).size, `ids of ${n}`).toBe(ids.length);
      for (const e of Array.from(doc.getElementsByTagNameNS('*', 'spTgt'))) expect(ids).toContain(e.getAttribute('spid'));
    }
  }
  return { ...res, bytes, zip, names, read, again: () => io.readRealPptx(bytes) };
}
const open = async (signed = false) => {
  const bytes = await sample(signed);
  const zip = await w.JSZip.loadAsync(bytes);
  const r = await io.readRealPptx(bytes);
  // Same as a deck restored from a draft.
  return { bytes, deck: JSON.parse(JSON.stringify(r.deck)), warnings: r.warnings, was: (n: string) => zip.file(n).async('string') as Promise<string>, names: Object.keys(zip.files).filter((n) => !zip.files[n].dir) };
};
const only = async (o: any, s: any, ...changed: string[]) => {
  for (const n of o.names) if (!changed.includes(n)) expect(await s.read(n), n).toBe(await o.was(n));
};

describe('Opened .pptx', () => {
  it('shows everything and gives back the same file when nothing changed', async () => {
    const o = await open();
    expect(o.warnings).toEqual([]);
    expect(o.deck.ratio).toBeCloseTo(4 / 3);
    expect(o.deck.slides[0].items.map((i: any) => i.label || i.type)).toEqual(['text', 'text', 'Vidéo']);
    expect(o.deck.slides[0].back.map((i: any) => i.type)).toEqual(['shape', 'image']);
    expect(o.deck.slides[0].items[0].text).toBe('• Prix élevé\nFin');
    expect(o.deck.slides[0]).toMatchObject({ complex: true, transition: { type: 'other', dur: 2000 } });
    expect(o.deck.slides[1].items[0]).toMatchObject({ type: 'chart', chart: { kind: 'bar', cats: ['T1', 'T2'], series: [{ name: 'Ventes', vals: [3, 7.5] }] } });
    expect(o.deck.slides[1].items[1]).toMatchObject({ kind: 'group', children: [{ type: 'text', text: 'Interne' }] });
    const s = await save(o.deck);
    expect(s.changed).toBe(false);
    expect(Array.from(s.bytes)).toEqual(Array.from(o.bytes));
  });

  it('changes only the edited words and keeps the other styles', async () => {
    const o = await open();
    o.deck.slides[0].items[0].text = '• Prix très élevé\nAjout\nFin';
    o.deck.slides[0].notes = 'Note B';
    const s = await save(o.deck);
    await only(o, s, 'ppt/slides/slide1.xml', 'ppt/notesSlides/notesSlide1.xml');
    const xml = await s.read('ppt/slides/slide1.xml');
    expect(xml).toContain('<a:rPr lang="fr-FR" sz="2000"/><a:t>Prix très </a:t>');
    expect(xml).toContain('<a:srgbClr val="FF0000"/></a:solidFill></a:rPr><a:t>élevé</a:t>');
    expect(xml).toContain('<a:rPr lang="fr-FR" sz="2000" i="1"/><a:t>Fin</a:t>');
    expect(xml).toContain('vortex');
    expect(xml).toContain('spid="2"');
    expect(await s.read('ppt/notesSlides/notesSlide1.xml')).toContain('<a:rPr b="1"/><a:t>Note B</a:t>');
    expect((await s.again()).deck.slides[0].items[0].text).toBe('• Prix très élevé\nAjout\nFin');
  });

  it('changes position, style, table cells, texts in groups and images', async () => {
    const o = await open();
    Object.assign(o.deck.slides[0].items[0], { x: 0.5, size: o.deck.slides[0].items[0].size * 2, bold: true, color: '#00ff00', align: 'center' });
    o.deck.slides[1].items[1].children[0].text = 'Modifié';
    o.deck.slides[1].items[0].w = 0.25;
    o.deck.slides[2].items[0].table.rows[0].cells[0].t = 'Neuf';
    o.deck.slides[2].items.push({ id: 'i', type: 'image', x: 0, y: 0, w: 0.2, h: 0.2, src: `data:image/png;base64,${PNG}` }, { id: 't', type: 'text', x: 0, y: 0, w: 1, h: 0.2, text: 'Plus', size: 20 });
    const s = await save(o.deck);
    const one = await s.read('ppt/slides/slide1.xml');
    expect(one).toContain('<a:off x="4572000" y="1000000"/><a:ext cx="4000000" cy="1000000"/>');
    expect(one).toMatch(/sz="4000" b="1"><a:solidFill><a:srgbClr val="00FF00"\/>/);
    expect(one).toMatch(/sz="6400" b="1"><a:solidFill><a:srgbClr val="00FF00"\/>/);
    expect(one).toContain('algn="ctr"');
    const two = await s.read('ppt/slides/slide2.xml');
    expect(two).toContain('<a:rPr b="1"/><a:t>Modifié</a:t>');
    expect(two).toContain('<a:ext cx="2286000" cy="3429000"/>');
    const three = await s.read('ppt/slides/slide3.xml');
    expect(three).toContain('<a:rPr b="1"/><a:t>Neuf</a:t>');
    expect(three).toContain('<a:tblPr firstRow="1"/>');
    expect(s.names).toContain('ppt/media/image2.png');
    expect((await s.again()).deck.slides[2].items.map((i: any) => i.type)).toEqual(['table', 'image', 'text']);
  });

  it('removes a shape with its animations, keeps those of the others', async () => {
    const o = await open();
    o.deck.slides[0].items.shift();
    let xml = await (await save(o.deck)).read('ppt/slides/slide1.xml');
    expect(xml).not.toContain('spid="2"');
    expect(xml).toContain('spid="3"');
    expect(xml).not.toContain('bldLst');
    expect(xml).toContain('vortex');
    o.deck.slides[0].items.splice(0, 2);
    const s = await save(o.deck);
    xml = await s.read('ppt/slides/slide1.xml');
    expect(xml).not.toContain('p:timing');
    expect(s.names).not.toContain('ppt/media/media1.mp4');
  });

  it('reorders, duplicates and deletes slides without broken references', async () => {
    const o = await open();
    const [a, b, c] = o.deck.slides;
    const copy = JSON.parse(JSON.stringify(b));
    copy.items[1].children[0].text = 'Copie';
    const noted = JSON.parse(JSON.stringify(a));
    o.deck.slides = [c, a, noted, b, copy];
    const s = await save(o.deck);
    for (const n of ['slides/slide1.xml', 'slides/slide2.xml', 'slides/slide3.xml', 'charts/chart1.xml', 'comments/comment1.xml']) expect(await s.read(`ppt/${n}`)).toBe(await o.was(`ppt/${n}`));
    expect(s.names).toEqual(expect.arrayContaining(['ppt/slides/slide5.xml', 'ppt/charts/chart2.xml', 'ppt/embeddings/book2.xlsx', 'ppt/notesSlides/notesSlide2.xml']));
    expect(await s.read('ppt/notesSlides/_rels/notesSlide2.xml.rels')).toContain('../slides/slide4.xml');
    expect(await s.read('docProps/app.xml')).toContain('<Slides>5</Slides>');
    const r = await s.again();
    expect(r.deck.slides.map((x: any) => x.items[0].type)).toEqual(['table', 'text', 'text', 'chart', 'chart']);
    expect(r.deck.slides[2].notes).toBe('Note A');
    expect(r.deck.slides[4].items[1].children[0].text).toBe('Copie');
    const pres = await s.read('ppt/presentation.xml');
    const sections = [...pres.matchAll(/<p14:section [\s\S]*?<\/p14:section>/g)].map((m) => [...m[0].matchAll(/sldId id="(\d+)"/g)].map((x) => x[1]));
    expect(sections.flat()).toEqual([...pres.matchAll(/<p:sldId id="(\d+)"/g)].map((x) => x[1]));

    o.deck.slides = [c, a];
    const d = await save(o.deck);
    expect(d.names).not.toContain('ppt/slides/slide2.xml');
    expect(d.names).not.toContain('ppt/charts/chart1.xml');
    expect(d.names).not.toContain('ppt/embeddings/book1.xlsx');
    const p2 = await d.read('ppt/presentation.xml');
    expect(p2.match(/<p:sld r:id/g)).toHaveLength(1);
    expect(p2).not.toContain('"257"');
    expect(await d.read('ppt/slides/slide1.xml')).not.toContain('hlinkClick');
    expect(await d.read('ppt/slides/slide3.xml')).toBe(await o.was('ppt/slides/slide3.xml'));
  });

  it('adds a slide on the same layout and duplicates a chart with its workbook', async () => {
    const o = await open();
    const from = o.deck.slides[0];
    o.deck.slides.push({ id: 'n', notes: 'Nouvelle note', back: from.back, items: [{ id: 't', type: 'text', x: 0, y: 0, w: 1, h: 0.2, text: 'Nouvelle', size: 20 }], o: { part: from.o.part, ns: from.o.ns, notes: '', fresh: true, tr: from.o.tr, complex: true } });
    const chart = o.deck.slides[1].items[0];
    o.deck.slides[1].items.push({ ...chart, id: 'dup', x: 0.4 });
    const s = await save(o.deck);
    const xml = await s.read('ppt/slides/slide4.xml');
    expect(xml).toContain('Nouvelle');
    expect(xml).not.toMatch(/timing|transition|Lien|video/);
    expect(await s.read('ppt/slides/_rels/slide4.xml.rels')).toContain('slideLayout1.xml');
    expect(s.names).toContain('ppt/charts/chart2.xml');
    expect(await s.read('ppt/slides/slide1.xml')).toBe(await o.was('ppt/slides/slide1.xml'));
    expect((await s.again()).deck.slides[3].notes).toBe('Nouvelle note');
  });

  it('warns about a signature and removes it only when the file changes', async () => {
    const o = await open(true);
    expect(o.warnings.join()).toContain('signature');
    expect((await save(o.deck)).names).toContain('_xmlsignatures/origin.sigs');
    o.deck.slides[2].items = [];
    const s = await save(o.deck);
    expect(s.names.join()).not.toContain('_xmlsignatures');
    expect(await s.read('_rels/.rels')).not.toContain('signature');
  });
});

describe('Transitions, animations and charts', () => {
  const items = () => [
    { id: 'a', type: 'text', x: 0.1, y: 0.1, w: 0.5, h: 0.2, text: 'A', size: 24, color: '#000000', align: 'left', anim: { fx: 'fade', start: 'click', dur: 600, n: 0 } },
    { id: 'b', type: 'shape', x: 0.1, y: 0.5, w: 0.2, h: 0.2, bg: '#ff0000', radius: 0, anim: { fx: 'fly', start: 'after', dur: 500, n: 1 } },
    { id: 'c', type: 'chart', x: 0.4, y: 0.4, w: 0.5, h: 0.5, chart: { kind: 'line', title: 'Titre', cats: ['a', 'b'], series: [{ name: 'S', vals: [1, 2] }, { name: 'T', vals: [3, -4.5] }] }, anim: { fx: 'appear', start: 'click', dur: 1, n: 2 } }
  ];
  it('are written in a new file, read again, and changed in an opened one', async () => {
    const s = await save({ title: 't', theme: 'blue', slides: [{ id: 's', notes: '', transition: { type: 'push', dur: 900 }, items: items() }] });
    const r = await s.again();
    const [sl] = r.deck.slides;
    expect(sl.complex).toBeUndefined();
    expect(sl.transition).toEqual({ type: 'push', dur: 900 });
    expect(sl.items.map((i: any) => i.anim)).toEqual(items().map((i) => i.anim));
    expect(sl.items[2].chart).toMatchObject(items()[2].chart as any);
    const book = await w.JSZip.loadAsync(await s.zip.file('ppt/embeddings/Microsoft_Excel_Sheet1.xlsx').async('uint8array'));
    expect(await book.file('xl/worksheets/sheet1.xml').async('string')).toContain('<c r="C3"><v>-4.5</v></c>');

    sl.transition = { type: 'fade', dur: 300 };
    delete sl.items[1].anim;
    sl.items[2].chart = { ...sl.items[2].chart, kind: 'pie' };
    const t = await save(r.deck);
    const r2 = (await t.again()).deck.slides[0];
    expect(r2.transition).toEqual({ type: 'fade', dur: 300 });
    expect(r2.items.map((i: any) => i.anim && i.anim.fx)).toEqual(['fade', undefined, 'appear']);
    expect(r2.items[2].chart.kind).toBe('pie');
    expect(t.names.filter((n: string) => /charts\/chart|embeddings/.test(n))).toHaveLength(2);
    const xml = await t.read('ppt/slides/slide1.xml');
    expect(xml.indexOf('clrMapOvr')).toBeLessThan(xml.indexOf('p:transition'));
    expect(xml.indexOf('p:transition')).toBeLessThan(xml.indexOf('p:timing'));
  });
});

describe('Opened .pptx in the editor', () => {
  let toasts: string[], extra: any, downloadBlob: any;
  const mount = () => {
    document.body.innerHTML = '<div id="r"></div>';
    const root = document.getElementById('r')!;
    toasts = [];
    const ctrl = w.renderOfficeSlidesTool(root, {
      $: (s: string, r = root) => r.querySelector(s), $$: (s: string, r = root) => Array.from(r.querySelectorAll(s)),
      showToast: (m: string) => toasts.push(m), downloadBlob, incrementProcessed: () => {}, ...extra
    });
    return { ctrl, root, click: (s: string) => (root.querySelector(s) as HTMLElement).click() };
  };
  const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
  beforeEach(() => {
    localStorage.clear();
    extra = {};
    downloadBlob = vi.fn(async () => true);
    window.confirm = vi.fn(async () => true) as any;
  });

  it('keeps the original file with the draft and says so when it is lost', async () => {
    const store: any = {};
    extra = { storeDraft: async (k: string, v: any) => { store[k] = JSON.parse(JSON.stringify(v)); }, readDraft: async (k: string) => store[k] ?? null };
    const bytes = await sample();
    const a = mount();
    await a.ctrl.openPptx(bytes, 'cours.pptx');
    await tick();
    a.click('[data-a="down"]');
    a.ctrl.flush();
    expect(localStorage.getItem('toolityy_office_slides_v1')).not.toContain('base64');
    const b = mount();
    await b.ctrl.ready;
    expect(b.ctrl.isDirty()).toBe(true);
    expect(b.root.querySelectorAll('.osl-item').length).toBeGreaterThan(2);
    expect(await b.ctrl.savePptx()).toBe(true);
    expect(downloadBlob.mock.calls[0][1]).toBe('cours.pptx');
    const zip = await w.JSZip.loadAsync(await toBytes(downloadBlob.mock.calls[0][0]));
    expect(await zip.file('ppt/slides/slide1.xml').async('string')).toContain('vortex');

    // A new session does not have the file in memory, only in the store.
    const rename = (id: string) => localStorage.setItem('toolityy_office_slides_v1', localStorage.getItem('toolityy_office_slides_v1')!.replace(/"pkg":"[^"]+"/, `"pkg":"${id}"`));
    rename('stored');
    store.slides_package.id = 'stored';
    const again = mount();
    expect(await again.ctrl.savePptx()).toBe(true);
    const zip2 = await w.JSZip.loadAsync(await toBytes(downloadBlob.mock.calls[1][0]));
    expect(await zip2.file('ppt/slides/slide1.xml').async('string')).toContain('vortex');
    expect((again.root.querySelector('.osl-item img') as HTMLImageElement).outerHTML).toContain('img');

    store.slides_package = null;
    rename('autre');
    const c = mount();
    await c.ctrl.ready;
    expect(toasts.join()).toContain('n’a pas été retrouvé');
  });

  it('adds slides, animates, edits a chart and presents', async () => {
    const a = mount();
    await a.ctrl.openPptx(await sample(), 'cours.pptx');
    a.click('#oslAddSlideBtn');
    a.click('#oslAddChartBtn');
    await tick();
    (document.querySelector('.osl-chart-editor [data-do="ok"]') as HTMLElement).click();
    const fx = a.root.querySelector('#oslAnim') as HTMLSelectElement;
    fx.value = 'fly';
    fx.dispatchEvent(new Event('change'));
    const tr = a.root.querySelector('#oslTransition') as HTMLSelectElement;
    tr.value = 'wipe';
    tr.dispatchEvent(new Event('change'));
    a.click('#oslPresentBtn');
    for (let i = 0; i < 4; i++) window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(document.querySelector('.osl-presenter-overlay')).toBeNull();
    expect(await a.ctrl.savePptx()).toBe(true);
    expect(window.confirm).not.toHaveBeenCalled();
    const r = await io.readRealPptx(await toBytes(downloadBlob.mock.calls[0][0]));
    const last = r.deck.slides[3];
    expect(last.transition.type).toBe('wipe');
    expect(last.items[last.items.length - 1]).toMatchObject({ type: 'chart', anim: { fx: 'fly', start: 'click' } });
    expect(toasts.filter((x) => /Erreur|Impossible/.test(x))).toEqual([]);
  });
});
