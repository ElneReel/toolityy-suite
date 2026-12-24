//! Disc images: ISO 9660 with long names (Joliet, Rock Ridge), and UDF, the one used by Windows and by DVDs.
//! Every number comes from the file: nothing is trusted, all reads are bounded.

use super::*;
use std::collections::HashSet;
use std::io::{Seek, SeekFrom};

const SECTOR: u64 = 2048;
/// Offset of a part of a file that contains only zeros.
const ZEROS: u64 = u64::MAX;
/// A folder list bigger than this is not a real one.
const MAX_DIR: u64 = 256 << 20;

/// (offset, length) in the image.
pub type Parts = Vec<(u64, u64)>;
type Item = (Entry, Parts);

/// Content of one file, made of several parts.
pub struct Extents<'a, R> {
    inner: &'a mut R,
    parts: &'a [(u64, u64)],
    at: u64,
}

impl<'a, R> Extents<'a, R> {
    pub fn new(inner: &'a mut R, parts: &'a [(u64, u64)]) -> Self {
        Extents { inner, parts, at: 0 }
    }
}

impl<R: Read + Seek> Read for Extents<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        while let Some((offset, len)) = self.parts.first().copied() {
            if self.at >= len {
                self.parts = &self.parts[1..];
                self.at = 0;
                continue;
            }
            let max = buf.len().min((len - self.at).min(1 << 30) as usize);
            if max == 0 {
                return Ok(0);
            }
            let n = if offset == ZEROS {
                buf[..max].fill(0);
                max
            } else {
                self.inner.seek(SeekFrom::Start(offset + self.at))?;
                self.inner.read(&mut buf[..max])?
            };
            if n == 0 {
                return Err(io::ErrorKind::UnexpectedEof.into());
            }
            self.at += n as u64;
            return Ok(n);
        }
        Ok(0)
    }
}

fn bad<T>(_: T) -> Fail {
    Fail::Msg("Image disque abîmée ou incomplète.".into())
}

fn read_at(f: &mut (impl Read + Seek), offset: u64, len: u64) -> Res<Vec<u8>> {
    if len > MAX_DIR {
        return Err(bad(()));
    }
    f.seek(SeekFrom::Start(offset)).map_err(bad)?;
    let mut v = Vec::new();
    f.take(len).read_to_end(&mut v).map_err(bad)?;
    if (v.len() as u64) < len { Err(bad(())) } else { Ok(v) }
}

fn read_parts<R: Read + Seek>(f: &mut R, parts: &[(u64, u64)]) -> Res<Vec<u8>> {
    if parts.iter().fold(0u64, |a, p| a.saturating_add(p.1)) > MAX_DIR {
        return Err(bad(()));
    }
    let mut v = Vec::new();
    Extents::new(f, parts).read_to_end(&mut v).map_err(bad)?;
    Ok(v)
}

/// Little-endian number, 0 outside the block.
fn num(b: &[u8], at: usize, len: usize) -> u64 {
    b.get(at..at + len).map(|s| s.iter().rev().fold(0, |a, x| a << 8 | *x as u64)).unwrap_or(0)
}

/// UTF-8, or Latin-1 as written by old programs.
fn latin(b: &[u8]) -> String {
    std::str::from_utf8(b).map(String::from).unwrap_or_else(|_| b.iter().map(|c| *c as char).collect())
}

