//! The archive file itself, read as one even when it is cut in several files:
//! "a.zip.001, a.zip.002…" (plain cuts) and "a.z01, a.z02…, a.zip" (split ZIP, whose table must be put right).
//! The parts of a RAR are followed by `read`.

use super::*;
use std::fs::File;
use std::io::{Seek, SeekFrom};

enum Data {
    Disk(File),
    /// Table of a split ZIP, rewritten.
    Memory(Vec<u8>),
}

struct Part {
    start: u64,
    len: u64,
    data: Data,
}

/// Counts what is read and stops when the job is cancelled.
pub struct Source {
    parts: Vec<Part>,
    pos: u64,
    ctx: Arc<Ctx>,
}

fn numbered(path: &Path, n: usize) -> PathBuf {
    path.with_extension(format!("{n:03}"))
}

fn z_part(path: &Path, n: usize) -> PathBuf {
    path.with_extension(format!("z{n:02}"))
}

fn digits(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}

fn ext(path: &Path) -> String {
    path.extension().unwrap_or_default().to_string_lossy().to_ascii_lowercase()
}

/// Every file of the archive, in order, whichever one was chosen.
pub fn files_of(path: &Path) -> Res<Vec<PathBuf>> {
    let ext = ext(path);
    let missing = |p: &Path| msg(format!("Il manque une partie de l’archive : {}.", p.file_name().unwrap_or_default().to_string_lossy()));
    if ext.len() == 3 && digits(&ext) {
        if !numbered(path, 1).exists() {
            return missing(&numbered(path, 1));
        }
        let all: Vec<PathBuf> = (1..=999).map(|n| numbered(path, n)).take_while(|p| p.exists()).collect();
        // A hole before the chosen part.
        return if ext.parse::<usize>().unwrap_or(0) > all.len() { missing(&numbered(path, all.len() + 1)) } else { Ok(all) };
    }
    let is_z = ext.len() > 2 && ext.starts_with('z') && digits(&ext[1..]);
    if is_z || ext == "zip" && z_part(path, 1).exists() {
        let end = if is_z { path.with_extension("zip") } else { path.into() };
        if !end.exists() {
            return missing(&end);
        }
        let mut all: Vec<PathBuf> = (1..=9999).map(|n| z_part(path, n)).take_while(|p| p.exists()).collect();
        all.push(end);
        return Ok(all);
    }
    Ok(vec![path.into()])
}

/// Is it cut in several files? They can be read, not changed.
pub fn is_split(path: &Path) -> bool {
    files_of(path).map(|f| f.len() > 1).unwrap_or(true) || ext(path) == "001"
}

impl Source {
    pub fn open(path: &Path, ctx: &Arc<Ctx>) -> Res<Source> {
        let files = files_of(path)?;
        let mut s = Source { parts: Vec::new(), pos: 0, ctx: ctx.clone() };
        for p in &files {
            let (f, len) = File::open(p).and_then(|f| f.metadata().map(|m| (f, m.len()))).map_err(|e| format!("{} : {}", p.display(), io_text(&e)))?;
            s.push(Data::Disk(f), len);
        }
        if files.len() > 1 && ext(&files[files.len() - 1]) == "zip" {
            s.join_zip()?;
        }
        Ok(s)
    }

    fn push(&mut self, data: Data, len: u64) {
        self.parts.push(Part { start: self.len(), len, data });
    }

    pub fn len(&self) -> u64 {
        self.parts.last().map(|p| p.start + p.len).unwrap_or(0)
    }

    fn bytes(&mut self, at: u64, n: usize) -> Res<Vec<u8>> {
        let mut v = vec![0; n];
        self.seek(SeekFrom::Start(at)).and_then(|_| self.read_exact(&mut v)).map_err(|_| Fail::Msg("Archive en plusieurs parties abîmée ou incomplète.".into()))?;
        Ok(v)
    }

