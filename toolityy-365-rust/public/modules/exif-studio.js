/* Toolityy — Studio Métadonnées Complet (Effacer & Modifier EXIF / GPS / ID3 / Vidéo MP4-MOV)
 * 100 % local, binaire pur sans ré-encodage ni perte de qualité, compatible iOS / Android / Desktop / Hors-ligne.
 */
(() => {
  'use strict';

  const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[m]));

  const te = new TextEncoder();
  const tdUtf8 = new TextDecoder('utf-8', { fatal: false });
  const tdLatin1 = new TextDecoder('iso-8859-1', { fatal: false });

  function concatU8(parts) {
    let total = 0;
    for (const p of parts) total += p.length;
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  }

  function u16be(n) { return new Uint8Array([(n >>> 8) & 255, n & 255]); }
  function u32be(n) { return new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]); }
  function u32le(n) { return new Uint8Array([n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]); }
  function readU16(u8, off, le) { return le ? (u8[off] | (u8[off + 1] << 8)) : ((u8[off] << 8) | u8[off + 1]); }
  function readU32(u8, off, le) {
    return le
      ? ((u8[off] | (u8[off + 1] << 8) | (u8[off + 2] << 16) | (u8[off + 3] << 24)) >>> 0)
      : (((u8[off] << 24) | (u8[off + 1] << 16) | (u8[off + 2] << 8) | u8[off + 3]) >>> 0);
  }
  function fourCC(str) {
    const out = new Uint8Array(4);
    for (let i = 0; i < 4; i++) out[i] = str.charCodeAt(i) & 255;
    return out;
  }
  function readFourCC(u8, off) {
    return String.fromCharCode(u8[off], u8[off + 1], u8[off + 2], u8[off + 3]);
  }
  // Many old tags are Latin-1 although they should be UTF-8.
  const tdStrict = new TextDecoder('utf-8', { fatal: true });
  function decodeText(bytes) {
    try { return tdStrict.decode(bytes); } catch { return tdLatin1.decode(bytes); }
  }
  // "2026-11-28", "2026:11:28 14:30", ISO... -> EXIF form, '' when it is not a date.
  function normalizeDate(s) {
    const m = String(s || '').trim().match(/^(\d{4})[:\/-](\d{1,2})[:\/-](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
    if (!m || +m[2] < 1 || +m[2] > 12 || +m[3] < 1 || +m[3] > 31 || +(m[4] || 0) > 23 || +(m[5] || 0) > 59) return '';
    const p = (v) => String(v || 0).padStart(2, '0');
    return `${m[1]}:${p(m[2])}:${p(m[3])} ${p(m[4])}:${p(m[5])}:${p(m[6])}`;
  }
  function formatBytes(b) {
    if (b < 1024) return `${b} o`;
    if (b < 1048576) return `${(b / 1024).toFixed(1)} Ko`;
    return `${(b / 1048576).toFixed(2)} Mo`;
  }

  // CRC32 IEEE for PNG chunks
  const CRC_TABLE = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    CRC_TABLE[i] = c >>> 0;
  }
  function crc32(u8) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  // =========================================================================
  // 1. TIFF / EXIF 2.32 PARSER & WRITER (Shared by JPEG, PNG, WebP)
  // =========================================================================
  function parseTiffExif(u8, tiffStart) {
    const out = {};
    if (tiffStart + 8 > u8.length) return out;
    const bo = String.fromCharCode(u8[tiffStart], u8[tiffStart + 1]);
    if (bo !== 'II' && bo !== 'MM') return out;
    const le = bo === 'II';
    if (readU16(u8, tiffStart + 2, le) !== 42) return out;
    const ifd0Rel = readU32(u8, tiffStart + 4, le);

    const readAscii = (valOff, count) => {
      if (count <= 0) return '';
      const abs = count <= 4 ? valOff : (tiffStart + readU32(u8, valOff, le));
      if (abs < 0 || abs + count > u8.length) return '';
      return decodeText(u8.subarray(abs, abs + count)).replace(/\0[^]*$/, '').trim();
    };
    const readRational = (abs) => {
      if (abs < 0 || abs + 8 > u8.length) return 0;
      const num = readU32(u8, abs, le);
      const den = readU32(u8, abs + 4, le);
      return den ? num / den : 0;
    };

    const parseIfd = (relOff) => {
      const abs = tiffStart + relOff;
      if (abs + 2 > u8.length) return {};
      const count = readU16(u8, abs, le);
      const map = {};
      for (let i = 0; i < count; i++) {
        const e = abs + 2 + i * 12;
        if (e + 12 > u8.length) break;
        const tag = readU16(u8, e, le);
        const type = readU16(u8, e + 2, le);
        const cnt = readU32(u8, e + 4, le);
        map[tag] = { type, cnt, valOff: e + 8, valU32: readU32(u8, e + 8, le), valU16: readU16(u8, e + 8, le) };
      }
      return map;
    };
    // Lens, serial number, exposure, thumbnail...: present but not shown field by field.
    const hasOther = (map, known) => Object.keys(map).some((t) => !known.includes(Number(t)));

    const ifd0 = parseIfd(ifd0Rel);
    if (ifd0[0x0112] && ifd0[0x0112].valU16 >= 2 && ifd0[0x0112].valU16 <= 8) out.orientation = ifd0[0x0112].valU16;
    if (hasOther(ifd0, [0x010E, 0x010F, 0x0110, 0x0112, 0x011A, 0x011B, 0x0128, 0x0131, 0x0132, 0x013B, 0x0213, 0x8298, 0x8769, 0x8825])) out.hidden = true;
    if (ifd0[0x010E]) out.title = readAscii(ifd0[0x010E].valOff, ifd0[0x010E].cnt);
    if (ifd0[0x010F]) out.make = readAscii(ifd0[0x010F].valOff, ifd0[0x010F].cnt);
    if (ifd0[0x0110]) out.model = readAscii(ifd0[0x0110].valOff, ifd0[0x0110].cnt);
    if (ifd0[0x0131]) out.software = readAscii(ifd0[0x0131].valOff, ifd0[0x0131].cnt);
    if (ifd0[0x0132]) out.date = readAscii(ifd0[0x0132].valOff, ifd0[0x0132].cnt);
    if (ifd0[0x013B]) out.artist = readAscii(ifd0[0x013B].valOff, ifd0[0x013B].cnt);
    if (ifd0[0x8298]) out.copyright = readAscii(ifd0[0x8298].valOff, ifd0[0x8298].cnt);

    if (ifd0[0x8769]) {
      const exifIfd = parseIfd(ifd0[0x8769].valU32);
      if (hasOther(exifIfd, [0x9000, 0x9003, 0x9004, 0x9286])) out.hidden = true;
      if (exifIfd[0x9003]) out.date = readAscii(exifIfd[0x9003].valOff, exifIfd[0x9003].cnt) || out.date;
      if (exifIfd[0x9286]) {
        const uc = exifIfd[0x9286];
        const abs = uc.cnt <= 4 ? uc.valOff : (tiffStart + uc.valU32);
        if (abs + uc.cnt <= u8.length && uc.cnt > 8) {
          const slice = u8.subarray(abs + 8, abs + uc.cnt);
          const unicode = tdLatin1.decode(u8.subarray(abs, abs + 7)) === 'UNICODE';
          const text = unicode ? new TextDecoder(le ? 'utf-16le' : 'utf-16be').decode(slice) : decodeText(slice);
          out.comment = text.replace(/\0+$/, '').trim();
        }
      }
    }

    if (ifd0[0x8825]) {
      const gpsIfd = parseIfd(ifd0[0x8825].valU32);
      const latRef = gpsIfd[0x0001] ? readAscii(gpsIfd[0x0001].valOff, gpsIfd[0x0001].cnt) : 'N';
      const lonRef = gpsIfd[0x0003] ? readAscii(gpsIfd[0x0003].valOff, gpsIfd[0x0003].cnt) : 'E';
      if (gpsIfd[0x0002] && gpsIfd[0x0002].cnt >= 3) {
        const base = tiffStart + gpsIfd[0x0002].valU32;
        const deg = readRational(base) + readRational(base + 8) / 60 + readRational(base + 16) / 3600;
        if (Number.isFinite(deg)) out.gpsLat = (latRef === 'S' ? -deg : deg).toFixed(6);
      }
      if (gpsIfd[0x0004] && gpsIfd[0x0004].cnt >= 3) {
        const base = tiffStart + gpsIfd[0x0004].valU32;
        const deg = readRational(base) + readRational(base + 8) / 60 + readRational(base + 16) / 3600;
        if (Number.isFinite(deg)) out.gpsLon = (lonRef === 'W' ? -deg : deg).toFixed(6);
      }
    }
    return out;
  }

  function buildTiffExif(meta) {
    // Little-endian TIFF (II*\0) conforming to JEITA EXIF 2.32
    const writeU16le = (n) => new Uint8Array([n & 255, (n >>> 8) & 255]);
    const asciiEntry = (tag, str) => {
      const b = concatU8([te.encode(String(str)), new Uint8Array([0])]);
      return { tag, type: 2, count: b.length, data: b };
    };
    const dmsBytes = (absDeg) => {
      const d = Math.floor(absDeg);
      const minF = (absDeg - d) * 60;
      const m = Math.floor(minF);
      const s = Math.round((minF - m) * 60 * 10000);
      return concatU8([u32le(d), u32le(1), u32le(m), u32le(1), u32le(s), u32le(10000)]);
    };

    const ifd0Entries = [];
    if (meta.orientation) ifd0Entries.push({ tag: 0x0112, type: 3, count: 1, data: writeU16le(meta.orientation) });
    if (meta.title) ifd0Entries.push(asciiEntry(0x010E, meta.title));
    if (meta.make) ifd0Entries.push(asciiEntry(0x010F, meta.make));
    if (meta.model) ifd0Entries.push(asciiEntry(0x0110, meta.model));
    if (meta.software) ifd0Entries.push(asciiEntry(0x0131, meta.software));
    if (meta.date) ifd0Entries.push(asciiEntry(0x0132, meta.date));
    if (meta.artist) ifd0Entries.push(asciiEntry(0x013B, meta.artist));
    if (meta.copyright) ifd0Entries.push(asciiEntry(0x8298, meta.copyright));

    const exifEntries = [];
    if (meta.date || meta.comment) {
      exifEntries.push({ tag: 0x9000, type: 7, count: 4, data: te.encode('0232') });
    }
    if (meta.date) {
      exifEntries.push(asciiEntry(0x9003, meta.date));
      exifEntries.push(asciiEntry(0x9004, meta.date));
    }
    if (meta.comment) {
      const plain = /^[\x00-\x7F]*$/.test(meta.comment);
      const uc = plain
        ? concatU8([te.encode('ASCII\0\0\0'), te.encode(meta.comment)])
        : concatU8([te.encode('UNICODE\0'), encodeUtf16LeWithBom(meta.comment).subarray(2)]);
      exifEntries.push({ tag: 0x9286, type: 7, count: uc.length, data: uc });
    }

    const gpsEntries = [];
    const latNum = meta.gpsLat !== '' && meta.gpsLat != null ? parseFloat(String(meta.gpsLat).replace(',', '.')) : NaN;
    const lonNum = meta.gpsLon !== '' && meta.gpsLon != null ? parseFloat(String(meta.gpsLon).replace(',', '.')) : NaN;
    if (Number.isFinite(latNum) && Number.isFinite(lonNum) && Math.abs(latNum) <= 90 && Math.abs(lonNum) <= 180) {
      gpsEntries.push({ tag: 0x0000, type: 1, count: 4, data: new Uint8Array([2, 3, 0, 0]) });
      gpsEntries.push(asciiEntry(0x0001, latNum >= 0 ? 'N' : 'S'));
      gpsEntries.push({ tag: 0x0002, type: 5, count: 3, data: dmsBytes(Math.abs(latNum)) });
      gpsEntries.push(asciiEntry(0x0003, lonNum >= 0 ? 'E' : 'W'));
      gpsEntries.push({ tag: 0x0004, type: 5, count: 3, data: dmsBytes(Math.abs(lonNum)) });
    }

    if (!ifd0Entries.length && !exifEntries.length && !gpsEntries.length) return null;

    // Reserve pointer entries for ExifIFD / GPSInfoIFD in IFD0
    const exifPtrEntry = exifEntries.length ? { tag: 0x8769, type: 4, count: 1, data: u32le(0) } : null;
    const gpsPtrEntry = gpsEntries.length ? { tag: 0x8825, type: 4, count: 1, data: u32le(0) } : null;
    if (exifPtrEntry) ifd0Entries.push(exifPtrEntry);
    if (gpsPtrEntry) ifd0Entries.push(gpsPtrEntry);

    const serializeIfd = (entries, baseOffset) => {
      entries.sort((a, b) => a.tag - b.tag);
      const dirSize = 2 + entries.length * 12 + 4;
      let dataOffset = baseOffset + dirSize;
      const dirParts = [writeU16le(entries.length)];
      const extraParts = [];
      for (const e of entries) {
        dirParts.push(writeU16le(e.tag), writeU16le(e.type), u32le(e.count));
        if (e.data.length <= 4) {
          const padded = new Uint8Array(4);
          padded.set(e.data);
          dirParts.push(padded);
        } else {
          dirParts.push(u32le(dataOffset));
          extraParts.push(e.data);
          dataOffset += e.data.length;
          if (e.data.length % 2 === 1) {
            extraParts.push(new Uint8Array([0]));
            dataOffset += 1;
          }
        }
      }
      dirParts.push(u32le(0)); // next IFD = 0
      return concatU8([...dirParts, ...extraParts]);
    };

    // Layout: Header(8) + IFD0 + ExifIFD + GPSIFD
    const header = new Uint8Array([0x49, 0x49, 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00]);
    const ifd0Draft = serializeIfd(ifd0Entries, 8);
    let cursor = 8 + ifd0Draft.length;
    let exifBuf = new Uint8Array(0);
    let gpsBuf = new Uint8Array(0);
    if (exifPtrEntry) {
      exifPtrEntry.data = u32le(cursor);
      exifBuf = serializeIfd(exifEntries, cursor);
      cursor += exifBuf.length;
    }
    if (gpsPtrEntry) {
      gpsPtrEntry.data = u32le(cursor);
      gpsBuf = serializeIfd(gpsEntries, cursor);
    }
    const ifd0Final = serializeIfd(ifd0Entries, 8);
    return concatU8([header, ifd0Final, exifBuf, gpsBuf]);
  }

  // =========================================================================
  // 2. JPEG ENGINE (Lossless Strip & EXIF/GPS Edit)
  // =========================================================================
  // Every segment up to the end of the image. Progressive files have several
  // scans, and phones append other pictures or a video after the EOI marker.
  function jpegSegments(u8) {
    const segs = [];
    const size = u8.length;
    let off = 2;
    let closed = false;
    while (off < size) {
      const start = off;
      while (off < size && u8[off] === 0xFF) off++;
      const marker = off === start || off >= size ? -1 : u8[off++];
      if (marker === 0xD9) {
        segs.push({ marker, start, dataStart: off, end: off });
        closed = true;
        break;
      }
      if (marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) {
        segs.push({ marker, start, dataStart: off, end: off });
        continue;
      }
      const len = off + 2 <= size ? readU16(u8, off, false) : 0;
      if (marker < 0 || len < 2 || off + len > size) {
        // Damaged or cut file: keep the rest untouched rather than lose it.
        segs.push({ marker: -1, start, dataStart: start, end: size });
        off = size;
        break;
      }
      let end = off + len;
      if (marker === 0xDA) {
        for (;;) {
          end = u8.indexOf(0xFF, end);
          if (end < 0 || end + 1 >= size) { end = size; break; }
          const n = u8[end + 1];
          if (n !== 0 && n !== 0xFF && !(n >= 0xD0 && n <= 0xD7)) break;
          end++;
        }
      }
      segs.push({ marker, start, dataStart: off + 2, end });
      off = end;
    }
    return { segs, trailing: closed ? size - off : 0 };
  }

  const startsWithText = (u8, off, text) => tdLatin1.decode(u8.subarray(off, off + text.length)) === text;

  function parseJpegMeta(u8) {
    const meta = {};
    const extras = [];
    if (u8.length < 4 || u8[0] !== 0xFF || u8[1] !== 0xD8) return { meta, extras };
    const { segs, trailing } = jpegSegments(u8);
    for (const s of segs) {
      if (s.marker === 0xE1) {
        if (startsWithText(u8, s.dataStart, 'Exif\0\0')) {
          Object.assign(meta, parseTiffExif(u8.subarray(s.dataStart + 6, s.end), 0));
        } else if (tdLatin1.decode(u8.subarray(s.dataStart, s.dataStart + 29)).includes('ns.adobe.com/x')) {
          extras.push('XMP Adobe');
        }
      } else if (s.marker === 0xEB) {
        extras.push('C2PA / JUMBF');
      } else if (s.marker === 0xED) {
        extras.push('IPTC Photoshop');
      } else if (s.marker === 0xFE) {
        const com = decodeText(u8.subarray(s.dataStart, s.end)).trim();
        if (com && !meta.comment) meta.comment = com;
      }
    }
    if (trailing > 32) extras.push(`Données après l’image (${formatBytes(trailing)})`);
    return { meta, extras: [...new Set(extras)] };
  }

  function processJpeg(u8, mode, newMeta) {
    if (u8.length < 4 || u8[0] !== 0xFF || u8[1] !== 0xD8) throw new Error('fichier JPEG illisible');
    const { segs } = jpegSegments(u8);
    const head = [new Uint8Array([0xFF, 0xD8])];
    const body = [];
    let app0 = false;
    for (const s of segs) {
      const isApp = s.marker >= 0xE0 && s.marker <= 0xEF;
      const bytes = u8.subarray(s.start, s.end);
      if (s.marker === 0xE0 && !app0) {
        app0 = true;
        // The JFIF header can hold a thumbnail of the original picture.
        if (startsWithText(u8, s.dataStart, 'JFIF\0') && s.end - s.dataStart >= 14) {
          head.push(new Uint8Array([0xFF, 0xE0, 0, 16]), u8.subarray(s.dataStart, s.dataStart + 12), new Uint8Array(2));
        }
      } else if (s.marker === 0xE2 && startsWithText(u8, s.dataStart, 'ICC_PROFILE\0')) {
        body.push(bytes); // colour profile: without it the colours change
      } else if (s.marker === 0xEE && startsWithText(u8, s.dataStart, 'Adobe')) {
        body.push(bytes); // tells RGB / CMYK / YCbCr apart
      } else if (!isApp && s.marker !== 0xFE) {
        body.push(bytes);
      }
    }
    // The orientation stays, otherwise most phone photos end up lying on their side.
    const { orientation } = parseJpegMeta(u8).meta;
    const tiff = buildTiffExif({ ...(mode === 'edit' && newMeta ? newMeta : {}), orientation });
    if (tiff) {
      const payload = concatU8([te.encode('Exif\0\0'), tiff]);
      if (payload.length + 2 > 0xFFFF) throw new Error('texte trop long pour un fichier JPEG (64 Ko maximum)');
      head.push(new Uint8Array([0xFF, 0xE1]), u16be(payload.length + 2), payload);
    }
    return concatU8([...head, ...body]);
  }

  // =========================================================================
  // 3. PNG ENGINE (Lossless Chunk Strip & eXIf/tEXt Edit)
  // =========================================================================
  function makePngChunk(typeStr, data) {
    const type = fourCC(typeStr);
    const body = concatU8([type, data]);
    return concatU8([u32be(data.length), body, u32be(crc32(body))]);
  }

  function parsePngMeta(u8) {
    const meta = {};
    const extras = [];
    if (u8.length < 8 || u8[0] !== 0x89 || u8[1] !== 0x50 || u8[2] !== 0x4E || u8[3] !== 0x47) return { meta, extras };
    let off = 8;
    while (off + 12 <= u8.length) {
      const len = readU32(u8, off, false);
      const type = readFourCC(u8, off + 4);
      const dataStart = off + 8;
      const dataEnd = dataStart + len;
      if (dataEnd + 4 > u8.length) break;
      const data = u8.subarray(dataStart, dataEnd);
      if (type === 'eXIf') {
        Object.assign(meta, parseTiffExif(data, 0));
      } else if (type === 'tEXt' || type === 'iTXt') {
        const nul = data.indexOf(0);
        if (nul > 0) {
          const key = tdLatin1.decode(data.subarray(0, nul)).toLowerCase();
          let val = '';
          if (type === 'tEXt') {
            val = decodeText(data.subarray(nul + 1)).trim();
          } else {
            // iTXt: key\0compFlag\0compMethod\0lang\0transKey\0text
            const compFlag = data[nul + 1];
            if (compFlag === 0) {
              let p = nul + 3;
              const n1 = data.indexOf(0, p);
              const n2 = n1 >= 0 ? data.indexOf(0, n1 + 1) : -1;
              if (n2 >= 0) val = tdUtf8.decode(data.subarray(n2 + 1)).trim();
            }
          }
          if (val) {
            if (key === 'title' || key === 'description') meta.title = meta.title || val;
            else if (key === 'author' || key === 'artist') meta.artist = meta.artist || val;
            else if (key === 'copyright') meta.copyright = meta.copyright || val;
            else if (key === 'software') meta.software = meta.software || val;
            else if (key === 'comment') meta.comment = meta.comment || val;
            else if (key === 'creation time') meta.date = meta.date || val;
            else extras.push(`PNG:${key}`);
          }
        }
      } else if (type === 'caBX') {
        extras.push('C2PA / JUMBF');
      } else if (/^[a-z]/.test(type) && !PNG_KEEP.includes(type)) {
        extras.push(`PNG:${type}`);
      }
      off = dataEnd + 4;
      if (type === 'IEND') {
        if (u8.length > off) extras.push(`Données après l’image (${formatBytes(u8.length - off)})`);
        break;
      }
    }
    return { meta, extras };
  }

  // Ancillary chunks that change how the picture looks; all others are dropped.
  const PNG_KEEP = ['tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'cICP', 'mDCV', 'cLLI', 'sBIT', 'bKGD', 'pHYs', 'hIST', 'sPLT', 'acTL', 'fcTL', 'fdAT'];

  function processPng(u8, mode, newMeta) {
    if (u8.length < 8 || u8[0] !== 0x89 || u8[1] !== 0x50) throw new Error('fichier PNG illisible');
    const { orientation } = parsePngMeta(u8).meta;
    const out = [u8.subarray(0, 8)];
    let inserted = false;
    let off = 8;
    const buildMetaChunks = () => {
      const list = [];
      const edit = mode === 'edit' && newMeta;
      const tiff = buildTiffExif({ ...(edit ? newMeta : {}), orientation });
      if (tiff) list.push(makePngChunk('eXIf', tiff));
      if (!edit) return list;
      const pairs = [
        ['Title', newMeta.title],
        ['Author', newMeta.artist],
        ['Copyright', newMeta.copyright],
        ['Software', newMeta.software],
        ['Comment', newMeta.comment],
        ['Creation Time', newMeta.date]
      ];
      for (const [k, v] of pairs) {
        if (v) {
          // Use iTXt (uncompressed UTF-8) for full international character support
          const payload = concatU8([te.encode(k), new Uint8Array([0, 0, 0, 0, 0]), te.encode(String(v))]);
          list.push(makePngChunk('iTXt', payload));
        }
      }
      return list;
    };

    while (off + 12 <= u8.length) {
      const len = readU32(u8, off, false);
      const type = readFourCC(u8, off + 4);
      const chunkEnd = off + 12 + len;
      if (chunkEnd > u8.length) {
        out.push(u8.subarray(off)); // cut file: keep what is left of the picture
        break;
      }
      if (/^[A-Z]/.test(type) || PNG_KEEP.includes(type)) {
        out.push(u8.subarray(off, chunkEnd));
        if (type === 'IHDR' && !inserted) {
          inserted = true;
          out.push(...buildMetaChunks());
        }
      }
      off = chunkEnd;
      if (type === 'IEND') break;
    }
    return concatU8(out);
  }

  // =========================================================================
  // 4. WEBP ENGINE (Lossless RIFF Chunk Strip & EXIF Edit)
  // =========================================================================
  function parseWebpMeta(u8) {
    const meta = {};
    const extras = [];
    if (u8.length < 12 || readFourCC(u8, 0) !== 'RIFF' || readFourCC(u8, 8) !== 'WEBP') return { meta, extras };
    let off = 12;
    while (off + 8 <= u8.length) {
      const id = readFourCC(u8, off);
      const sz = readU32(u8, off + 4, true);
      const dataStart = off + 8;
      const dataEnd = dataStart + sz;
      if (dataEnd > u8.length) break;
      if (id === 'EXIF') {
        const sub = u8.subarray(dataStart, dataEnd);
        const start = (sub.length > 6 && tdLatin1.decode(sub.subarray(0, 6)) === 'Exif\0\0') ? 6 : 0;
        Object.assign(meta, parseTiffExif(sub, start));
      } else if (id === 'XMP ') {
        extras.push('XMP Adobe');
      } else if (id === 'C2PA') {
        extras.push('C2PA / JUMBF');
      }
      off = dataEnd + (sz % 2);
    }
    return { meta, extras };
  }

  function getWebpDimensions(chunks) {
    for (const c of chunks) {
      if (c.id === 'VP8X' && c.data.length >= 10) {
        const w = 1 + (c.data[4] | (c.data[5] << 8) | (c.data[6] << 16));
        const h = 1 + (c.data[7] | (c.data[8] << 8) | (c.data[9] << 16));
        return { w, h };
      }
      if (c.id === 'VP8 ' && c.data.length >= 10 && c.data[3] === 0x9D && c.data[4] === 0x01 && c.data[5] === 0x2A) {
        const w = (c.data[6] | (c.data[7] << 8)) & 0x3FFF;
        const h = (c.data[8] | (c.data[9] << 8)) & 0x3FFF;
        return { w, h };
      }
      if (c.id === 'VP8L' && c.data.length >= 5 && c.data[0] === 0x2F) {
        const b = readU32(c.data, 1, true);
        const w = (b & 0x3FFF) + 1;
        const h = ((b >>> 14) & 0x3FFF) + 1;
        return { w, h };
      }
    }
    return null;
  }

  function processWebp(u8, mode, newMeta) {
    if (u8.length < 12 || readFourCC(u8, 0) !== 'RIFF' || readFourCC(u8, 8) !== 'WEBP') throw new Error('fichier WebP illisible');
    const { orientation } = parseWebpMeta(u8).meta;
    const chunks = [];
    let off = 12;
    while (off + 8 <= u8.length) {
      const id = readFourCC(u8, off);
      const sz = readU32(u8, off + 4, true);
      const dataStart = off + 8;
      const dataEnd = Math.min(u8.length, dataStart + sz);
      if (['VP8X', 'VP8 ', 'VP8L', 'ALPH', 'ANIM', 'ANMF', 'ICCP'].includes(id)) {
        chunks.push({ id, data: new Uint8Array(u8.subarray(dataStart, dataEnd)) });
      }
      off = dataEnd + (sz % 2);
    }

    const tiff = buildTiffExif({ ...(mode === 'edit' && newMeta ? newMeta : {}), orientation });
    let vp8x = chunks.find((c) => c.id === 'VP8X');
    if (vp8x && vp8x.data.length >= 10) {
      // Clear XMP (0x04) and EXIF (0x08), set EXIF only if writing tiff
      vp8x.data[0] = (vp8x.data[0] & ~0x0C) | (tiff ? 0x08 : 0);
    } else if (tiff) {
      const dims = getWebpDimensions(chunks);
      if (dims) {
        const d = new Uint8Array(10);
        const hasAlpha = chunks.some((c) => c.id === 'ALPH' || (c.id === 'VP8L' && c.data.length >= 5 && (c.data[4] & 0x10)));
        d[0] = 0x08 | (hasAlpha ? 0x10 : 0);
        const wm = dims.w - 1, hm = dims.h - 1;
        d[4] = wm & 255; d[5] = (wm >>> 8) & 255; d[6] = (wm >>> 16) & 255;
        d[7] = hm & 255; d[8] = (hm >>> 8) & 255; d[9] = (hm >>> 16) & 255;
        chunks.unshift({ id: 'VP8X', data: d });
      }
    }
    if (tiff) chunks.push({ id: 'EXIF', data: tiff });

    const body = [];
    for (const c of chunks) {
      body.push(fourCC(c.id), u32le(c.data.length), c.data);
      if (c.data.length % 2 === 1) body.push(new Uint8Array([0]));
    }
    const bodyBuf = concatU8(body);
    return concatU8([fourCC('RIFF'), u32le(4 + bodyBuf.length), fourCC('WEBP'), bodyBuf]);
  }

  // =========================================================================
  // 5. MP3 ENGINE (ID3v2.3 / ID3v2.4 / ID3v1 Lossless Parser, Strip & Writer)
  // =========================================================================
  function decodeId3Text(bytes, enc) {
    if (!bytes.length) return '';
    try {
      if (enc === 0) return tdLatin1.decode(bytes).replace(/\0+$/, '').trim();
      if (enc === 3) return tdUtf8.decode(bytes).replace(/\0+$/, '').trim();
      if (enc === 1 || enc === 2) {
        let off = 0;
        let isBe = enc === 2;
        if (bytes.length >= 2) {
          if (bytes[0] === 0xFF && bytes[1] === 0xFE) { isBe = false; off = 2; }
          else if (bytes[0] === 0xFE && bytes[1] === 0xFF) { isBe = true; off = 2; }
        }
        const td = new TextDecoder(isBe ? 'utf-16be' : 'utf-16le', { fatal: false });
        return td.decode(bytes.subarray(off)).replace(/\0+$/, '').trim();
      }
    } catch {}
    return tdUtf8.decode(bytes).replace(/\0+$/, '').trim();
  }

  function encodeUtf16LeWithBom(str) {
    const s = String(str);
    const out = new Uint8Array(2 + s.length * 2);
    out[0] = 0xFF; out[1] = 0xFE;
    for (let i = 0; i < s.length; i++) {
      const code = s.charCodeAt(i);
      out[2 + i * 2] = code & 255;
      out[2 + i * 2 + 1] = (code >>> 8) & 255;
    }
    return out;
  }

  function readSyncSafe32(u8, off) {
    return ((u8[off] & 0x7F) << 21) | ((u8[off + 1] & 0x7F) << 14) | ((u8[off + 2] & 0x7F) << 7) | (u8[off + 3] & 0x7F);
  }
  function writeSyncSafe32(n) {
    return new Uint8Array([(n >>> 21) & 0x7F, (n >>> 14) & 0x7F, (n >>> 7) & 0x7F, n & 0x7F]);
  }

  const ID3_V22 = {
    TT2: 'TIT2', TP1: 'TPE1', TAL: 'TALB', TYE: 'TYER', TCO: 'TCON', TRK: 'TRCK',
    TSS: 'TSSE', TCR: 'TCOP', TDA: 'TDAT', COM: 'COMM', PIC: 'APIC'
  };
  const imageMime = (b) => (b[0] === 0x89 && b[1] === 0x50 ? 'image/png' : b[0] === 0x47 && b[1] === 0x49 ? 'image/gif' : 'image/jpeg');

  function parseMp3Meta(u8) {
    const meta = {};
    const extras = [];
    let cover = null;
    let dayMonth = '';

    if (u8.length >= 10 && u8[0] === 0x49 && u8[1] === 0x44 && u8[2] === 0x33) {
      const ver = u8[3];
      const flags = u8[5];
      // "Unsynchronised" tags have a 00 inserted after each FF.
      const resync = (b) => b.filter((v, i) => !(v === 0 && i > 0 && b[i - 1] === 0xFF));
      let tag = u8.subarray(0, Math.min(u8.length, 10 + readSyncSafe32(u8, 6)));
      if ((flags & 0x80) && ver < 4) tag = resync(tag);
      const end = tag.length;
      const idLen = ver === 2 ? 3 : 4;
      const headLen = ver === 2 ? 6 : 10;
      let off = 10;
      if ((flags & 0x40) && ver > 2) {
        // Extended header
        const extSz = ver === 4 ? readSyncSafe32(tag, off) : readU32(tag, off, false);
        off += ver === 4 ? extSz : (extSz + 4);
      }
      while (off + headLen <= end && tag[off] !== 0) {
        let id = tdLatin1.decode(tag.subarray(off, off + idLen));
        if (!/^[A-Z0-9]+$/.test(id)) break;
        const fsz = ver === 4 ? readSyncSafe32(tag, off + 4)
          : ver === 2 ? ((tag[off + 3] << 16) | (tag[off + 4] << 8) | tag[off + 5])
            : readU32(tag, off + 4, false);
        const fStart = off + headLen;
        const fEnd = fStart + fsz;
        if (fEnd > end) break;
        let body = tag.subarray(fStart, fEnd);
        if (ver === 2) id = ID3_V22[id] || id;
        if (ver === 4 && (tag[off + 9] & 0x01)) body = body.subarray(4);
        if (ver === 4 && (tag[off + 9] & 0x02)) body = resync(body);
        if (id.startsWith('T') && body.length > 1) {
          const val = decodeId3Text(body.subarray(1), body[0]);
          if (id === 'TIT2') meta.title = val;
          else if (id === 'TPE1') meta.artist = val;
          else if (id === 'TALB') meta.album = val;
          else if (id === 'TDAT') { if (/^\d{4}$/.test(val)) dayMonth = `-${val.slice(2)}-${val.slice(0, 2)}`; }
          else if (id === 'TYER' || id === 'TDRC') meta.year = val.slice(0, 10);
          else if (id === 'TCON') meta.genre = val;
          else if (id === 'TRCK') meta.track = val;
          else if (id === 'TSSE') meta.software = val;
          else if (id === 'TCOP') meta.copyright = val;
          else extras.push(`ID3:${id}`);
        } else if (id === 'COMM' && body.length > 4) {
          const enc = body[0];
          const isUtf16 = enc === 1 || enc === 2;
          let p = 4;
          if (isUtf16) {
            while (p + 1 < body.length && !(body[p] === 0 && body[p + 1] === 0)) p += 2;
            p += 2;
          } else {
            const nul = body.indexOf(0, p);
            p = nul >= 0 ? nul + 1 : p;
          }
          if (p < body.length) meta.comment = decodeId3Text(body.subarray(p), enc);
        } else if (id === 'APIC' && body.length > 10 && !cover) {
          const enc = body[0];
          // v2.2 has a fixed 3-letter format instead of a terminated MIME type.
          const mimeEnd = ver === 2 ? 3 : body.indexOf(0, 1);
          if (mimeEnd >= 1) {
            let p = mimeEnd + 2; // skip pic type
            if (enc === 1 || enc === 2) {
              while (p + 1 < body.length && !(body[p] === 0 && body[p + 1] === 0)) p += 2;
              p += 2;
            } else {
              const nul = body.indexOf(0, p);
              p = nul >= 0 ? nul + 1 : p;
            }
            if (p < body.length) {
              const bytes = new Uint8Array(body.subarray(p));
              cover = { mime: imageMime(bytes), bytes };
            }
          }
        }
        off = fEnd;
      }
      if (dayMonth && /^\d{4}$/.test(meta.year || '')) meta.year += dayMonth;
    }
    if (stripMp3AudioPayload(u8, true)) extras.push('APE');

    // ID3v1 fallback at EOF
    if (u8.length >= 128 && readFourCC(u8, u8.length - 128).startsWith('TAG')) {
      const base = u8.length - 128;
      const v1 = (s, l) => decodeText(u8.subarray(base + s, base + s + l)).replace(/\0[^]*$/, '').trim();
      meta.title = meta.title || v1(3, 30);
      meta.artist = meta.artist || v1(33, 30);
      meta.album = meta.album || v1(63, 30);
      meta.year = meta.year || v1(93, 4);
      meta.comment = meta.comment || v1(97, 28);
      extras.push('ID3v1');
    }
    return { meta, extras, cover };
  }

  function stripMp3AudioPayload(u8, onlyFindApe) {
    let start = 0;
    while (start + 10 <= u8.length && u8[start] === 0x49 && u8[start + 1] === 0x44 && u8[start + 2] === 0x33) {
      const sz = readSyncSafe32(u8, start + 6);
      const footer = (u8[start + 5] & 0x10) ? 10 : 0;
      start += 10 + sz + footer;
    }
    let end = u8.length;
    if (end - start >= 128 && u8[end - 128] === 0x54 && u8[end - 127] === 0x41 && u8[end - 126] === 0x47) {
      end -= 128;
    }
    // APE tag (footer just before the ID3v1 one)
    if (end - start >= 32 && startsWithText(u8, end - 32, 'APETAGEX')) {
      const size = readU32(u8, end - 20, true) + ((u8[end - 9] & 0x80) ? 32 : 0);
      if (size >= 32 && size <= end - start) {
        if (onlyFindApe) return true;
        end -= size;
      }
    }
    if (onlyFindApe) return false;
    return u8.subarray(start, Math.max(start, end));
  }

  function processMp3(u8, mode, newMeta, coverOpt) {
    const audio = stripMp3AudioPayload(u8);
    if (mode !== 'edit' || !newMeta) return new Uint8Array(audio);

    const frames = [];
    const addTextFrame = (id, val) => {
      if (!val) return;
      const body = concatU8([new Uint8Array([0x01]), encodeUtf16LeWithBom(val)]);
      frames.push(fourCC(id), u32be(body.length), new Uint8Array([0, 0]), body);
    };
    addTextFrame('TIT2', newMeta.title);
    addTextFrame('TPE1', newMeta.artist);
    addTextFrame('TALB', newMeta.album);
    const ymd = /^(\d{4})-(\d{2})-(\d{2})/.exec(newMeta.year || '');
    addTextFrame('TYER', ymd ? ymd[1] : newMeta.year);
    if (ymd) addTextFrame('TDAT', ymd[3] + ymd[2]);
    addTextFrame('TCON', newMeta.genre);
    addTextFrame('TRCK', newMeta.track);
    addTextFrame('TSSE', newMeta.software);
    addTextFrame('TCOP', newMeta.copyright);
    if (newMeta.comment) {
      const body = concatU8([
        new Uint8Array([0x01]),
        te.encode('eng'),
        new Uint8Array([0xFF, 0xFE, 0x00, 0x00]),
        encodeUtf16LeWithBom(newMeta.comment)
      ]);
      frames.push(fourCC('COMM'), u32be(body.length), new Uint8Array([0, 0]), body);
    }
    if (coverOpt && coverOpt.bytes && coverOpt.bytes.length) {
      const mime = te.encode(coverOpt.mime || 'image/jpeg');
      const body = concatU8([new Uint8Array([0x00]), mime, new Uint8Array([0x00, 0x03, 0x00]), coverOpt.bytes]);
      frames.push(fourCC('APIC'), u32be(body.length), new Uint8Array([0, 0]), body);
    }

    if (!frames.length) return new Uint8Array(audio);
    const frameBuf = concatU8(frames);
    const header = concatU8([te.encode('ID3'), new Uint8Array([3, 0, 0]), writeSyncSafe32(frameBuf.length)]);
    return concatU8([header, frameBuf, audio]);
  }

  // =========================================================================
  // 6. WAV ENGINE (RIFF LIST INFO Lossless Parser, Strip & Writer)
  // =========================================================================
  const WAV_MAP = {
    INAM: 'title', IART: 'artist', IPRD: 'album', ICRD: 'year',
    IGNR: 'genre', ICMT: 'comment', ICOP: 'copyright', ISFT: 'software', ITRK: 'track'
  };

  // bext / iXML / cart: author, place, date and time of the recording
  const WAV_META_CHUNKS = ['id3 ', 'ID3 ', '_PMX', 'bext', 'iXML', 'axml', 'cart'];

  function parseWavMeta(u8) {
    const meta = {};
    const extras = [];
    if (u8.length < 12 || readFourCC(u8, 0) !== 'RIFF' || readFourCC(u8, 8) !== 'WAVE') return { meta, extras };
    let off = 12;
    while (off + 8 <= u8.length) {
      const id = readFourCC(u8, off);
      const sz = readU32(u8, off + 4, true);
      const start = off + 8;
      const end = start + sz;
      if (end > u8.length) break;
      if (id === 'LIST' && sz >= 4 && readFourCC(u8, start) === 'INFO') {
        let p = start + 4;
        while (p + 8 <= end) {
          const sid = readFourCC(u8, p);
          const ssz = readU32(u8, p + 4, true);
          const sEnd = p + 8 + ssz;
          if (sEnd > end) break;
          const val = decodeText(u8.subarray(p + 8, sEnd)).replace(/\0+$/, '').trim();
          if (WAV_MAP[sid]) meta[WAV_MAP[sid]] = val;
          else if (val) extras.push(`WAV:${sid}`);
          p = sEnd + (ssz % 2);
        }
      } else if (WAV_META_CHUNKS.includes(id)) {
        extras.push(`WAV:${id.trim()}`);
      }
      off = end + (sz % 2);
    }
    return { meta, extras };
  }

  function processWav(u8, mode, newMeta) {
    if (u8.length < 12 || readFourCC(u8, 0) !== 'RIFF' || readFourCC(u8, 8) !== 'WAVE') throw new Error('fichier WAV illisible');
    const parts = [];
    let off = 12;
    while (off + 8 <= u8.length) {
      const id = readFourCC(u8, off);
      const sz = readU32(u8, off + 4, true);
      const start = off + 8;
      const end = start + sz;
      if (end > u8.length) {
        // Cut file, or a recorder that never wrote the final size: the sound is still there.
        parts.push(u8.subarray(off, off + 4), u32le(u8.length - start), u8.subarray(start));
        if ((u8.length - start) % 2 === 1) parts.push(new Uint8Array([0]));
        break;
      }
      const isInfoList = id === 'LIST' && sz >= 4 && readFourCC(u8, start) === 'INFO';
      if (!isInfoList && !WAV_META_CHUNKS.includes(id)) {
        parts.push(u8.subarray(off, end));
        if (sz % 2 === 1) parts.push(new Uint8Array([0]));
      }
      off = end + (sz % 2);
    }
    if (mode === 'edit' && newMeta) {
      const subs = [];
      for (const [four, field] of Object.entries(WAV_MAP)) {
        const val = newMeta[field];
        if (!val) continue;
        const b = concatU8([te.encode(String(val)), new Uint8Array([0])]);
        subs.push(fourCC(four), u32le(b.length), b);
        if (b.length % 2 === 1) subs.push(new Uint8Array([0]));
      }
      if (subs.length) {
        const infoBody = concatU8([fourCC('INFO'), ...subs]);
        parts.push(fourCC('LIST'), u32le(infoBody.length), infoBody);
        if (infoBody.length % 2 === 1) parts.push(new Uint8Array([0]));
      }
    }
    const body = concatU8(parts);
    return concatU8([fourCC('RIFF'), u32le(4 + body.length), fourCC('WAVE'), body]);
  }

  // =========================================================================
  // 7. MP4 / MOV / M4V / M4A ENGINE (ISO-BMFF Lossless Strip & Edit + stco/co64)
  // =========================================================================
  function parseIso6709(str) {
    const m = String(str || '').match(/^([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)/);
    if (!m) return null;
    const lat = parseFloat(m[1]);
    const lon = parseFloat(m[2]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    return { gpsLat: lat.toFixed(6), gpsLon: lon.toFixed(6) };
  }

  function formatIso6709(latStr, lonStr) {
    const lat = parseFloat(String(latStr).replace(',', '.'));
    const lon = parseFloat(String(lonStr).replace(',', '.'));
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return '';
    const fLat = (lat >= 0 ? '+' : '-') + Math.abs(lat).toFixed(6).padStart(9, '0');
    const fLon = (lon >= 0 ? '+' : '-') + Math.abs(lon).toFixed(6).padStart(10, '0');
    return `${fLat}${fLon}/`;
  }

  function iterBoxes(u8, start, end) {
    const boxes = [];
    let off = start;
    while (off + 8 <= end) {
      let sz = readU32(u8, off, false);
      const type = readFourCC(u8, off + 4);
      let hdr = 8;
      if (sz === 1 && off + 16 <= end) {
        const hi = readU32(u8, off + 8, false);
        const lo = readU32(u8, off + 12, false);
        sz = hi * 4294967296 + lo;
        hdr = 16;
      } else if (sz === 0) {
        sz = end - off;
      }
      if (sz < hdr || off + sz > end) break;
      boxes.push({ type, start: off, dataStart: off + hdr, end: off + sz, size: sz, hdr });
      off += sz;
    }
    return boxes;
  }

  const MP4_ILST_MAP = {
    '\xA9nam': 'title', '\xA9ART': 'artist', '\xA9alb': 'album', '\xA9day': 'year',
    '\xA9gen': 'genre', '\xA9cmt': 'comment', '\xA9too': 'software', 'cprt': 'copyright',
    '\xA9mak': 'make', '\xA9mod': 'model', '\xA9swr': 'software'
  };

  // GoPro, DJI and phones store GPS or sensor data in a track of their own.
  function findBox(u8, box, path) {
    for (const type of path) {
      box = box && iterBoxes(u8, box.dataStart, box.end).find((b) => b.type === type);
    }
    return box || null;
  }
  function isMetaTrack(u8, trak) {
    const hdlr = findBox(u8, trak, ['mdia', 'hdlr']);
    return !!hdlr && hdlr.end - hdlr.dataStart >= 12 && readFourCC(u8, hdlr.dataStart + 8) === 'meta';
  }
  /** [start, end] of each chunk of a track in the file. */
  function chunkRanges(u8, trak) {
    const stbl = findBox(u8, trak, ['mdia', 'minf', 'stbl']);
    const stsz = findBox(u8, stbl, ['stsz']), stsc = findBox(u8, stbl, ['stsc']);
    const co = findBox(u8, stbl, ['stco']) || findBox(u8, stbl, ['co64']);
    if (!stsz || !stsc || !co) return [];
    const u = (box, at) => (box.dataStart + at + 4 <= box.end ? readU32(u8, box.dataStart + at, false) : 0);
    const wide = co.type === 'co64';
    const fixed = u(stsz, 4), samples = u(stsz, 8), runs = u(stsc, 4);
    const chunks = Math.min(u(co, 4), Math.floor((co.end - co.dataStart) / 4));
    const out = [];
    for (let c = 0, run = 0, s = 0; c < chunks && s < samples; c++) {
      while (run + 1 < runs && u(stsc, 8 + (run + 1) * 12) <= c + 1) run++;
      const start = wide ? u(co, 8 + c * 8) * 4294967296 + u(co, 12 + c * 8) : u(co, 8 + c * 4);
      let size = 0;
      for (let k = u(stsc, 12 + run * 12); k > 0 && s < samples; k--, s++) size += fixed || u(stsz, 12 + s * 4);
      out.push([start, start + size]);
    }
    return out;
  }

  function parseMp4Meta(u8) {
    const meta = {};
    const extras = [];
    let cover = null;
    const top = iterBoxes(u8, 0, u8.length);
    const moov = top.find((b) => b.type === 'moov');
    if (!moov) return { meta, extras };

    const parseIlst = (start, end) => {
      for (const item of iterBoxes(u8, start, end)) {
        const sub = iterBoxes(u8, item.dataStart, item.end);
        const dataBox = sub.find((s) => s.type === 'data');
        if (dataBox && item.type === 'covr') {
          const bytes = u8.slice(dataBox.dataStart + 8, dataBox.end);
          if (!cover && bytes.length) cover = { mime: imageMime(bytes), bytes };
        } else if (dataBox && item.type === 'trkn') {
          const n = readU16(u8, dataBox.dataStart + 10, false), total = readU16(u8, dataBox.dataStart + 12, false);
          if (n) meta.track = total ? `${n}/${total}` : String(n);
        } else if (dataBox && dataBox.end - dataBox.dataStart > 8) {
          const val = tdUtf8.decode(u8.subarray(dataBox.dataStart + 8, dataBox.end)).replace(/\0+$/, '').trim();
          if (item.type === '\xA9xyz') {
            const g = parseIso6709(val);
            if (g) Object.assign(meta, g);
          } else if (MP4_ILST_MAP[item.type] && val) {
            meta[MP4_ILST_MAP[item.type]] = val;
          } else if (val) {
            extras.push(`MP4:${item.type}`);
          }
        }
      }
    };

    const parseMetaBox = (box) => {
      // Apple/ISO meta can be FullBox (+4) or plain container
      let innerStart = box.dataStart;
      if (box.end - innerStart >= 12) {
        const t1 = readFourCC(u8, innerStart + 4);
        const t2 = readFourCC(u8, innerStart + 8);
        if (!['hdlr', 'keys', 'ilst'].includes(t1) && ['hdlr', 'keys', 'ilst'].includes(t2)) {
          innerStart += 4;
        }
      }
      const children = iterBoxes(u8, innerStart, box.end);
      const keysBox = children.find((c) => c.type === 'keys');
      const ilstBox = children.find((c) => c.type === 'ilst');
      if (keysBox && ilstBox) {
        // QuickTime mdta keys + 1-based ilst
        const keyNames = [];
        let ko = keysBox.dataStart + 8;
        const cnt = keysBox.dataStart + 8 <= keysBox.end ? readU32(u8, keysBox.dataStart + 4, false) : 0;
        for (let i = 0; i < cnt && ko + 8 <= keysBox.end; i++) {
          const ksz = readU32(u8, ko, false);
          if (ksz < 8 || ko + ksz > keysBox.end) break;
          keyNames.push(tdUtf8.decode(u8.subarray(ko + 8, ko + ksz)));
          ko += ksz;
        }
        for (const item of iterBoxes(u8, ilstBox.dataStart, ilstBox.end)) {
          const idx = readU32(u8, item.start + 4, false);
          const kName = keyNames[idx - 1] || '';
          const dataBox = iterBoxes(u8, item.dataStart, item.end).find((s) => s.type === 'data');
          if (!dataBox || dataBox.end - dataBox.dataStart <= 8) continue;
          const val = tdUtf8.decode(u8.subarray(dataBox.dataStart + 8, dataBox.end)).replace(/\0+$/, '').trim();
          if (kName.includes('location.ISO6709')) {
            const g = parseIso6709(val);
            if (g) Object.assign(meta, g);
          } else if (kName.endsWith('.make')) meta.make = val;
          else if (kName.endsWith('.model')) meta.model = val;
          else if (kName.endsWith('.software')) meta.software = val;
          else if (kName.endsWith('.creationdate')) meta.date = val;
          else if (kName.endsWith('.title')) meta.title = val;
          else if (kName.endsWith('.artist') || kName.endsWith('.author')) meta.artist = val;
          else if (kName.endsWith('.copyright')) meta.copyright = val;
          else if (kName.endsWith('.comment')) meta.comment = val;
          else if (kName) extras.push(kName);
        }
      } else if (ilstBox) {
        parseIlst(ilstBox.dataStart, ilstBox.end);
      }
    };

    for (const c of iterBoxes(u8, moov.dataStart, moov.end)) {
      if (c.type === 'mvhd' && c.end - c.dataStart >= 12) {
        const ver = u8[c.dataStart];
        const macSec = ver === 1
          ? readU32(u8, c.dataStart + 8, false)
          : readU32(u8, c.dataStart + 4, false);
        if (macSec > 2082844800) {
          const d = new Date((macSec - 2082844800) * 1000);
          if (!Number.isNaN(d.getTime()) && !meta.date) {
            meta.date = d.toISOString().replace('T', ' ').slice(0, 19).replace(/-/g, ':');
          }
        }
      } else if (c.type === 'meta') {
        parseMetaBox(c);
      } else if (c.type === 'udta') {
        for (const u of iterBoxes(u8, c.dataStart, c.end)) {
          if (u.type === 'meta') {
            parseMetaBox(u);
          } else if (u.type === '\xA9xyz' && u.end - u.dataStart >= 4) {
            const slen = readU16(u8, u.dataStart, false);
            const str = tdUtf8.decode(u8.subarray(u.dataStart + 4, Math.min(u.end, u.dataStart + 4 + slen)));
            const g = parseIso6709(str);
            if (g) Object.assign(meta, g);
          } else if (MP4_ILST_MAP[u.type] && u.end - u.dataStart >= 4) {
            const slen = readU16(u8, u.dataStart, false);
            const val = tdUtf8.decode(u8.subarray(u.dataStart + 4, Math.min(u.end, u.dataStart + 4 + slen))).trim();
            if (val && !meta[MP4_ILST_MAP[u.type]]) meta[MP4_ILST_MAP[u.type]] = val;
          } else if (u.type === 'loci') {
            extras.push('MP4:loci (position)');
          }
        }
      } else if (c.type === 'trak' && isMetaTrack(u8, c)) {
        extras.push('Piste de données (capteurs / GPS)');
      }
    }
    if (top.some((b) => ['uuid', 'jumb', 'c2pa'].includes(b.type))) extras.push('XMP / C2PA');
    return { meta, extras: [...new Set(extras)], cover };
  }

  function makeBox(typeStr, payload) {
    return concatU8([u32be(8 + payload.length), fourCC(typeStr), payload]);
  }

  function buildMp4Udta(newMeta, cover) {
    const ilstItems = [];
    const addIlst = (four, val) => {
      if (!val) return;
      const vBytes = te.encode(String(val));
      const dataBox = makeBox('data', concatU8([new Uint8Array([0, 0, 0, 1, 0, 0, 0, 0]), vBytes]));
      ilstItems.push(makeBox(four, dataBox));
    };
    addIlst('\xA9nam', newMeta.title);
    addIlst('\xA9ART', newMeta.artist);
    addIlst('\xA9alb', newMeta.album);
    addIlst('\xA9day', newMeta.year || (newMeta.date ? newMeta.date.slice(0, 4) : ''));
    addIlst('\xA9gen', newMeta.genre);
    addIlst('\xA9cmt', newMeta.comment);
    addIlst('\xA9too', newMeta.software);
    addIlst('cprt', newMeta.copyright);
    addIlst('\xA9mak', newMeta.make);
    addIlst('\xA9mod', newMeta.model);

    const trk = /^(\d+)(?:\s*\/\s*(\d+))?/.exec(newMeta.track || '');
    if (trk) {
      ilstItems.push(makeBox('trkn', makeBox('data', concatU8([new Uint8Array(10), u16be(+trk[1]), u16be(+(trk[2] || 0)), new Uint8Array(2)]))));
    }
    if (cover && cover.bytes && cover.bytes.length) {
      const type = cover.mime === 'image/png' ? 14 : 13;
      ilstItems.push(makeBox('covr', makeBox('data', concatU8([u32be(type), new Uint8Array(4), cover.bytes]))));
    }

    const isoGps = (newMeta.gpsLat !== '' && newMeta.gpsLon !== '') ? formatIso6709(newMeta.gpsLat, newMeta.gpsLon) : '';
    if (isoGps) addIlst('\xA9xyz', isoGps);

    if (!ilstItems.length && !isoGps) return null;

    const udtaParts = [];
    if (ilstItems.length) {
      const hdlr = makeBox('hdlr', concatU8([
        new Uint8Array(8), fourCC('mdir'), fourCC('appl'), new Uint8Array(9)
      ]));
      const ilst = makeBox('ilst', concatU8(ilstItems));
      const metaBox = makeBox('meta', concatU8([new Uint8Array(4), hdlr, ilst]));
      udtaParts.push(metaBox);
    }
    if (isoGps) {
      const gpsBytes = te.encode(isoGps);
      // Direct QuickTime ©xyz atom (length uint16 + lang 0x15C7 + UTF-8 ISO6709)
      udtaParts.push(makeBox('\xA9xyz', concatU8([u16be(gpsBytes.length), u16be(0x15C7), gpsBytes])));
    }
    return makeBox('udta', concatU8(udtaParts));
  }

  function patchMp4MoovTimestampsAndOffsets(moovBytes, delta, targetMacSec, movedFrom) {
    // Recursively walk moov container boxes to:
    // 1) update/zero creation & modification timestamps in mvhd/tkhd/mdhd
    // 2) shift by delta the stco / co64 chunk offsets that lie after movedFrom
    const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts']);
    const walk = (start, end) => {
      for (const b of iterBoxes(moovBytes, start, end)) {
        if (CONTAINERS.has(b.type)) {
          walk(b.dataStart, b.end);
        } else if ((b.type === 'mvhd' || b.type === 'tkhd' || b.type === 'mdhd') && b.end - b.dataStart >= 12) {
          const ver = moovBytes[b.dataStart];
          const sec = targetMacSec || 0;
          if (ver === 0) {
            const b4 = u32be(sec);
            moovBytes.set(b4, b.dataStart + 4);
            moovBytes.set(b4, b.dataStart + 8);
          } else if (ver === 1 && b.end - b.dataStart >= 20) {
            moovBytes.fill(0, b.dataStart + 4, b.dataStart + 20);
            moovBytes.set(u32be(sec), b.dataStart + 8);
            moovBytes.set(u32be(sec), b.dataStart + 16);
          }
        } else if (delta !== 0 && b.type === 'stco' && b.end - b.dataStart >= 8) {
          const cnt = readU32(moovBytes, b.dataStart + 4, false);
          for (let i = 0; i < cnt; i++) {
            const pos = b.dataStart + 8 + i * 4;
            if (pos + 4 > b.end) break;
            const v = readU32(moovBytes, pos, false);
            if (v < movedFrom) continue;
            if (v + delta > 0xFFFFFFFF) throw new Error('vidéo trop volumineuse pour y ajouter des informations');
            moovBytes.set(u32be(v + delta), pos);
          }
        } else if (delta !== 0 && b.type === 'co64' && b.end - b.dataStart >= 8) {
          const cnt = readU32(moovBytes, b.dataStart + 4, false);
          for (let i = 0; i < cnt; i++) {
            const pos = b.dataStart + 8 + i * 8;
            if (pos + 8 > b.end) break;
            const hi = readU32(moovBytes, pos, false);
            const lo = readU32(moovBytes, pos + 4, false);
            const v = hi * 4294967296 + lo;
            if (v < movedFrom) continue;
            const nv = v + delta;
            moovBytes.set(u32be(Math.floor(nv / 4294967296)), pos);
            moovBytes.set(u32be(nv >>> 0), pos + 4);
          }
        }
      }
    };
    walk(0, moovBytes.length);
  }

  function processMp4(u8, mode, newMeta, coverOpt, keepTopMeta) {
    const top = iterBoxes(u8, 0, u8.length);
    const moovIdx = top.findIndex((b) => b.type === 'moov');
    if (moovIdx < 0) throw new Error('structure vidéo introuvable, fichier incomplet ou non pris en charge');
    const fragmented = top.some((b) => b.type === 'moof');

    const moov = top[moovIdx];
    const isMeta = (b) => ['udta', 'meta', 'uuid', 'jumb', 'c2pa'].includes(b.type);
    const keptChildren = [];
    for (const c of iterBoxes(u8, moov.dataStart, moov.end)) {
      if (isMeta(c)) continue;
      if (c.type === 'trak') {
        if (!fragmented && isMetaTrack(u8, c)) {
          // Blank the samples too: they would stay readable in the file.
          const ranges = chunkRanges(u8, c);
          u8 = u8.slice();
          for (const [a, b] of ranges) u8.fill(0, a, Math.min(b, u8.length));
          continue;
        }
        const inner = iterBoxes(u8, c.dataStart, c.end).filter((b) => !isMeta(b));
        keptChildren.push(makeBox('trak', concatU8(inner.map((b) => u8.subarray(b.start, b.end)))));
        continue;
      }
      keptChildren.push(u8.subarray(c.start, c.end));
    }
    if (mode === 'edit' && newMeta) {
      const udta = buildMp4Udta(newMeta, coverOpt);
      if (udta) keptChildren.push(udta);
    }
    const newMoov = makeBox('moov', concatU8(keptChildren));

    // Freed space becomes a blank "free" box, so that nothing moves in the file:
    // positions are stored in many places (stco, moof, sidx, mfra).
    const blank = (size) => makeBox('free', new Uint8Array(size - 8));
    const delta = newMoov.length - moov.size;
    const hasMediaAfter = top.slice(moovIdx + 1).some((b) => b.type === 'mdat');
    if (delta > 0 && fragmented) throw new Error('vidéo fragmentée : l’ajout d’informations n’est pas pris en charge');
    const outTop = [];
    top.forEach((b, i) => {
      if (i === moovIdx) {
        outTop.push(newMoov);
        if (hasMediaAfter && delta <= -8) outTop.push(blank(-delta));
      } else if ((isMeta(b) && !(keepTopMeta && b.type === 'meta')) || ((b.type === 'free' || b.type === 'skip') && b.size < 1e8)) {
        outTop.push(blank(b.size));
      } else {
        outTop.push(u8.subarray(b.start, b.end));
      }
    });
    // A cut file ends with an incomplete box: keep it.
    const last = top[top.length - 1];
    if (last.end < u8.length) outTop.push(u8.subarray(last.end));

    // Optional date -> Mac epoch 1904
    let targetMacSec = 0;
    const date = mode === 'edit' && newMeta ? normalizeDate(newMeta.date) : '';
    if (date) {
      const zone = /\d:\d{2}(?::\d{2})?(?:\.\d+)?([+-]\d{2}):?(\d{2})$/.exec(String(newMeta.date).trim());
      const iso = date.replace(/^(\d{4}):(\d{2}):(\d{2}) /, '$1-$2-$3T') + (zone ? `${zone[1]}:${zone[2]}` : 'Z');
      const ts = Date.parse(iso);
      if (Number.isFinite(ts)) targetMacSec = Math.max(0, Math.floor(ts / 1000) + 2082844800);
    }
    const shift = hasMediaAfter && delta <= -8 ? 0 : delta;
    patchMp4MoovTimestampsAndOffsets(newMoov, shift, targetMacSec, moov.start);
    return concatU8(outTop);
  }

  // =========================================================================
  // 7b. HEIC / HEIF / AVIF (items of the 'meta' box) - cleaning only
  // =========================================================================
  // Lists the items that hold information instead of a picture, with their place in the file.
  function readHeifItems(u8, metaBox) {
    const kids = iterBoxes(u8, metaBox.dataStart + 4, metaBox.end);
    const kid = (t) => kids.find((b) => b.type === t);
    const iinf = kid('iinf'), iloc = kid('iloc'), idat = kid('idat');
    const u16 = (o) => readU16(u8, o, false), u32 = (o) => readU32(u8, o, false);
    const infos = [];
    if (iinf) {
      const head = u8[iinf.dataStart] === 0 ? 6 : 8;
      for (const b of iterBoxes(u8, iinf.dataStart + head, iinf.end)) {
        if (b.type !== 'infe') continue;
        const ver = u8[b.dataStart];
        let o = b.dataStart + 4;
        const id = ver >= 3 ? u32(o) : u16(o);
        o += (ver >= 3 ? 4 : 2) + 2;
        const type = ver >= 2 ? readFourCC(u8, o) : 'mime';
        if (ver >= 2) o += 4;
        // name\0, then the content type of 'mime' items
        const nul = u8.indexOf(0, o);
        const mime = type === 'mime' && nul >= 0 && nul < b.end ? tdLatin1.decode(u8.subarray(nul + 1, b.end)).split('\0')[0] : '';
        infos.push({ id, type, box: b, priv: ['Exif', 'uri ', 'jumb', 'c2pa'].includes(type) || (type === 'mime' && !/^image\//.test(mime)) });
      }
    }
    const locs = [];
    if (iloc) {
      const ver = u8[iloc.dataStart];
      const a = u8[iloc.dataStart + 4], b = u8[iloc.dataStart + 5];
      const [offSz, lenSz, baseSz, idxSz] = [a >> 4, a & 15, b >> 4, ver ? b & 15 : 0];
      const num = (o, n) => { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + u8[o + i]; return v; };
      let o = iloc.dataStart + 6;
      let count = ver < 2 ? u16(o) : u32(o);
      o += ver < 2 ? 2 : 4;
      for (; count > 0 && o < iloc.end; count--) {
        const start = o;
        const id = ver < 2 ? u16(o) : u32(o);
        o += ver < 2 ? 2 : 4;
        const method = ver ? u16(o) & 15 : 0;
        if (ver) o += 2;
        o += 2;
        const base = num(o, baseSz);
        o += baseSz;
        const n = u16(o);
        o += 2;
        const extents = [];
        for (let k = 0; k < n && o < iloc.end; k++) {
          o += idxSz;
          const at = base + num(o, offSz) + (method === 1 && idat ? idat.dataStart : 0);
          const len = num(o + offSz, lenSz);
          o += offSz + lenSz;
          if (method < 2) extents.push([at, len || u8.length - at]);
        }
        locs.push({ id, start, end: o, extents });
      }
    }
    return { kids, infos, locs };
  }

  const heifMetaBox = (u8) => iterBoxes(u8, 0, u8.length).find((b) => b.type === 'meta');

  function parseHeifMeta(u8) {
    const meta = {}, extras = [];
    const box = heifMetaBox(u8);
    if (box) {
      const { infos, locs } = readHeifItems(u8, box);
      for (const it of infos.filter((x) => x.priv)) {
        const ext = (locs.find((l) => l.id === it.id) || { extents: [] }).extents[0];
        if (it.type === 'Exif' && ext) {
          const sub = u8.subarray(ext[0], ext[0] + ext[1]);
          Object.assign(meta, parseTiffExif(sub, 4 + readU32(sub, 0, false)));
        } else extras.push(it.type === 'mime' ? 'XMP Adobe' : it.type === 'Exif' ? 'EXIF' : `HEIF:${it.type.trim()}`);
      }
    }
    delete meta.orientation; // the picture is turned by its own properties, not by EXIF
    if (iterBoxes(u8, 0, u8.length).some((b) => b.type === 'uuid' || b.type === 'jumb')) extras.push('C2PA / JUMBF');
    if (iterBoxes(u8, 0, u8.length).some((b) => b.type === 'moov')) {
      const seq = parseMp4Meta(u8);
      extras.push(...seq.extras, ...Object.keys(seq.meta).map((k) => `MP4:${k}`));
    }
    return { meta, extras: [...new Set(extras)] };
  }

  function processHeif(u8, mode) {
    if (mode === 'edit') throw new Error('pour les photos HEIC et AVIF, seul l’effacement est possible');
    const box = heifMetaBox(u8);
    if (!box) throw new Error('structure HEIC / AVIF introuvable');
    const { kids, infos, locs } = readHeifItems(u8, box);
    const gone = new Set(infos.filter((x) => x.priv).map((x) => x.id));
    u8 = u8.slice();
    // Two items may share bytes: never blank those of a picture.
    const kept = locs.filter((l) => !gone.has(l.id)).flatMap((l) => l.extents);
    for (const [a, n] of locs.filter((l) => gone.has(l.id)).flatMap((l) => l.extents)) {
      if (kept.some(([b, m]) => a < b + m && b < a + n)) throw new Error('structure HEIC / AVIF non prise en charge');
      u8.fill(0, a, a + n);
    }
    const bytes = (a, b) => u8.subarray(a, b);
    const idNum = (o, wide) => (wide ? readU32(u8, o, false) : readU16(u8, o, false));
    const rebuild = (b) => {
      const d = b.dataStart, wide = u8[d];
      if (b.type === 'iinf') {
        const left = infos.filter((x) => !gone.has(x.id));
        return makeBox('iinf', concatU8([bytes(d, d + 4), wide ? u32be(left.length) : u16be(left.length), ...left.map((x) => bytes(x.box.start, x.box.end))]));
      }
      if (b.type === 'iloc') {
        const left = locs.filter((x) => !gone.has(x.id));
        return makeBox('iloc', concatU8([bytes(d, d + 6), wide < 2 ? u16be(left.length) : u32be(left.length), ...left.map((x) => bytes(x.start, x.end))]));
      }
      if (b.type === 'iref') {
        const refs = iterBoxes(u8, d + 4, b.end).filter((r) => {
          const step = wide ? 4 : 2;
          if (gone.has(idNum(r.dataStart, wide))) return false;
          const n = readU16(u8, r.dataStart + step, false);
          for (let i = 0; i < n; i++) if (gone.has(idNum(r.dataStart + step + 2 + i * step, wide))) return false;
          return true;
        });
        return refs.length ? makeBox('iref', concatU8([bytes(d, d + 4), ...refs.map((r) => bytes(r.start, r.end))])) : new Uint8Array(0);
      }
      return b.type === 'uuid' ? new Uint8Array(0) : bytes(b.start, b.end);
    };
    const size = box.size;
    let newMeta = makeBox('meta', concatU8([bytes(box.dataStart, box.dataStart + 4), ...kids.map(rebuild)]));
    const spare = size - newMeta.length;
    // The rest keeps its place: every position in the file stays valid.
    if (spare > 0 && spare < 8) throw new Error('structure HEIC / AVIF non prise en charge');
    if (spare) newMeta = concatU8([newMeta, makeBox('free', new Uint8Array(spare - 8))]);
    const top = iterBoxes(u8, 0, u8.length);
    const KEEP = ['ftyp', 'meta', 'mdat', 'moov', 'moof', 'sidx', 'grpl'];
    let out = concatU8(top.map((b) => (b === top.find((x) => x.type === 'meta') ? newMeta
      : KEEP.includes(b.type) ? bytes(b.start, b.end) : makeBox('free', new Uint8Array(b.size - 8)))));
    if (top.some((b) => b.type === 'moov')) out = processMp4(out, 'clean', null, null, true);
    return out;
  }

  // =========================================================================
  // 7c. GIF - cleaning only
  // =========================================================================
  const GIF_KEEP = ['NETSCAPE2.0', 'ANIMEXTS1.0', 'ICCRGBG1012'];
  function gifBlocks(u8) {
    const blocks = [];
    const table = (flags) => (flags & 0x80 ? 3 << ((flags & 7) + 1) : 0);
    let off = 13 + table(u8[10]);
    const head = off;
    const skipSub = (o) => { while (o < u8.length && u8[o]) o += u8[o] + 1; return o + 1; };
    let closed = false;
    while (off < u8.length) {
      const start = off;
      if (u8[off] === 0x3B) { off++; closed = true; break; }
      if (u8[off] === 0x2C) {
        off = skipSub(off + 10 + table(u8[off + 9]) + 1);
        blocks.push({ kind: 'image', start, end: Math.min(off, u8.length) });
      } else if (u8[off] === 0x21) {
        const label = u8[off + 1];
        const app = label === 0xFF ? tdLatin1.decode(u8.subarray(off + 3, off + 14)) : '';
        off = skipSub(off + 2);
        const kind = label === 0xF9 || GIF_KEEP.includes(app) ? 'image' : label === 0xFE ? 'comment' : 'private';
        blocks.push({ kind, app, start, end: Math.min(off, u8.length) });
      } else break;
    }
    return { head, blocks, trailing: closed ? u8.length - off : 0 };
  }
  function parseGifMeta(u8) {
    const meta = {}, extras = [];
    const { blocks, trailing } = gifBlocks(u8);
    for (const b of blocks) {
      if (b.kind === 'comment') {
        const text = decodeText(u8.subarray(b.start + 3, Math.min(b.end - 1, b.start + 3 + u8[b.start + 2]))).trim();
        if (text && !meta.comment) meta.comment = text; else extras.push('Commentaire');
      } else if (b.kind === 'private') {
        extras.push(b.app.startsWith('XMP') ? 'XMP Adobe' : /c2pa/i.test(b.app) ? 'C2PA / JUMBF' : `GIF:${b.app.trim() || 'texte'}`);
      }
    }
    if (trailing) extras.push(`Données après l’image (${formatBytes(trailing)})`);
    return { meta, extras: [...new Set(extras)] };
  }
  function processGif(u8, mode) {
    if (mode === 'edit') throw new Error('pour les images GIF, seul l’effacement est possible');
    const { head, blocks } = gifBlocks(u8);
    return concatU8([u8.subarray(0, head), ...blocks.filter((b) => b.kind === 'image').map((b) => u8.subarray(b.start, b.end)), new Uint8Array([0x3B])]);
  }

  // =========================================================================
  // 7d. AI LABELS written in the information of a file (not in its pixels)
  // =========================================================================
  // Long texts only, so that picture data cannot match by chance.
  const AI_MARKS = [
    [/trainedAlgorithmicMedia|compositeSynthetic|algorithmicMedia|AIGC(?:"|:|&quot;)|AISystemUsed|AIPromptInformation/, 'Étiquette « image générée ou modifiée par IA »'],
    [/c2pa\.(?:claim|assertions|signature|actions|hash)|urn:c2pa:|urn:uuid:[^]{0,80}c2pa/, 'Signature de provenance C2PA (Content Credentials)'],
    [/negative_?prompt|Negative prompt:|Steps: \d+, |"class_type"|sd-metadata|invokeai|CFG scale/i, 'Texte de la demande (prompt) et réglages du générateur'],
    [/Midjourney|DALL[·\-. ]?E|ChatGPT|OpenAI|Stable ?Diffusion|ComfyUI|Adobe Firefly|Made with Google AI|Edited with Google AI|Google Generative AI|Imagen \d|Leonardo\.?Ai|NovelAI|Ideogram|Black Forest Labs/i, 'Nom du générateur IA']
  ];
  function findAiMarks(u8) {
    const found = new Set();
    const STEP = 4 << 20;
    for (let off = 0; off < u8.length; off += STEP) {
      const text = tdLatin1.decode(u8.subarray(off, off + STEP + 256));
      for (const [re, label] of AI_MARKS) if (!found.has(label) && re.test(text)) found.add(label);
    }
    return [...found];
  }

  // =========================================================================
  // 8. UNIFIED FILE KIND DETECTOR & DISPATCHER
  // =========================================================================
  function detectKind(u8, fileName, mimeType) {
    const ext = (String(fileName || '').split('.').pop() || '').toLowerCase();
    const mime = String(mimeType || '').toLowerCase();
    if (u8.length >= 3 && u8[0] === 0xFF && u8[1] === 0xD8 && u8[2] === 0xFF) return { kind: 'jpeg', group: 'photo', ext: 'jpg', mime: 'image/jpeg' };
    if (u8.length >= 8 && u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4E && u8[3] === 0x47) return { kind: 'png', group: 'photo', ext: 'png', mime: 'image/png' };
    if (u8.length >= 12 && readFourCC(u8, 0) === 'RIFF' && readFourCC(u8, 8) === 'WEBP') return { kind: 'webp', group: 'photo', ext: 'webp', mime: 'image/webp' };
    if (u8.length >= 12 && readFourCC(u8, 0) === 'RIFF' && readFourCC(u8, 8) === 'WAVE') return { kind: 'wav', group: 'audio', ext: 'wav', mime: 'audio/wav' };
    if (u8.length >= 13 && /^GIF8[79]a/.test(tdLatin1.decode(u8.subarray(0, 6)))) return { kind: 'gif', group: 'photo', ext: 'gif', mime: 'image/gif' };
    // These pictures share the MP4 container.
    if (u8.length >= 12 && readFourCC(u8, 4) === 'ftyp') {
      const brand = readFourCC(u8, 8);
      if (/^avi[fs]/.test(brand)) return { kind: 'heif', group: 'photo', ext: 'avif', mime: 'image/avif' };
      if (/^(hei|hev|mif1|msf1)/.test(brand)) return { kind: 'heif', group: 'photo', ext: ext === 'avif' ? 'avif' : 'heic', mime: ext === 'avif' ? 'image/avif' : 'image/heic' };
      if (brand.startsWith('crx')) return { kind: 'unsupported', group: 'other', ext, mime }; // raw Canon file
    }
    if (['OggS', 'fLaC'].includes(readFourCC(u8, 0))) return { kind: 'unsupported', group: 'other', ext, mime };
    if (u8.length >= 12 && (readFourCC(u8, 4) === 'ftyp' || readFourCC(u8, 4) === 'moov' || readFourCC(u8, 4) === 'wide')) {
      const isAudio = ext === 'm4a' || mime.startsWith('audio/');
      return { kind: 'mp4', group: isAudio ? 'audio' : 'video', ext: ext || (isAudio ? 'm4a' : 'mp4'), mime: mime || (isAudio ? 'audio/mp4' : 'video/mp4') };
    }
    if (ext === 'mp3' || mime === 'audio/mpeg' || mime === 'audio/mp3' || (u8.length >= 3 && u8[0] === 0x49 && u8[1] === 0x44 && u8[2] === 0x33) || (u8.length >= 2 && u8[0] === 0xFF && (u8[1] & 0xE0) === 0xE0)) {
      return { kind: 'mp3', group: 'audio', ext: 'mp3', mime: 'audio/mpeg' };
    }
    return { kind: 'unsupported', group: 'other', ext, mime };
  }

  function inspectFileBytes(u8, fileName, mimeType) {
    const info = detectKind(u8, fileName, mimeType);
    let parsed = { meta: {}, extras: [], cover: null };
    if (info.kind === 'jpeg') parsed = parseJpegMeta(u8);
    else if (info.kind === 'png') parsed = parsePngMeta(u8);
    else if (info.kind === 'webp') parsed = parseWebpMeta(u8);
    else if (info.kind === 'heif') parsed = parseHeifMeta(u8);
    else if (info.kind === 'gif') parsed = parseGifMeta(u8);
    else if (info.kind === 'mp3') parsed = parseMp3Meta(u8);
    else if (info.kind === 'wav') parsed = parseWavMeta(u8);
    else if (info.kind === 'mp4') parsed = parseMp4Meta(u8);
    // Not editable fields: kept apart so that they are not counted or shown as such.
    const { orientation, hidden, ...meta } = parsed.meta;
    if (hidden) parsed.extras.unshift('EXIF technique (objectif, réglages, miniature…)');
    const ai = info.group === 'photo' || info.group === 'video' ? findAiMarks(u8) : [];
    return { ...info, ...parsed, meta, ai };
  }

  // =========================================================================
  // 8b. POSITION ONLY - the file keeps its size, its picture and everything else
  // =========================================================================
  // Returns true when a position was found in this TIFF block, and removes it in place.
  function wipeTiffGps(b) {
    if (b.length < 14 || (b[0] !== 0x49 && b[0] !== 0x4D)) return false;
    const le = b[0] === 0x49;
    const set16 = (o, v) => { b[o] = le ? v & 255 : v >> 8; b[o + 1] = le ? v >> 8 : v & 255; };
    const ifd = readU32(b, 4, le);
    if (ifd + 2 > b.length) return false;
    const count = readU16(b, ifd, le), end = ifd + 2 + count * 12;
    if (end > b.length) return false;
    const SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];
    for (let i = 0; i < count; i++) {
      const e = ifd + 2 + i * 12;
      if (readU16(b, e, le) !== 0x8825) continue;
      const gps = readU32(b, e + 8, le);
      if (gps + 2 <= b.length) {
        const n = readU16(b, gps, le);
        for (let k = 0; k < n && gps + 14 + k * 12 <= b.length; k++) {
          const g = gps + 2 + k * 12, size = (SIZE[readU16(b, g + 2, le)] || 1) * readU32(b, g + 4, le), at = readU32(b, g + 8, le);
          if (size > 4 && at + size <= b.length) b.fill(0, at, at + size);
        }
        b.fill(0, gps, Math.min(b.length, gps + 2 + n * 12 + 4));
      }
      // The entry leaves the list; what follows it moves up.
      const tail = end + 4 <= b.length ? end + 4 : end;
      b.copyWithin(e, e + 12, tail);
      b.fill(0, tail - 12, tail);
      set16(ifd, count - 1);
      return true;
    }
    return false;
  }

  // XMP repeats the position as text: blanked with spaces, so that no length changes.
  function wipeXmpGps(b) {
    const s = tdLatin1.decode(b);
    let found = false;
    for (const re of [/\s[\w-]+:GPS\w+\s*=\s*("[^"]*"|'[^']*')/g, /<([\w-]+:GPS\w+)\b[^>]*?(\/>|>[^]*?<\/\1\s*>)/g]) {
      for (const m of s.matchAll(re)) { b.fill(0x20, m.index, m.index + m[0].length); found = true; }
    }
    return found;
  }

  const NO_GPS = 'aucune position GPS dans ce fichier, rien à enregistrer';
  function removeGpsOnly(src, info) {
    const u8 = src.slice();
    let found = false;
    const part = (a, b) => u8.subarray(a, b);
    if (info.kind === 'jpeg') {
      const { segs, trailing } = jpegSegments(u8);
      // Phones add other pictures after the first one, each with its own EXIF.
      for (let at = u8.length - trailing; trailing && at + 6 < u8.length; at++) {
        at = u8.indexOf(0x45, at);
        if (at < 0) break;
        if (startsWithText(u8, at, 'Exif\0\0')) found = wipeTiffGps(part(at + 6, Math.min(u8.length, at + 6 + 65527))) || found;
      }
      for (const s of segs) {
        if (s.marker !== 0xE1) continue;
        found = (startsWithText(u8, s.dataStart, 'Exif\0\0') ? wipeTiffGps(part(s.dataStart + 6, s.end)) : wipeXmpGps(part(s.dataStart, s.end))) || found;
      }
    } else if (info.kind === 'png') {
      for (let off = 8; off + 12 <= u8.length;) {
        const len = readU32(u8, off, false), type = readFourCC(u8, off + 4), end = off + 12 + len;
        if (end > u8.length) break;
        const data = part(off + 8, off + 8 + len);
        if (type === 'eXIf' ? wipeTiffGps(data) : type === 'iTXt' && wipeXmpGps(data)) {
          found = true;
          u8.set(u32be(crc32(part(off + 4, off + 8 + len))), off + 8 + len);
        }
        off = end;
      }
    } else if (info.kind === 'webp') {
      for (let off = 12; off + 8 <= u8.length;) {
        const id = readFourCC(u8, off), size = readU32(u8, off + 4, true);
        const data = part(off + 8, Math.min(u8.length, off + 8 + size));
        if (id === 'EXIF') found = wipeTiffGps(startsWithText(data, 0, 'Exif\0\0') ? data.subarray(6) : data) || found;
        else if (id === 'XMP ') found = wipeXmpGps(data) || found;
        off += 8 + size + (size % 2);
      }
    } else if (info.kind === 'heif') {
      const box = heifMetaBox(u8);
      const { infos, locs } = box ? readHeifItems(u8, box) : { infos: [], locs: [] };
      for (const it of infos.filter((x) => x.priv)) {
        const loc = locs.find((l) => l.id === it.id);
        if (!loc || loc.extents.length !== 1) continue;
        const [a, n] = loc.extents[0], data = part(a, a + n);
        if (it.type === 'Exif' && n > 8) found = wipeTiffGps(data.subarray(4 + readU32(data, 0, false))) || found;
        else if (it.type === 'mime') found = wipeXmpGps(data) || found;
      }
    } else if (info.kind === 'mp4') {
      // Boxes holding a position become unused space of the same size.
      const walk = (a, b) => {
        for (const x of iterBoxes(u8, a, b)) {
          if (x.type === '\xA9xyz' || x.type === 'loci') { u8.set(fourCC('free'), x.start + 4); u8.fill(0, x.dataStart, x.end); found = true; }
          else if (['moov', 'udta', 'trak'].includes(x.type)) walk(x.dataStart, x.end);
          else if (x.type === 'meta') {
            const skip = readFourCC(u8, x.dataStart + 4) === 'hdlr' ? 0 : 4;
            const inner = iterBoxes(u8, x.dataStart + skip, x.end), keys = inner.find((k) => k.type === 'keys'), list = inner.find((k) => k.type === 'ilst');
            if (!keys || !list) { walk(x.dataStart + skip, x.end); continue; }
            // iPhone: numbered values, whose names are in a separate list.
            const names = [];
            for (let o = keys.dataStart + 8; o + 8 <= keys.end;) {
              const n = readU32(u8, o, false);
              if (n < 8 || o + n > keys.end) break;
              names.push(tdLatin1.decode(u8.subarray(o + 8, o + n)));
              o += n;
            }
            for (const item of iterBoxes(u8, list.dataStart, list.end)) {
              if (!/\.location\./.test(names[readU32(u8, item.start + 4, false) - 1] || '')) continue;
              for (const d of iterBoxes(u8, item.dataStart, item.end)) if (d.type === 'data') { u8.fill(0x20, d.dataStart + 8, d.end); found = true; }
            }
          } else if (x.type === 'ilst') walk(x.dataStart, x.end);
        }
      };
      walk(0, u8.length);
    } else throw new Error('ce format ne contient pas de position GPS');
    const left = inspectFileBytes(u8, `x.${info.ext}`, info.mime);
    const track = left.extras.some((x) => /GPS/.test(x));
    if (left.meta.gpsLat || left.meta.gpsLon || track) throw new Error('la position ne peut pas être retirée seule de ce fichier : utilisez « Tout effacer »');
    if (!found) throw new Error(NO_GPS);
    return u8;
  }

  const canEdit = (info) => !!info && ['jpeg', 'png', 'webp', 'mp3', 'wav', 'mp4'].includes(info.kind);

  function transformFileBytes(u8, info, mode, newMeta, coverOpt) {
    if (mode === 'gps') return removeGpsOnly(u8, info);
    if (newMeta && newMeta.date && info.kind !== 'mp4') newMeta = { ...newMeta, date: normalizeDate(newMeta.date) || newMeta.date };
    if (info.kind === 'jpeg') return processJpeg(u8, mode, newMeta);
    if (info.kind === 'png') return processPng(u8, mode, newMeta);
    if (info.kind === 'webp') return processWebp(u8, mode, newMeta);
    if (info.kind === 'heif') return processHeif(u8, mode);
    if (info.kind === 'gif') return processGif(u8, mode);
    if (info.kind === 'mp3') return processMp3(u8, mode, newMeta, coverOpt);
    if (info.kind === 'wav') return processWav(u8, mode, newMeta);
    if (info.kind === 'mp4') return processMp4(u8, mode, newMeta, coverOpt);
    throw new Error('format non pris en charge');
  }

  const ENGINE = { inspectFileBytes, transformFileBytes, parseTiffExif, buildTiffExif };
  if (typeof window !== 'undefined') window.__EXIF_ENGINE__ = ENGINE;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = ENGINE;
    return;
  }

  // =========================================================================
  // 9. INTERACTIVE UI (2 Modes: Effacer vs Modifier + Photo / Vidéo / Musique)
  // =========================================================================
  const EMPTY_META = () => ({
    title: '', artist: '', album: '', year: '', genre: '', track: '',
    copyright: '', software: '', comment: '', date: '',
    make: '', model: '', gpsLat: '', gpsLon: ''
  });

  window.renderExifStudio = function renderExifStudio(root, helpers) {
    const { $, $$, showToast, downloadBlob, incrementProcessed, bindDropzone } = helpers;

    root.innerHTML = `
      <div class="exif-mode-bar" style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:16px;">
        <button type="button" class="btn btn-primary" id="exModeClean" style="flex:1 1 220px;justify-content:center;padding:12px 16px;">
          🧹 Effacer les métadonnées
        </button>
        <button type="button" class="btn btn-secondary" id="exModeEdit" style="flex:1 1 220px;justify-content:center;padding:12px 16px;">
          ✏️ Modifier les métadonnées
        </button>
      </div>

      <div class="dropzone" id="exifDrop" style="padding:34px 20px;">
        <input type="file" id="exifInput" accept="image/jpeg,image/png,image/webp,image/gif,image/avif,image/heic,image/heif,.heic,.heif,.avif,video/mp4,video/quicktime,.mov,.m4v,audio/mpeg,.mp3,audio/wav,.wav,audio/mp4,.m4a" multiple />
        <div class="dropzone-title" style="font-size:1.08rem;">Importez vos photos, vidéos ou musiques (1 ou plusieurs fichiers)</div>
        <div class="dropzone-sub">📸 JPG, PNG, WebP, HEIC (iPhone), AVIF, GIF • 🎬 MP4, MOV • 🎵 MP3, WAV, M4A — sans ré-encodage, 0 perte de qualité, 100 % local</div>
      </div>

      <div id="exifWork" style="display:none;margin-top:18px;">
        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:12px;">
          <div style="font-size:0.88rem;font-weight:700;color:var(--text);" id="exBatchSummary">Fichiers chargés</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn btn-sm" id="exAddMoreBtn">+ Ajouter des fichiers</button>
            <button type="button" class="btn btn-sm" id="exClearListBtn">Vider la liste</button>
          </div>
        </div>

        <div class="split-layout" style="align-items:start;">
          <!-- LEFT: File queue -->
          <div class="controls-stack" style="gap:8px;">
            <div id="exFileList" class="file-list" style="max-height:460px;overflow-y:auto;"></div>

            <div id="exCleanActions" class="actions-row" style="margin-top:8px;flex-wrap:wrap;gap:8px;">
              <label style="flex:1 1 100%;display:flex;align-items:center;gap:8px;font-size:0.82rem;color:var(--text-muted);cursor:pointer;">
                <input type="checkbox" id="exNeutralName" checked />
                <span>Renommer aussi les photos et vidéos : leur nom peut révéler la date ou le logiciel</span>
              </label>
              <button type="button" class="btn btn-primary" id="exCleanEachBtn" style="flex:1;">⬇️ Tout effacer (fichiers un par un)</button>
              <button type="button" class="btn btn-secondary" id="exWipeGpsBtn" style="flex:1;" title="L’image et les autres informations ne changent pas">📍 Effacer GPS seul</button>
          <button type="button" class="btn btn-secondary" id="exCleanZipBtn" style="flex:1;display:none;">📦 Tout effacer en .ZIP</button>
              <div style="flex:1 1 100%;font-size:0.78rem;color:var(--text-muted);">Sont effacés : EXIF, GPS, XMP, IPTC, étiquettes IA, signature C2PA et prompt. Un filigrane invisible mêlé aux pixels (SynthID par exemple) n’est pas une métadonnée : il n’est ni détecté ni retiré.</div>
            </div>
          </div>

          <!-- RIGHT: Inspector + Editor -->
          <div class="controls-stack" id="exRightPane">
            <div style="padding:14px;border-radius:12px;border:1px solid var(--border);background:var(--bg-soft);">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;flex-wrap:wrap;">
                <strong style="font-size:0.92rem;" id="exInspectorTitle">Métadonnées détectées</strong>
                <span class="tool-badge" id="exFileKindBadge">MEDIA</span>
              </div>
              <div id="exPreviewWrap" style="margin-bottom:10px;display:none;text-align:center;">
                <img id="exPreviewImg" alt="" style="max-height:130px;max-width:100%;border-radius:8px;border:1px solid var(--border);" />
              </div>
              <div id="exMetaDump" style="font-size:0.83rem;line-height:1.55;color:var(--text-muted);"></div>
            </div>

            <!-- EDIT PANEL (Visible in Edit Mode) -->
            <div id="exNoEdit" style="display:none;padding:14px;border-radius:12px;border:1px solid var(--border);font-size:0.86rem;">Les informations de ce format ne peuvent pas être modifiées. Vous pouvez les effacer, ou n’effacer que la position GPS, avec le mode Effacer.</div>
          <div id="exEditForm" style="display:none;padding:16px;border-radius:12px;border:1px solid var(--border);background:var(--bg-card);">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;flex-wrap:wrap;">
                <strong style="font-size:0.94rem;">✏️ Éditeur complet des métadonnées</strong>
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                        <button type="button" class="btn btn-sm" id="exBlankFieldsBtn">🗑 Vider tous les champs</button>
                </div>
              </div>
              <div style="font-size:0.78rem;color:var(--text-muted);background:var(--bg-soft);border:1px solid var(--border);border-radius:8px;padding:7px 10px;margin-bottom:12px;">
                🛡️ Toutes les autres données cachées (XMP, IPTC, MakerNote, miniature, tags privés) sont automatiquement effacées, ainsi que les tags musicaux absents de ce formulaire (paroles, artiste de l’album, disque…) : seuls les champs remplis ci-dessous sont enregistrés.
              </div>

              <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
                <div class="field"><label>Titre / Description</label><input class="input" id="exFTitle" placeholder="Ex: Vacances, Mon morceau…" /></div>
                <div class="field"><label>Artiste / Auteur</label><input class="input" id="exFArtist" placeholder="Ex: Nom d’artiste ou auteur" /></div>
                <div class="field"><label>Copyright / Droits</label><input class="input" id="exFCopyright" placeholder="Ex: © 2026 Mon Nom" /></div>
                <div class="field"><label>Logiciel / Encodeur</label><input class="input" id="exFSoftware" placeholder="Ex: Toolityy" /></div>
                <div class="field"><label>Date (AAAA:MM:JJ HH:MM:SS)</label><input class="input" id="exFDate" placeholder="2026:11:28 14:30:00" /></div>
                <div class="field"><label>Commentaire</label><input class="input" id="exFComment" placeholder="Note ou commentaire…" /></div>
              </div>

              <!-- PHOTO / VIDEO CAMERA & GPS SECTION -->
              <div id="exSecPhotoVideo" style="margin-top:12px;padding-top:12px;border-top:1px solid var(--border);">
                <div style="font-size:0.82rem;font-weight:700;color:var(--text-muted);margin-bottom:8px;">📸 Appareil &amp; Position GPS (Photo &amp; Vidéo)</div>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
                  <div class="field"><label>Marque de l’appareil</label><input class="input" id="exFMake" placeholder="Ex: Apple, Canon, Sony" /></div>
                  <div class="field"><label>Modèle de l’appareil</label><input class="input" id="exFModel" placeholder="Ex: iPhone 16 Pro, EOS R6" /></div>
                  <div class="field"><label>Latitude GPS</label><input class="input" id="exFGpsLat" placeholder="Ex: 48.8566" /></div>
                  <div class="field"><label>Longitude GPS</label><input class="input" id="exFGpsLon" placeholder="Ex: 2.3522" /></div>
                </div>
              </div>

              <!-- MUSIC / AUDIO SECTION -->
              <div id="exSecMusic" style="margin-top:12px;padding-top:12px;border-top:1px solid var(--border);">
                <div style="font-size:0.82rem;font-weight:700;color:var(--text-muted);margin-bottom:8px;">🎵 Tags Musique &amp; Pochette (MP3, WAV, M4A)</div>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
                  <div class="field"><label>Album</label><input class="input" id="exFAlbum" placeholder="Ex: Mon Album" /></div>
                  <div class="field"><label>Année</label><input class="input" id="exFYear" placeholder="2026" /></div>
                  <div class="field"><label>Genre musical</label><input class="input" id="exFGenre" placeholder="Ex: Rap, Pop, Électro, Jazz" /></div>
                  <div class="field"><label>Numéro de piste</label><input class="input" id="exFTrack" placeholder="Ex: 1/12" /></div>
                </div>
                <div id="exCoverBox" style="margin-top:10px;display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                  <img id="exCoverThumb" alt="" style="width:48px;height:48px;object-fit:cover;border-radius:8px;border:1px solid var(--border);display:none;" />
                  <label class="btn btn-sm" style="cursor:pointer;">
                    🖼 Changer la pochette (MP3, M4A)
                    <input type="file" id="exCoverInput" accept="image/jpeg,image/png" style="display:none;" />
                  </label>
                  <label style="display:flex;align-items:center;gap:6px;font-size:0.82rem;color:var(--text-muted);cursor:pointer;">
                    <input type="checkbox" id="exRemoveCover" />
                    <span>Supprimer la pochette</span>
                  </label>
                </div>
              </div>

              <div class="actions-row" style="margin-top:14px;flex-wrap:wrap;gap:8px;">
                <button type="button" class="btn btn-primary" id="exSaveOneBtn">💾 Enregistrer ce fichier</button>
                <button type="button" class="btn btn-secondary" id="exSaveAllEachBtn" style="display:none;">⬇️ Appliquer à tous (un par un)</button>
                <button type="button" class="btn btn-secondary" id="exSaveAllBtn" style="display:none;">📦 Appliquer à tout le lot (.ZIP)</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    let mode = 'clean'; // 'clean' | 'edit'
    const showEditForm = () => {
      const it = getActive(), on = mode === 'edit' && !!it;
      $('#exEditForm', root).style.display = on && canEdit(it.info) ? 'block' : 'none';
      $('#exNoEdit', root).style.display = on && !canEdit(it.info) ? 'block' : 'none';
    };
    let items = []; // { id, file, bytes, info, editedMeta, customCover, removeCover, previewUrl }
    let activeId = null;

    const getActive = () => items.find((x) => x.id === activeId) || items[0] || null;

    function tr(s) {
      return window.AntiReseauI18n && window.AntiReseauI18n.translateText
        ? window.AntiReseauI18n.translateText(s)
        : s;
    }

    function setMode(nextMode) {
      mode = nextMode;
      const bClean = $('#exModeClean', root);
      const bEdit = $('#exModeEdit', root);
      bClean.className = mode === 'clean' ? 'btn btn-primary' : 'btn btn-secondary';
      bEdit.className = mode === 'edit' ? 'btn btn-primary' : 'btn btn-secondary';
      $('#exCleanActions', root).style.display = mode === 'clean' ? 'flex' : 'none';
      showEditForm();
      if (mode === 'edit' && getActive()) loadFormFromItem(getActive());
    }

    $('#exModeClean', root).addEventListener('click', () => setMode('clean'));
    $('#exModeEdit', root).addEventListener('click', () => setMode('edit'));

    function readFormMeta() {
      return {
        title: $('#exFTitle', root).value.trim(),
        artist: $('#exFArtist', root).value.trim(),
        copyright: $('#exFCopyright', root).value.trim(),
        software: $('#exFSoftware', root).value.trim(),
        date: $('#exFDate', root).value.trim(),
        comment: $('#exFComment', root).value.trim(),
        make: $('#exFMake', root).value.trim(),
        model: $('#exFModel', root).value.trim(),
        gpsLat: $('#exFGpsLat', root).value.trim(),
        gpsLon: $('#exFGpsLon', root).value.trim(),
        album: $('#exFAlbum', root).value.trim(),
        year: $('#exFYear', root).value.trim(),
        genre: $('#exFGenre', root).value.trim(),
        track: $('#exFTrack', root).value.trim()
      };
    }

    function loadFormFromItem(it) {
      showEditForm();
      const m = it.editedMeta;
      $('#exFTitle', root).value = m.title || '';
      $('#exFArtist', root).value = m.artist || '';
      $('#exFCopyright', root).value = m.copyright || '';
      $('#exFSoftware', root).value = m.software || '';
      $('#exFDate', root).value = m.date || '';
      $('#exFComment', root).value = m.comment || '';
      $('#exFMake', root).value = m.make || '';
      $('#exFModel', root).value = m.model || '';
      $('#exFGpsLat', root).value = m.gpsLat || '';
      $('#exFGpsLon', root).value = m.gpsLon || '';
      $('#exFAlbum', root).value = m.album || '';
      $('#exFYear', root).value = m.year || '';
      $('#exFGenre', root).value = m.genre || '';
      $('#exFTrack', root).value = m.track || '';

      $('#exSecPhotoVideo', root).style.display = (it.info.group === 'photo' || it.info.group === 'video') ? 'block' : 'none';
      $('#exSecMusic', root).style.display = (it.info.group === 'audio' || it.info.group === 'video') ? 'block' : 'none';
      $('#exCoverBox', root).style.display = it.info.kind === 'mp3' || (it.info.kind === 'mp4' && it.info.group === 'audio') ? 'flex' : 'none';
      $('#exRemoveCover', root).checked = !!it.removeCover;

      const thumb = $('#exCoverThumb', root);
      const cov = !it.removeCover ? (it.customCover || it.info.cover) : null;
      if (cov && cov.bytes && cov.bytes.length) {
        const blob = new Blob([cov.bytes], { type: cov.mime || 'image/jpeg' });
        if (thumb.dataset.url) URL.revokeObjectURL(thumb.dataset.url);
        const u = URL.createObjectURL(blob);
        thumb.dataset.url = u;
        thumb.src = u;
        thumb.style.display = 'block';
      } else {
        thumb.style.display = 'none';
      }
      $('#exSaveAllBtn', root).style.display = items.length > 1 ? 'inline-flex' : 'none';
      $('#exSaveAllEachBtn', root).style.display = items.length > 1 ? 'inline-flex' : 'none';
    }

    // Persist live edits on active item
    ['#exFTitle', '#exFArtist', '#exFCopyright', '#exFSoftware', '#exFDate', '#exFComment',
     '#exFMake', '#exFModel', '#exFGpsLat', '#exFGpsLon', '#exFAlbum', '#exFYear', '#exFGenre', '#exFTrack'
    ].forEach((sel) => {
      $(sel, root).addEventListener('input', () => {
        const cur = getActive();
        if (cur) cur.editedMeta = readFormMeta();
      });
    });

    $('#exWipeGpsBtn', root).addEventListener('click', () => exportBatch('gps', null, false));

    $('#exBlankFieldsBtn', root).addEventListener('click', () => {
      const cur = getActive();
      if (!cur) return;
      cur.editedMeta = EMPTY_META();
      cur.removeCover = true;
      loadFormFromItem(cur);
    });

    $('#exCoverInput', root).addEventListener('change', async (e) => {
      const f = e.target.files && e.target.files[0];
      const cur = getActive();
      if (!f || !cur) return;
      const bytes = new Uint8Array(await f.arrayBuffer());
      e.target.value = '';
      cur.customCover = { mime: imageMime(bytes), bytes };
      cur.removeCover = false;
      loadFormFromItem(cur);
      showToast('Nouvelle pochette chargée !');
    });

    $('#exRemoveCover', root).addEventListener('change', (e) => {
      const cur = getActive();
      if (!cur) return;
      cur.removeCover = e.target.checked;
      loadFormFromItem(cur);
    });

    function renderInspector() {
      const it = getActive();
      if (!it) return;
      const badgeText = it.info.group === 'photo'
        ? `📸 PHOTO (${it.info.kind.toUpperCase()})`
        : it.info.group === 'video'
          ? `🎬 VIDÉO (${it.info.ext.toUpperCase()})`
          : it.info.group === 'audio'
            ? `🎵 MUSIQUE (${it.info.kind.toUpperCase()})`
            : '⚠️ FORMAT NON PRIS EN CHARGE';
      $('#exFileKindBadge', root).textContent = badgeText;

      const prevWrap = $('#exPreviewWrap', root);
      const prevImg = $('#exPreviewImg', root);
      if (it.info.group === 'photo' && it.previewUrl) {
        prevImg.src = it.previewUrl;
        prevWrap.style.display = 'block';
      } else if (it.info.cover && it.info.cover.bytes) {
        const blob = new Blob([it.info.cover.bytes], { type: it.info.cover.mime || 'image/jpeg' });
        if (prevImg.dataset.covUrl) URL.revokeObjectURL(prevImg.dataset.covUrl);
        const u = URL.createObjectURL(blob);
        prevImg.dataset.covUrl = u;
        prevImg.src = u;
        prevWrap.style.display = 'block';
      } else {
        prevWrap.style.display = 'none';
      }

      const m = it.info.meta || {};
      const labels = [
        ['gpsLat', '📍 Latitude GPS'], ['gpsLon', '📍 Longitude GPS'],
        ['make', '📷 Marque'], ['model', '📱 Modèle'],
        ['date', '📅 Date'], ['software', '💻 Logiciel'],
        ['title', '🏷️ Titre'], ['artist', '👤 Artiste / Auteur'],
        ['album', '💿 Album'], ['year', '🗓️ Année'],
        ['genre', '🎸 Genre'], ['track', '🔢 Piste'],
        ['copyright', '© Copyright'], ['comment', '💬 Commentaire']
      ];
      const rows = [];
      for (const [k, lbl] of labels) {
        if (m[k]) {
          const isGps = k === 'gpsLat' || k === 'gpsLon';
          rows.push(`<div style="display:flex;justify-content:space-between;gap:10px;padding:3px 0;border-bottom:1px dashed var(--border);">
            <span>${escHtml(tr(lbl))}</span>
            <strong style="color:${isGps ? '#ef4444' : 'var(--text)'};word-break:break-word;text-align:right;">${escHtml(m[k])}</strong>
          </div>`);
        }
      }
      if (it.info.cover) {
        rows.push(`<div style="display:flex;justify-content:space-between;gap:10px;padding:3px 0;">
          <span>🖼 ${escHtml(tr('Pochette intégrée'))}</span>
          <strong>${formatBytes(it.info.cover.bytes.length)}</strong>
        </div>`);
      }
      if (it.info.ai.length) {
        rows.unshift(`<div style="padding:6px 0;border-bottom:1px dashed var(--border);color:#ef4444;font-weight:700;">🤖 ${it.info.ai.map((x) => escHtml(tr(x))).join('<br>🤖 ')}</div>`);
      }
      if (it.info.extras && it.info.extras.length) {
        rows.push(`<div style="margin-top:6px;font-size:0.78rem;">+ ${escHtml(it.info.extras.slice(0, 6).join(', '))}</div>`);
      }

      if (!rows.length) {
        $('#exMetaDump', root).innerHTML = `<div style="color:#10b981;font-weight:600;">✅ ${escHtml(tr('Aucune métadonnée sensible détectée dans ce fichier.'))}</div>`;
      } else {
        $('#exMetaDump', root).innerHTML = rows.join('');
      }
      if (mode === 'edit') loadFormFromItem(it);
    }

    function renderList() {
      const list = $('#exFileList', root);
      list.innerHTML = '';
      if (!items.length) {
        $('#exifWork', root).style.display = 'none';
        return;
      }
      $('#exifWork', root).style.display = 'block';
      showEditForm();
      $('#exCleanZipBtn', root).style.display = items.length > 1 ? 'inline-flex' : 'none';
      $('#exSaveAllBtn', root).style.display = items.length > 1 ? 'inline-flex' : 'none';
      $('#exSaveAllEachBtn', root).style.display = items.length > 1 ? 'inline-flex' : 'none';
      $('#exBatchSummary', root).textContent = `${items.length} ${tr('fichier(s)')} • ${formatBytes(items.reduce((a, b) => a + b.file.size, 0))}`;

      items.forEach((it) => {
        const hasGps = !!(it.info.meta && (it.info.meta.gpsLat || it.info.meta.gpsLon));
        const fieldCount = Object.values(it.info.meta || {}).filter(Boolean).length + (it.info.cover ? 1 : 0);
        const icon = it.info.group === 'photo' ? '📸' : it.info.group === 'video' ? '🎬' : it.info.group === 'audio' ? '🎵' : '📄';
        const row = document.createElement('div');
        row.className = 'file-row';
        row.style.cursor = 'pointer';
        if (it.id === activeId) {
          row.style.borderColor = 'var(--accent)';
          row.style.boxShadow = '0 0 0 2px rgba(59,130,246,0.18)';
        }
        row.innerHTML = `
          <div class="file-meta" style="min-width:0;flex:1;">
            <span class="file-name">${icon} ${escHtml(it.file.name)}</span>
            <span class="file-sub">
              ${formatBytes(it.file.size)} •
              ${it.info.kind === 'unsupported'
                ? `<span style="color:#f59e0b;">${escHtml(tr('Format non pris en charge'))}</span>`
                : hasGps
                  ? `<span style="color:#ef4444;font-weight:700;">📍 GPS + ${fieldCount}</span>`
                  : fieldCount > 0 || it.info.extras.length || it.info.ai.length
                    ? `${it.info.ai.length ? '🤖 IA • ' : ''}🏷️ ${fieldCount + it.info.extras.length} ${escHtml(tr('métadonnées'))}`
                    : `<span style="color:#10b981;">✅ ${escHtml(tr('Vierge'))}</span>`}
            </span>
          </div>
          <div style="display:flex;gap:6px;flex-shrink:0;">
            <button type="button" class="btn btn-sm" data-act="dl" title="Télécharger">↓</button>
            <button type="button" class="btn btn-sm btn-danger" data-act="del" title="Retirer">✕</button>
          </div>
        `;
        row.addEventListener('click', (e) => {
          if (e.target.closest('button')) return;
          activeId = it.id;
          renderList();
          renderInspector();
        });
        row.querySelector('[data-act="dl"]').addEventListener('click', () => {
          exportSingleItem(it, mode);
        });
        row.querySelector('[data-act="del"]').addEventListener('click', () => {
          if (it.previewUrl) URL.revokeObjectURL(it.previewUrl);
          items = items.filter((x) => x.id !== it.id);
          if (activeId === it.id) activeId = items[0] ? items[0].id : null;
          renderList();
          if (items.length) renderInspector();
        });
        list.appendChild(row);
      });
    }


    async function buildOutputForItem(it, useMode, overrideMeta) {
      const m = overrideMeta || it.editedMeta;
      const coverOpt = it.removeCover ? null : (it.customCover || it.info.cover);
      const mime = it.info.mime || it.file.type || 'application/octet-stream';
      const outBytes = transformFileBytes(it.bytes, it.info, useMode, m, coverOpt);
      if (useMode === 'clean') {
        // Check the result instead of trusting the writer.
        const left = inspectFileBytes(outBytes, it.file.name, it.file.type);
        if (Object.values(left.meta).some(Boolean) || left.extras.length || left.cover || left.ai.length) {
          throw new Error('des informations n’ont pas pu être effacées, fichier non enregistré');
        }
      }
      const suffix = useMode === 'clean' ? 'clean' : useMode === 'gps' ? 'sans-gps' : 'edited';
      const neutral = useMode === 'clean' && it.info.group !== 'audio' && $('#exNeutralName', root).checked;
      const dot = it.file.name.lastIndexOf('.');
      const base = dot > 0 ? it.file.name.slice(0, dot) : it.file.name;
      const ext = dot > 0 ? it.file.name.slice(dot + 1) : it.info.ext;
      return {
        bytes: outBytes,
        fileName: neutral ? `${it.info.group === 'photo' ? 'photo' : 'video'}-${items.indexOf(it) + 1}.${ext}` : `${base}-${suffix}.${ext}`,
        mime
      };
    }

    // The writers drop an invalid date or position: say so instead.
    function metaProblem(m) {
      if (m.date && !normalizeDate(m.date)) return 'Date invalide : utilisez AAAA:MM:JJ HH:MM:SS.';
      if (!m.gpsLat && !m.gpsLon) return '';
      const num = (s) => (/^\s*[+-]?\d+([.,]\d+)?\s*$/.test(s || '') ? parseFloat(String(s).replace(',', '.')) : NaN);
      return Math.abs(num(m.gpsLat)) <= 90 && Math.abs(num(m.gpsLon)) <= 180 ? ''
        : 'Position GPS invalide : latitude (-90 à 90) et longitude (-180 à 180), en degrés décimaux.';
    }

    async function exportSingleItem(it, useMode) {
      if (!it || it.info.kind === 'unsupported') return showToast('Format non pris en charge (utilisez JPG, PNG, WebP, HEIC, AVIF, GIF, MP4, MOV, MP3, WAV, M4A).');
      const problem = useMode === 'edit' && metaProblem(it.editedMeta);
      if (problem) return showToast(problem);
      try {
        const res = await buildOutputForItem(it, useMode);
        if (await downloadBlob(new Blob([res.bytes], { type: res.mime }), res.fileName) === false) return;
      } catch (err) {
        console.error(err);
        return showToast(`${it.file.name} : ${err.message || 'traitement impossible'}.`);
      }
      incrementProcessed(1);
      showToast(useMode === 'clean' ? 'Fichier nettoyé et vérifié : plus aucune métadonnée détectée.' : useMode === 'gps' ? 'Position GPS retirée et vérifiée. Les autres informations sont gardées.' : 'Métadonnées modifiées et enregistrées !');
    }

    // Desktop app: one question for the whole batch, then every file goes to that folder.
    const desktop = window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke;
    const toBase64 = (u8) => {
      let s = '';
      for (let i = 0; i < u8.length; i += 30000) s += btoa(String.fromCharCode(...u8.subarray(i, i + 30000)));
      return s;
    };
    async function writeNew(folder, name, bytes) {
      const sep = folder.includes('\\') ? '\\' : '/', dir = folder.replace(/[\\/]+$/, '');
      const dot = name.lastIndexOf('.'), stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
      for (let k = 1; ; k++) {
        const path = `${dir}${sep}${k > 1 ? `${stem} (${k})` : stem}${ext}`;
        // Never over a file that is already there.
        let there = true;
        try { await desktop('fs_hash_file', { filePath: path }); } catch { there = false; }
        if (!there) return desktop('fs_write_base64', { filePath: path, base64Data: toBase64(bytes) });
      }
    }

    let batchRunning = false;
    async function exportBatch(useMode, sharedMeta, asZip) {
      if (batchRunning) return;
      const valid = items.filter((x) => (useMode === 'edit' ? canEdit(x.info) : x.info.kind !== 'unsupported'));
      if (!valid.length) return showToast('Aucun fichier pris en charge.');
      const problem = sharedMeta && metaProblem(sharedMeta);
      if (problem) return showToast(problem);
      if (valid.length === 1) {
        if (sharedMeta) valid[0].editedMeta = { ...sharedMeta };
        return exportSingleItem(valid[0], useMode);
      }
      if (asZip && !window.JSZip) return showToast('Module ZIP en cours de chargement…');
      batchRunning = true;
      try {
        // The desktop app makes this box asynchronous.
        if (sharedMeta && !(await window.confirm(`Les champs du formulaire (titre, date, piste… vides compris) remplaceront ceux des ${valid.length} fichiers. Continuer ?`))) return;
        let folder = null;
        if (desktop && !asZip) {
          folder = await desktop('plugin:dialog|open', { options: { title: 'Dossier où enregistrer les fichiers', directory: true, multiple: false } });
          if (typeof folder !== 'string' || !folder) return;
        }
        const failed = [];
        let without = 0;
        const used = new Set();
        const zip = asZip ? new window.JSZip() : null;
        let done = 0;
        for (const it of valid) {
          let res;
          try {
            res = await buildOutputForItem(it, useMode, sharedMeta);
          } catch (err) {
            if (err.message === NO_GPS) { without++; continue; }
            console.error(err);
            failed.push(it.file.name);
            continue;
          }
          if (zip) {
            // Two folders often hold the same IMG_0001.jpg
            let name = res.fileName;
            for (let k = 2; used.has(name.toLowerCase()); k++) name = res.fileName.replace(/(\.[^.]*)$/, ` (${k})$1`);
            used.add(name.toLowerCase());
            zip.file(name, res.bytes);
          } else if (folder) {
            try {
              await writeNew(folder, res.fileName, res.bytes);
            } catch (err) {
              console.error(err);
              failed.push(it.file.name);
              continue;
            }
          } else if (await downloadBlob(new Blob([res.bytes], { type: res.mime }), res.fileName) === false) {
            break; // cancelled: do not open the dialog again for each remaining file
          }
          done++;
        }
        if (zip && done) {
          const zipBlob = await zip.generateAsync({ type: 'blob' });
          const name = useMode === 'clean' ? `toolityy-sans-exif-${done}.zip` : `toolityy-metadonnees-${done}.zip`;
          if (await downloadBlob(zipBlob, name) === false) return;
        }
        if (done) incrementProcessed(done);
        const rest = (without ? ` ${without} fichier(s) sans position, non recopié(s).` : '') + (failed.length ? ` Échec : ${failed.slice(0, 3).join(', ')}${failed.length > 3 ? '…' : ''}.` : '');
        showToast(`${done} fichier(s) sur ${valid.length} ${useMode === 'clean' ? 'nettoyé(s)' : useMode === 'gps' ? 'sans position GPS' : 'modifié(s)'} et enregistré(s).${rest}`);
      } catch (err) {
        console.error(err);
        showToast('Traitement du lot impossible (fichiers trop volumineux ?).');
      } finally {
        batchRunning = false;
      }
    }
    const exportBatchSeparate = (useMode, sharedMeta) => exportBatch(useMode, sharedMeta, false);
    const exportBatchZip = (useMode, sharedMeta) => exportBatch(useMode, sharedMeta, true);

    $('#exCleanEachBtn', root).addEventListener('click', () => exportBatchSeparate('clean', null));
    $('#exCleanZipBtn', root).addEventListener('click', () => exportBatchZip('clean', null));
    $('#exSaveOneBtn', root).addEventListener('click', () => {
      const cur = getActive();
      if (!cur) return;
      cur.editedMeta = readFormMeta();
      exportSingleItem(cur, 'edit');
    });
    $('#exSaveAllEachBtn', root).addEventListener('click', () => {
      exportBatchSeparate('edit', readFormMeta());
    });
    $('#exSaveAllBtn', root).addEventListener('click', () => {
      exportBatchZip('edit', readFormMeta());
    });

    $('#exAddMoreBtn', root).addEventListener('click', () => $('#exifInput', root).click());
    $('#exClearListBtn', root).addEventListener('click', () => {
      items.forEach((it) => { if (it.previewUrl) URL.revokeObjectURL(it.previewUrl); });
      items = [];
      activeId = null;
      renderList();
    });

    async function addFiles(files) {
      const arr = Array.from(files || []);
      if (!arr.length) return;
      const unreadable = [];
      for (const file of arr) {
        let buf;
        try {
          buf = new Uint8Array(await file.arrayBuffer());
        } catch {
          unreadable.push(file.name);
          continue;
        }
        const info = inspectFileBytes(buf, file.name, file.type);
        const id = 'ex_' + Math.random().toString(36).slice(2, 9);
        const previewUrl = info.group === 'photo' ? URL.createObjectURL(file) : null;
        items.push({
          id,
          file,
          bytes: buf,
          info,
          editedMeta: { ...EMPTY_META(), ...(info.meta || {}) },
          customCover: null,
          removeCover: false,
          previewUrl
        });
        if (!activeId) activeId = id;
      }
      $('#exifInput', root).value = ''; // so that the same file can be added again
      renderList();
      renderInspector();
      showToast(unreadable.length ? `Lecture impossible : ${unreadable.slice(0, 3).join(', ')}.` : 'Fichiers analysés localement !');
    }

    bindDropzone($('#exifDrop', root), $('#exifInput', root), addFiles);
    setMode('clean');

    // Photo sent by the photo app: waiting when this page opens, or announced later.
    function takeSentPhoto() {
      const sent = window.__TOOLITYY_PHOTO__;
      if (!sent || sent.tab !== 'exif') return;
      window.__TOOLITYY_PHOTO__ = null;
      setMode(sent.mode === 'edit' ? 'edit' : 'clean');
      items.forEach((it) => { if (it.previewUrl) URL.revokeObjectURL(it.previewUrl); });
      items = [];
      activeId = null;
      addFiles([sent.file]);
    }
    window.addEventListener('toolityy:photo', takeSentPhoto);
    takeSentPhoto();
  };
})();