fn utf16(b: &[u8]) -> String {
    String::from_utf16_lossy(&b.chunks_exact(2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect::<Vec<_>>())
}

/// Date with its distance to Greenwich in minutes.
fn date(y: i32, rest: &[u8], minutes: i64) -> Option<i64> {
    let g = |i: usize| rest.get(i).map(|b| *b as u32);
    let t = chrono::NaiveDate::from_ymd_opt(y, g(0)?, g(1)?)?.and_hms_opt(g(2)?, g(3)?, g(4)?.min(59))?;
    Some((t.and_utc().timestamp() - minutes * 60) * 1000)
}

pub fn parse<R: Read + Seek>(f: &mut R) -> Res<Vec<Item>> {
    let (mut primary, mut joliet, mut has_udf) = (None, None, false);
    for i in 16..64 {
        let Ok(b) = read_at(f, i * SECTOR, SECTOR) else { break };
        match &b[1..6] {
            b"CD001" => match b[0] {
                1 if primary.is_none() => primary = Some(b),
                2 if matches!(&b[88..91], b"%/@" | b"%/C" | b"%/E") => joliet = Some(b),
                _ => {}
            },
            b"NSR02" | b"NSR03" => has_udf = true,
            b"BEA01" | b"BOOT2" | b"TEA01" => {}
            _ => break,
        }
    }
    let udf = if has_udf { Udf::open(f).and_then(|u| u.walk(f)) } else { Err(bad(())) };
    match udf {
        // Windows discs keep only a "please use UDF" note in the ISO part.
        Ok(list) if !list.is_empty() => return Ok(list),
        r if primary.is_none() => return r,
        _ => {}
    }
    let primary = primary.ok_or_else(|| bad(()))?;
    if joliet.is_none() || has_rock_ridge(f, &primary) {
        return iso9660(f, &primary, false);
    }
    iso9660(f, &joliet.unwrap_or_default(), true)
}

// ---------------------------------------------------------------------------
// ISO 9660
// ---------------------------------------------------------------------------

struct Record {
    extent: u64,
    size: u64,
    flags: u8,
    name: Vec<u8>,
    mtime: Option<i64>,
    /// Rock Ridge fields: (signature, bytes).
    extra: Vec<([u8; 2], Vec<u8>)>,
}

fn records(f: &mut (impl Read + Seek), block: u64, extent: u64, size: u64, extras: bool) -> Res<Vec<Record>> {
    let data = read_at(f, extent * block, size)?;
    let (mut out, mut at) = (Vec::new(), 0usize);
    while at < data.len() {
        let len = data[at] as usize;
        if len == 0 {
            // The rest of the sector is empty.
            at = (at / SECTOR as usize + 1) * SECTOR as usize;
            continue;
        }
        let Some(r) = data.get(at..at + len).filter(|r| r.len() >= 34 && r.len() >= 33 + r[32] as usize) else { return Err(bad(())) };
        at += len;
        let n = r[32] as usize;
        let mut rest = r.get(33 + n + (n + 1) % 2..).unwrap_or(&[]).to_vec();
        let mut extra = Vec::new();
        let mut hops = 0;
        while extras && rest.len() >= 4 {
            let l = rest[2] as usize;
            if l < 4 || l > rest.len() {
                break;
            }
            let field: Vec<u8> = rest.drain(..l).collect();
            // The list goes on somewhere else.
            if &field[..2] == b"CE" && field.len() >= 28 && hops < 32 {
                hops += 1;
                let more = read_at(f, num(&field, 4, 4) * block + num(&field, 12, 4), num(&field, 20, 4).min(65536))?;
                rest.extend(more);
                continue;
            }
            extra.push(([field[0], field[1]], field));
        }
        out.push(Record { extent: num(r, 2, 4) + r[1] as u64, size: num(r, 10, 4), flags: r[25], name: r[33..33 + n].to_vec(), mtime: date(1900 + r[18] as i32, &r[19..24], r[24] as i8 as i64 * 15), extra });
    }
    Ok(out)
}

fn root(volume: &[u8]) -> (u64, u64, u64) {
    (num(volume, 128, 2).max(512), num(volume, 156 + 2, 4), num(volume, 156 + 10, 4))
}

fn has_rock_ridge(f: &mut (impl Read + Seek), volume: &[u8]) -> bool {
    let (block, extent, size) = root(volume);
    records(f, block, extent, size, true).map(|l| l.iter().skip(2).any(|r| r.extra.iter().any(|(s, _)| s == b"NM"))).unwrap_or(false)
}

fn iso9660<R: Read + Seek>(f: &mut R, volume: &[u8], joliet: bool) -> Res<Vec<Item>> {
    let (block, extent, size) = root(volume);
    let mut out: Vec<Item> = Vec::new();
    let mut seen = HashSet::from([extent]);
    let mut todo = vec![(String::new(), extent, size)];
    while let Some((base, extent, size)) = todo.pop() {
        let mut joined = false;
        for r in records(f, block, extent, size, !joliet)? {
            if r.name == [0] || r.name == [1] {
                continue;
            }
            if out.len() > MAX_ENTRIES {
                return Ok(out);
            }
            let field = |s: &[u8; 2]| r.extra.iter().find(|(x, _)| x == s).map(|(_, b)| b.as_slice());
            if field(b"RE").is_some() {
                continue; // moved folder, reached through its real place
            }
            let mut name = if joliet { utf16(&r.name) } else { latin(&r.name) };
            if let Some(i) = name.rfind(';') {
                name.truncate(i);
            }
            if !joliet && name.ends_with('.') {
                name.pop();
            }
            let long: Vec<u8> = r.extra.iter().filter(|(s, b)| s == b"NM" && b.len() > 5 && b[4] & 6 == 0).flat_map(|(_, b)| b[5..].to_vec()).collect();
            if !long.is_empty() {
                name = latin(&long);
            }
            let moved = field(b"CL").map(|b| num(b, 4, 4));
            let dir = r.flags & 2 != 0 || moved.is_some();
            let mut e = Entry::new(&format!("{base}{name}"), dir);
            e.mtime = r.mtime;
            e.mode = field(b"PX").map(|b| num(b, 4, 4) as u32);
            if let Some(target) = symlink(&r.extra) {
                e.link = Some(Link::Soft(target));
            }
            if dir {
                let (at, len) = match moved {
                    // The size is in the first record of the folder itself.
                    Some(at) => (at, read_at(f, at * block, 34).map(|b| num(&b, 10, 4))?),
                    None => (r.extent, r.size),
                };
                if seen.insert(at) {
                    todo.push((format!("{base}{name}/"), at, len));
                }
                out.push((e, vec![]));
                continue;
            }
            // Files over 4 GB are written as several records with the same name.
            match out.last_mut() {
                Some((last, parts)) if joined && last.path == e.path => {
                    last.size += r.size;
                    parts.push((r.extent * block, r.size));
                }
                _ => {
                    e.size = r.size;
                    out.push((e, vec![(r.extent * block, r.size)]));
                }
            }
            joined = r.flags & 0x80 != 0;
        }
    }
    Ok(out)
}

fn symlink(extra: &[([u8; 2], Vec<u8>)]) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();
    let mut found = false;
    for (_, b) in extra.iter().filter(|(s, _)| s == b"SL") {
        found = true;
        let mut at = 5;
        while at + 2 <= b.len() {
            let (flags, len) = (b[at], b[at + 1] as usize);
            parts.push(match flags & 14 {
                2 => ".".into(),
                4 => "..".into(),
                8 => String::new(),
                _ => String::from_utf8_lossy(b.get(at + 2..at + 2 + len).unwrap_or(&[])).to_string(),
            });
            at += 2 + len;
        }
    }
    found.then(|| parts.join("/"))
}