    /// The table of a split ZIP says "part 3, byte 120": it becomes one position in the whole.
    fn join_zip(&mut self) -> Res<()> {
        let bad = || Fail::Msg("Archive en plusieurs parties abîmée ou incomplète.".into());
        let u16_at = |b: &[u8], i: usize| b.get(i..i + 2).map(|x| u16::from_le_bytes([x[0], x[1]]) as u64).ok_or_else(bad);
        let u32_at = |b: &[u8], i: usize| b.get(i..i + 4).map(|x| u32::from_le_bytes([x[0], x[1], x[2], x[3]]) as u64).ok_or_else(bad);
        let u64_at = |b: &[u8], i: usize| b.get(i..i + 8).map(|x| u64::from_le_bytes([x[0], x[1], x[2], x[3], x[4], x[5], x[6], x[7]])).ok_or_else(bad);
        let starts: Vec<u64> = self.parts.iter().map(|p| p.start).collect();
        let len = self.len();
        let tail_len = len.min(66_000);
        let tail = self.bytes(len - tail_len, tail_len as usize)?;
        let end = tail.windows(4).rposition(|w| w == b"PK\x05\x06").ok_or_else(bad)?;
        let place = |disk: u64, offset: u64| -> Res<u64> {
            match starts.get(disk as usize) {
                Some(s) => s.checked_add(offset).filter(|p| *p < len).ok_or_else(bad),
                None => msg(format!("Il manque une partie de l’archive : elle en a plus de {}.", starts.len())),
            }
        };
        let mut e = &tail[end..];
        let (last, mut cd_disk, mut count, mut cd_size, mut cd_at) = (u16_at(e, 4)?, u16_at(e, 6)?, u16_at(e, 10)?, u32_at(e, 12)?, u32_at(e, 16)?);
        if last != 0xFFFF && last + 1 != starts.len() as u64 {
            return msg(format!("Cette archive a {} parties, {} trouvées dans ce dossier.", last + 1, starts.len()));
        }
        let long: Vec<u8>;
        if end >= 20 && tail[end - 20..].starts_with(b"PK\x06\x07") {
            let at = place(u32_at(&tail, end - 16)?, u64_at(&tail, end - 12)?)?;
            long = self.bytes(at, 56)?;
            e = &long;
            (cd_disk, count, cd_size, cd_at) = (u32_at(e, 20)?, u64_at(e, 32)?, u64_at(e, 40)?, u64_at(e, 48)?);
        }
        if cd_size > 512 << 20 || cd_size > len {
            return Err(bad());
        }
        let cd_start = place(cd_disk, cd_at)?;
        let old = self.bytes(cd_start, cd_size as usize)?;
        let (mut new, mut i, mut n) = (Vec::with_capacity(old.len()), 0usize, 0u64);
        while i + 46 <= old.len() && old[i..].starts_with(b"PK\x01\x02") {
            let (name, extra, comment) = (u16_at(&old, i + 28)? as usize, u16_at(&old, i + 30)? as usize, u16_at(&old, i + 32)? as usize);
            let field = |a: usize, l: usize| old.get(a..a + l).ok_or_else(bad);
            let (mut head, name_b) = (field(i, 46)?.to_vec(), field(i + 46, name)?);
            let (extra_b, comment_b) = (field(i + 46 + name, extra)?, field(i + 46 + name + extra, comment)?);
            let (mut disk, mut offset) = (u16_at(&head, 34)?, u32_at(&head, 42)?);
            // Big numbers are in an extra field, only those that do not fit.
            let (mut rest, mut x) = (Vec::new(), 0);
            let mut wide: Vec<u8> = Vec::new();
            while x + 4 <= extra_b.len() {
                let l = u16_at(extra_b, x + 2)? as usize;
                let Some(whole) = extra_b.get(x..x + 4 + l) else { break };
                if whole.starts_with(&[1, 0]) {
                    let sizes = 8 * ((u32_at(&head, 24)? == 0xFFFF_FFFF) as usize + (u32_at(&head, 20)? == 0xFFFF_FFFF) as usize);
                    wide.extend(whole.get(4..4 + sizes).ok_or_else(bad)?);
                    let mut at = 4 + sizes;
                    if offset == 0xFFFF_FFFF {
                        offset = u64_at(whole, at)?;
                        at += 8;
                    }
                    if disk == 0xFFFF {
                        disk = u32_at(whole, at)?;
                    }
                } else {
                    rest.extend(whole);
                }
                x += 4 + l;
            }
            let at = place(disk, offset)?;
            if at >= 0xFFFF_FFFF {
                wide.extend(at.to_le_bytes());
            }
            if !wide.is_empty() {
                rest.extend([1, 0]);
                rest.extend((wide.len() as u16).to_le_bytes());
                rest.extend(wide);
            }
            head[30..32].copy_from_slice(&u16::try_from(rest.len()).map_err(|_| bad())?.to_le_bytes());
            head[34..36].fill(0);
            head[42..46].copy_from_slice(&(at.min(0xFFFF_FFFF) as u32).to_le_bytes());
            new.extend(head);
            new.extend(name_b);
            new.extend(rest);
            new.extend(comment_b);
            i += 46 + name + extra + comment;
            n += 1;
        }
        if n != count {
            return Err(bad());
        }
        let size = new.len() as u64;
        if n >= 0xFFFF || size >= 0xFFFF_FFFF || cd_start >= 0xFFFF_FFFF {
            let here = cd_start + size;
            new.extend(b"PK\x06\x06");
            new.extend(44u64.to_le_bytes());
            new.extend([45, 0, 45, 0]);
            new.extend([0; 8]);
            for v in [n, n, size, cd_start] {
                new.extend(v.to_le_bytes());
            }
            new.extend(b"PK\x06\x07\0\0\0\0");
            new.extend(here.to_le_bytes());
            new.extend([1, 0, 0, 0]);
        }
        new.extend(b"PK\x05\x06\0\0\0\0");
        for _ in 0..2 {
            new.extend((n.min(0xFFFF) as u16).to_le_bytes());
        }
        for v in [size, cd_start] {
            new.extend((v.min(0xFFFF_FFFF) as u32).to_le_bytes());
        }
        new.extend([0, 0]);
        // What followed is replaced by the new table.
        self.parts.retain(|p| p.start < cd_start);
        if let Some(p) = self.parts.last_mut() {
            p.len = p.len.min(cd_start - p.start);
        }
        let len = new.len() as u64;
        self.push(Data::Memory(new), len);
        self.pos = 0;
        Ok(())
    }
}