// ---------------------------------------------------------------------------
// UDF
// ---------------------------------------------------------------------------

enum Partition {
    /// Block number of its first block.
    Plain(u64),
    /// UDF 2.50: the folders are inside a file.
    Metadata(Parts),
}

struct Udf {
    block: u64,
    partitions: Vec<Partition>,
    root: (u64, u16),
}

struct Node {
    dir: bool,
    link: bool,
    size: u64,
    mtime: Option<i64>,
    parts: Parts,
}

impl Udf {
    fn open<R: Read + Seek>(f: &mut R) -> Res<Udf> {
        let anchor = read_at(f, 256 * SECTOR, 512)?;
        if num(&anchor, 0, 2) != 2 {
            return Err(bad(()));
        }
        let (len, start) = (num(&anchor, 16, 4), num(&anchor, 20, 4));
        let mut starts: HashMap<u64, u64> = HashMap::new();
        let mut volume = None;
        for i in 0..(len / SECTOR).min(256) {
            let b = read_at(f, (start + i) * SECTOR, SECTOR)?;
            match num(&b, 0, 2) {
                5 => {
                    starts.insert(num(&b, 22, 2), num(&b, 188, 4));
                }
                6 => volume = Some(b),
                8 => break,
                _ => {}
            }
        }
        let volume = volume.ok_or_else(|| bad(()))?;
        let mut udf = Udf { block: num(&volume, 212, 4), partitions: vec![], root: (0, 0) };
        if !(512..=32768).contains(&udf.block) {
            return Err(bad(()));
        }
        let mut at = 440;
        for _ in 0..num(&volume, 268, 4).min(16) {
            let map = volume.get(at..).unwrap_or(&[]);
            let size = num(map, 1, 1) as usize;
            let part = |i: u64| starts.get(&i).copied().ok_or_else(|| bad(()));
            if num(map, 0, 1) == 1 {
                udf.partitions.push(Partition::Plain(part(num(map, 4, 2))?));
            } else if map.get(5..28) == Some(b"*UDF Metadata Partition") {
                let number = num(map, 38, 2);
                udf.partitions.push(Partition::Plain(part(number)?));
                let index = udf.partitions.len() as u16 - 1;
                let file = udf.node(f, (num(map, 40, 4), index))?;
                udf.partitions[index as usize] = Partition::Metadata(file.parts);
            } else {
                return msg("Ce type d’image disque (UDF réinscriptible) n’est pas pris en charge.");
            }
            if size == 0 {
                return Err(bad(()));
            }
            at += size;
        }
        // The file set gives the first folder.
        let set = udf.offset(num(&volume, 252, 4), num(&volume, 256, 2) as u16)?;
        let set = read_at(f, set, 512)?;
        if num(&set, 0, 2) != 256 {
            return Err(bad(()));
        }
        udf.root = (num(&set, 404, 4), num(&set, 408, 2) as u16);
        Ok(udf)
    }

    /// Place in the image of a block of a partition.
    fn offset(&self, block: u64, partition: u16) -> Res<u64> {
        match self.partitions.get(partition as usize) {
            Some(Partition::Plain(start)) => Ok((start + block) * self.block),
            Some(Partition::Metadata(parts)) => {
                let mut at = block * self.block;
                for (o, l) in parts {
                    if at < *l && *o != ZEROS {
                        return Ok(o + at);
                    }
                    at = at.saturating_sub(*l);
                }
                Err(bad(()))
            }
            None => Err(bad(())),
        }
    }

    fn node<R: Read + Seek>(&self, f: &mut R, icb: (u64, u16)) -> Res<Node> {
        let at = self.offset(icb.0, icb.1)?;
        let b = read_at(f, at, self.block)?;
        let (time, extra, start) = match num(&b, 0, 2) {
            261 => (84, 168, 176),
            266 => (92, 208, 216),
            _ => return Err(bad(())),
        };
        let (size, kind) = (num(&b, 56, 8), num(&b, 27, 1));
        let begin = start + num(&b, extra, 4) as usize;
        let mut list = b.get(begin..begin.saturating_add(num(&b, extra + 4, 4) as usize)).ok_or_else(|| bad(()))?.to_vec();
        let zone = (num(&b, time, 2) as i16) << 4 >> 4;
        let minutes = if (-1440..=1440).contains(&zone) { zone as i64 } else { 0 };
        let mut node = Node { dir: kind == 4, link: kind == 12, size, mtime: b.get(time + 4..time + 9).and_then(|r| date(num(&b, time + 2, 2) as i32, r, minutes)), parts: vec![] };
        let long = match num(&b, 34, 2) & 7 {
            0 => false,
            1 => true,
            // Small files are written in the description itself.
            3 => {
                node.parts = vec![(at + begin as u64, size.min(list.len() as u64))];
                return Ok(node);
            }
            _ => return Err(bad(())),
        };
        let (step, mut left, mut hops) = (if long { 16 } else { 8 }, size, 0);
        let mut i = 0;
        while left > 0 && i + step <= list.len() {
            let (raw, block) = (num(&list, i, 4), num(&list, i + 4, 4));
            let partition = if long { num(&list, i + 8, 2) as u16 } else { icb.1 };
            let (kind, len) = (raw >> 30, raw & 0x3FFF_FFFF);
            i += step;
            if len == 0 {
                break;
            }
            match kind {
                0 => node.parts.push((self.offset(block, partition)?, len.min(left))),
                // The list goes on in another block.
                3 => {
                    hops += 1;
                    if hops > 100_000 {
                        return Err(bad(()));
                    }
                    let b = read_at(f, self.offset(block, partition)?, self.block)?;
                    list = b.get(24..24 + (num(&b, 20, 4) as usize).min(b.len() - 24)).unwrap_or(&[]).to_vec();
                    i = 0;
                    continue;
                }
                _ => node.parts.push((ZEROS, len.min(left))),
            }
            left = left.saturating_sub(len);
        }
        if left > 0 { Err(bad(())) } else { Ok(node) }
    }