impl Read for Source {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.ctx.cancelled() {
            // Not `Interrupted`: that one means "try again".
            return Err(io::Error::other(CANCELLED));
        }
        let pos = self.pos;
        let i = self.parts.partition_point(|p| p.start + p.len <= pos);
        let Some(p) = self.parts.get_mut(i) else { return Ok(0) };
        let at = pos - p.start;
        let max = buf.len().min(usize::try_from(p.len - at).unwrap_or(usize::MAX));
        let n = match &mut p.data {
            Data::Disk(f) => {
                f.seek(SeekFrom::Start(at))?;
                f.read(&mut buf[..max])?
            }
            Data::Memory(v) => {
                buf[..max].copy_from_slice(&v[at as usize..at as usize + max]);
                max
            }
        };
        self.pos += n as u64;
        self.ctx.read.fetch_add(n as u64, Ordering::Relaxed);
        self.ctx.tell("");
        Ok(n)
    }
}

impl Seek for Source {
    fn seek(&mut self, pos: SeekFrom) -> io::Result<u64> {
        let to = match pos {
            SeekFrom::Start(n) => Some(n),
            SeekFrom::End(n) => self.len().checked_add_signed(n),
            SeekFrom::Current(n) => self.pos.checked_add_signed(n),
        };
        self.pos = to.ok_or(io::ErrorKind::InvalidInput)?;
        Ok(self.pos)
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::*;
    use super::*;

    fn whole(t: &Tmp) -> (PathBuf, Vec<(String, Vec<u8>)>) {
        for n in ["a", "b", "c"] {
            t.write(&format!("src/{n}.bin"), &(0..5000).map(|_| rand::random::<u8>()).collect::<Vec<_>>());
        }
        let out = t.0.join("w.zip");
        create::create(&create::CreateReq { files: vec![t.0.join("src").to_string_lossy().to_string()], out: out.to_string_lossy().to_string(), format: "zip".into(), level: 1, ..Default::default() }, &ctx(vec![])).unwrap();
        let all = read::tests::contents(&out, None).unwrap();
        (out, all)
    }

    #[test]
    fn plain_cuts() {
        let t = Tmp::new();
        let (w, all) = whole(&t);
        for (i, c) in std::fs::read(w).unwrap().chunks(4000).enumerate() {
            t.write(&format!("x.zip.{:03}", i + 1), c);
        }
        // Any part opens the whole.
        assert_eq!(read::tests::contents(&t.0.join("x.zip.001"), None).unwrap(), all);
        assert_eq!(read::tests::contents(&t.0.join("x.zip.003"), None).unwrap(), all);
        std::fs::remove_file(t.0.join("x.zip.002")).unwrap();
        assert!(matches!(files_of(&t.0.join("x.zip.003")), Err(Fail::Msg(m)) if m.contains("x.zip.002")));
        assert!(is_split(&t.0.join("x.zip.001")) && !is_split(&t.0.join("w.zip")));
    }

    #[test]
    fn split_zip() {
        let t = Tmp::new();
        let (w, all) = whole(&t);
        let mut b = std::fs::read(w).unwrap();
        // Same content as if it had been cut every 6000 bytes by the program that made it.
        let end = b.len() - 22;
        let u32_at = |b: &[u8], i: usize| u32::from_le_bytes(b[i..i + 4].try_into().unwrap()) as usize;
        let (size, cd) = (u32_at(&b, end + 12), u32_at(&b, end + 16));
        let mut i = cd;
        while i < cd + size {
            let at = u32_at(&b, i + 42);
            b[i + 34..i + 36].copy_from_slice(&((at / 6000) as u16).to_le_bytes());
            b[i + 42..i + 46].copy_from_slice(&((at % 6000) as u32).to_le_bytes());
            i += 46 + b[i + 28] as usize + b[i + 30] as usize + b[i + 32] as usize;
        }
        let last = (b.len() - 1) / 6000;
        b[end + 4..end + 6].copy_from_slice(&(last as u16).to_le_bytes());
        b[end + 6..end + 8].copy_from_slice(&((cd / 6000) as u16).to_le_bytes());
        b[end + 16..end + 20].copy_from_slice(&((cd % 6000) as u32).to_le_bytes());
        for (i, c) in b.chunks(6000).enumerate() {
            t.write(&if i == last { "y.zip".into() } else { format!("y.z{:02}", i + 1) }, c);
        }
        assert!(last > 1);
        assert_eq!(read::tests::contents(&t.0.join("y.zip"), None).unwrap(), all);
        assert_eq!(read::tests::contents(&t.0.join("y.z01"), None).unwrap(), all);
        std::fs::remove_file(t.0.join("y.z02")).unwrap();
        assert!(read::tests::contents(&t.0.join("y.zip"), None).is_err());
    }
}