    fn walk<R: Read + Seek>(&self, f: &mut R) -> Res<Vec<Item>> {
        let mut out = Vec::new();
        let mut seen = HashSet::from([self.root]);
        let mut todo = vec![(String::new(), self.root)];
        while let Some((base, icb)) = todo.pop() {
            let node = self.node(f, icb)?;
            let data = read_parts(f, &node.parts)?;
            let mut at = 0;
            while at + 38 <= data.len() {
                let b = &data[at..];
                if num(b, 0, 2) != 257 {
                    return Err(bad(()));
                }
                let (flags, name_len, skip) = (b[18], b[19] as usize, num(b, 36, 2) as usize);
                let child = (num(b, 24, 4), num(b, 28, 2) as u16);
                let name = b.get(38 + skip..38 + skip + name_len).ok_or_else(|| bad(()))?;
                at += (38 + skip + name_len + 3) & !3;
                // Deleted, or the parent folder.
                if flags & 12 != 0 || name.is_empty() {
                    continue;
                }
                let name = if name[0] == 16 { utf16(&name[1..]) } else { name[1..].iter().map(|c| *c as char).collect() };
                let n = self.node(f, child)?;
                let mut e = Entry::new(&format!("{base}{}", name.replace(['/', '\\'], "_")), n.dir);
                e.mtime = n.mtime;
                if n.link {
                    e.link = Some(Link::Soft("?".into()));
                }
                if n.dir {
                    if seen.insert(child) {
                        todo.push((format!("{}/", e.path), child));
                    }
                    out.push((e, vec![]));
                } else {
                    e.size = n.size;
                    out.push((e, n.parts));
                }
                if out.len() > MAX_ENTRIES {
                    return Ok(out);
                }
            }
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn both(v: &mut [u8], at: usize, n: u32) {
        v[at..at + 4].copy_from_slice(&n.to_le_bytes());
        v[at + 4..at + 8].copy_from_slice(&n.to_be_bytes());
    }

    fn record(name: &[u8], extent: u32, size: u32, flags: u8, extra: &[u8]) -> Vec<u8> {
        let pad = (name.len() + 1) % 2;
        let mut r = vec![0u8; 33 + name.len() + pad];
        both(&mut r, 2, extent);
        both(&mut r, 10, size);
        r[18..25].copy_from_slice(&[120, 1, 2, 3, 4, 5, 4]);
        r[25] = flags;
        r[32] = name.len() as u8;
        r[33..33 + name.len()].copy_from_slice(name);
        r.extend(extra);
        r[0] = r.len() as u8;
        r
    }

    /// Image: root in sector 20, folder in 21, contents from 22.
    fn image(joliet: bool, rock: bool) -> Vec<u8> {
        let name = |s: &str| if joliet { s.encode_utf16().flat_map(|c| c.to_be_bytes()).collect::<Vec<u8>>() } else { s.as_bytes().to_vec() };
        let nm = |s: &str| if rock { [&b"NM"[..], &[5 + s.len() as u8, 1, 0], s.as_bytes()].concat() } else { vec![] };
        let mut d = vec![0u8; 2048 * 30];
        for (s, kind) in [(16, 1u8), (17, if joliet { 2 } else { 255 }), (18, 255)] {
            let b = &mut d[s * 2048..(s + 1) * 2048];
            b[0] = kind;
            b[1..6].copy_from_slice(b"CD001");
            if kind == 2 {
                b[88..91].copy_from_slice(b"%/E");
            }
            b[128..130].copy_from_slice(&2048u16.to_le_bytes());
            let r = record(&[0], 20, 2048, 2, &[]);
            b[156..156 + r.len()].copy_from_slice(&r);
        }
        let mut put = |s: usize, l: Vec<Vec<u8>>| {
            let l = l.concat();
            d[s * 2048..s * 2048 + l.len()].copy_from_slice(&l);
        };
        // The folder points back to the root: it must not loop.
        put(20, vec![record(&[0], 20, 2048, 2, &[]), record(&[1], 20, 2048, 2, &[]), record(&name("SOUS"), 21, 2048, 2, &nm("Sous dossier")), record(&name("A.TXT;1"), 22, 5, 0, &nm("un long nom.txt"))]);
        put(21, vec![record(&[0], 21, 2048, 2, &[]), record(&[1], 20, 2048, 2, &[]), record(&name("GROS.BIN;1"), 23, 2048, 0x80, &[]), record(&name("GROS.BIN;1"), 24, 3, 0, &[]), record(&name("BOUCLE"), 20, 2048, 2, &[])]);
        d[22 * 2048..22 * 2048 + 5].copy_from_slice(b"salut");
        d[23 * 2048..24 * 2048].fill(b'x');
        d[24 * 2048..24 * 2048 + 3].copy_from_slice(b"fin");
        d
    }

    #[test]
    fn iso_long_names_and_big_files() {
        for (joliet, rock, dir, file) in [(false, false, "SOUS", "A.TXT"), (true, false, "SOUS", "A.TXT"), (false, true, "Sous dossier", "un long nom.txt")] {
            let mut f = Cursor::new(image(joliet, rock));
            let l = parse(&mut f).unwrap();
            let paths: Vec<&str> = l.iter().map(|x| x.0.path.as_str()).collect();
            let (big, back) = (format!("{dir}/GROS.BIN"), format!("{dir}/BOUCLE"));
            assert_eq!(paths, [dir, file, &big, &back]);
            assert_eq!(l[1].0.mtime, date(2020, &[1, 2, 3, 4, 5], 60));
            assert_eq!(read_parts(&mut f, &l[1].1).unwrap(), b"salut");
            let big = read_parts(&mut f, &l[2].1).unwrap();
            assert!(l[2].0.size == 2051 && big.len() == 2051 && big.ends_with(b"xfin"));
        }
    }

    #[test]
    fn damaged_images_do_not_crash() {
        let good = image(false, true);
        for i in 0..400u32 {
            let mut d = good.clone();
            // Same places every time: a failure can be reproduced.
            let mut x = i.wrapping_mul(2_654_435_761) | 1;
            for _ in 0..20 {
                x ^= x << 13;
                x ^= x >> 17;
                x ^= x << 5;
                let at = (16 + (x % 6) as usize) * 2048 + (x >> 8) as usize % 300;
                d[at] = (x >> 24) as u8;
            }
            let _ = parse(&mut Cursor::new(d));
        }
    }
}
