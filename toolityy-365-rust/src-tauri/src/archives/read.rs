//! Reads the archive formats. Two entry points: `list` gives the entries, `visit` decodes the wanted ones in order.

use super::*;
use std::io::{BufReader, Cursor, Seek, SeekFrom};
use std::sync::mpsc::sync_channel;

/// Biggest dictionary accepted, in KiB: the most a decoder may ask in memory.
const MEM_KB: usize = 1_600_000;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Format {
    Zip,
    SevenZ,
    Rar,
    Cab,
    Iso,
    Tar,
    /// A compressed stream, with a tar inside or a single file.
    Gz,
    Bz2,
    Xz,
    Zst,
    Lzma,
    Lz,
}

impl Format {
    pub fn name(self) -> &'static str {
        match self {
            Format::Zip => "ZIP",
            Format::SevenZ => "7z",
            Format::Rar => "RAR",
            Format::Cab => "CAB",
            Format::Iso => "ISO",
            Format::Tar => "TAR",
            Format::Gz => "GZ",
            Format::Bz2 => "BZ2",
            Format::Xz => "XZ",
            Format::Zst => "ZST",
            Format::Lzma => "LZMA",
            Format::Lz => "LZ",
        }
    }
}

type Src = BufReader<parts::Source>;
/// Receives the index of an entry and its content; false stops.
pub type Sink<'a> = &'a mut dyn FnMut(usize, &mut dyn Read) -> Res<bool>;
type Want<'a> = &'a dyn Fn(usize) -> bool;

fn open(path: &Path, ctx: &Arc<Ctx>) -> Res<Src> {
    Ok(BufReader::with_capacity(256 * 1024, parts::Source::open(path, ctx)?))
}

fn damaged<T>(_: impl std::fmt::Display) -> Res<T> {
    msg("Archive abîmée ou incomplète.")
}

fn ext(path: &Path) -> String {
    path.extension().unwrap_or_default().to_string_lossy().to_ascii_lowercase()
}

fn read_up_to(r: &mut dyn Read, n: usize) -> io::Result<Vec<u8>> {
    let mut v = Vec::new();
    r.take(n as u64).read_to_end(&mut v)?;
    Ok(v)
}

/// A real tar header: its checksum is right.
fn is_tar(block: &[u8]) -> bool {
    if block.len() < 512 {
        return false;
    }
    let sum: u32 = block[..512].iter().enumerate().map(|(i, b)| if (148..156).contains(&i) { 32 } else { *b as u32 }).sum();
    let text: String = block[148..156].iter().map(|b| *b as char).collect();
    u32::from_str_radix(text.trim_matches([' ', '\0']), 8) == Ok(sum)
}

/// The content decides, not the extension.
pub fn detect(path: &Path, ctx: &Arc<Ctx>) -> Res<Format> {
    let mut f = open(path, ctx)?;
    let read = |f: &mut Src, at: u64, n: usize| f.seek(SeekFrom::Start(at)).and_then(|_| read_up_to(f, n)).map_err(|e| Fail::Msg(io_text(&e)));
    let head = read(&mut f, 0, 512)?;
    for (magic, format) in [
        (&b"PK\x03\x04"[..], Format::Zip), (b"PK\x05\x06", Format::Zip), (b"PK\x07\x08", Format::Zip), (b"7z\xBC\xAF\x27\x1C", Format::SevenZ),
        (b"Rar!\x1A\x07", Format::Rar), (b"MSCF\0\0\0\0", Format::Cab), (b"\x1F\x8B", Format::Gz), (b"BZh", Format::Bz2),
        (b"\xFD7zXZ\0", Format::Xz), (b"\x28\xB5\x2F\xFD", Format::Zst), (b"LZIP", Format::Lz),
    ] {
        if head.starts_with(magic) {
            return Ok(format);
        }
    }
    let ext = ext(path);
    if is_tar(&head) || (ext == "tar" && head.iter().all(|b| *b == 0)) {
        return Ok(Format::Tar);
    }
    let id = read(&mut f, 32769, 5)?;
    if id == b"CD001" || id == b"BEA01" {
        return Ok(Format::Iso);
    }
    if matches!(ext.as_str(), "lzma" | "tlz") || head.starts_with(b"\x5D\0\0") {
        return Ok(Format::Lzma);
    }
    // A ZIP can follow something else (self-extracting program).
    if zip_full::ZipArchive::new(open(path, ctx)?).map(|z| !z.is_empty()).unwrap_or(false) {
        return Ok(Format::Zip);
    }
    msg("Ce fichier n’est pas une archive prise en charge.")
}

pub fn list(path: &Path, password: Option<&str>, ctx: &Arc<Ctx>) -> Res<Listing> {
    let size = parts::Source::open(path, ctx)?.len();
    ctx.set_total(0);
    ctx.set_read_total(size);
    let format = detect(path, ctx)?;
    let mut out = Listing { format: format.name().into(), archive_size: size, ..Default::default() };
    match format {
        Format::Zip => out.entries = zip_list(&mut zip_open(path, ctx)?)?,
        Format::SevenZ => out.entries = sevenz_open(path, password, ctx)?.0.iter_entries(),
        Format::Rar => out.entries = rar_open(path, password)?.1,
        Format::Cab => out.entries = cab_open(path, ctx)?.1.into_iter().map(|c| c.entry).collect(),
        Format::Iso => out.entries = iso::parse(&mut open(path, ctx)?)?.into_iter().map(|i| i.0).collect(),
        _ => {
            let entries = &mut out.entries;
            let r = stream_walk(path, format, ctx, &mut |_, e, _| {
                entries.push(e);
                Ok(true)
            });
            match r {
                Err(Fail::Msg(m)) if !out.entries.is_empty() => out.warning = Some(m),
                r => r?,
            }
            if out.entries.first().map(|e| e.unknown) == Some(false) || format == Format::Tar {
                out.format = if format == Format::Tar { "TAR".into() } else { format!("TAR.{}", format.name()) };
            }
        }
    }
    if out.entries.len() > MAX_ENTRIES {
        return msg("Cette archive contient plus d’un million d’éléments : elle n’est pas ouverte par sécurité.");
    }
    Ok(out)
}

/// Decodes the entries for which `want` is true.
pub fn visit(path: &Path, password: Option<&str>, want: Want, ctx: &Arc<Ctx>, sink: Sink) -> Res<()> {
    match detect(path, ctx)? {
        Format::Zip => zip_visit(path, password, want, ctx, sink),
        Format::SevenZ => sevenz_visit(path, password, want, ctx, sink),
        Format::Rar => rar_visit(path, password, want, ctx, sink),
        Format::Cab => cab_visit(path, want, ctx, sink),
        Format::Iso => {
            let mut f = open(path, ctx)?;
            for (i, (_, parts)) in iso::parse(&mut f)?.iter().enumerate() {
                if want(i) && !sink(i, &mut iso::Extents::new(&mut f, parts))? {
                    break;
                }
            }
            Ok(())
        }
        f => stream_walk(path, f, ctx, &mut |i, _, r| if want(i) { sink(i, r) } else { Ok(true) }),
    }
}

/// Stands for a content that cannot be read.
struct Broken(String);
impl Read for Broken {
    fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
        Err(io::Error::other(self.0.clone()))
    }
}

// ---------------------------------------------------------------------------
// ZIP
// ---------------------------------------------------------------------------

type Zip = zip_full::ZipArchive<Src>;

pub fn zip_open(path: &Path, ctx: &Arc<Ctx>) -> Res<Zip> {
    zip_full::ZipArchive::new(open(path, ctx)?).or_else(|e| damaged(e))
}

/// The upper half of code page 850. Its letters are the same as in code page 437.
const CP850: &str = "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´\u{AD}±‗¾¶§÷¸°¨·¹³²■\u{A0}";

/// Names that are not UTF-8 come from old DOS or Windows programs.
pub fn old_name(raw: &[u8]) -> String {
    match std::str::from_utf8(raw) {
        Ok(s) => s.into(),
        Err(_) => raw.iter().map(|b| if *b < 128 { *b as char } else { CP850.chars().nth(*b as usize - 128).unwrap_or('_') }).collect(),
    }
}

fn zip_list(z: &mut Zip) -> Res<Vec<Entry>> {
    use zip_full::extra_fields::ExtraField;
    if z.len() > MAX_ENTRIES {
        return Ok(vec![Entry::default(); z.len()]);
    }
    let mut out = Vec::with_capacity(z.len());
    for i in 0..z.len() {
        let f = z.by_index_data(i).or_else(|e| damaged(e))?;
        let mut e = Entry::new(&old_name(f.name_raw()), f.is_dir());
        e.size = f.size();
        e.packed = Some(f.compressed_size());
        e.encrypted = f.encrypted();
        e.mode = f.unix_mode();
        if f.is_symlink() {
            e.link = Some(Link::Soft(String::new()));
        }
        let dos = f.last_modified().and_then(|d| dos_ms(d.datepart(), d.timepart()));
        // The exact date is only given with the content, which may be damaged.
        let exact = z.by_index_raw(i).ok().and_then(|f| f.extra_data_fields().find_map(|x| match x {
            ExtraField::Ntfs(n) if n.mtime() > 0 => filetime_ms(n.mtime()),
            ExtraField::ExtendedTimestamp(t) => t.mod_time().map(|s| s as i32 as i64 * 1000),
            _ => None,
        }));
        e.mtime = exact.or(dos);
        out.push(e);
    }
    Ok(out)
}

/// Windows date (100 ns since 1601) to milliseconds since 1970.
fn filetime_ms(t: u64) -> Option<i64> {
    i64::try_from(t / 10_000).ok().map(|v| v - 11_644_473_600_000)
}

fn zip_visit(path: &Path, password: Option<&str>, want: Want, ctx: &Arc<Ctx>, sink: Sink) -> Res<()> {
    use zip_full::result::ZipError;
    let mut z = zip_open(path, ctx)?;
    for i in (0..z.len()).filter(|i| want(*i)) {
        ctx.check()?;
        let encrypted = z.by_index_data(i).map(|f| f.encrypted()).unwrap_or(false);
        let file = match password {
            Some(p) if encrypted => z.by_index_decrypt(i, p.as_bytes()),
            _ => z.by_index(i),
        };
        let more = match file {
            Ok(mut f) => sink(i, &mut f)?,
            Err(ZipError::InvalidPassword) => return Err(Fail::Password(true)),
            Err(ZipError::UnsupportedArchive(ZipError::PASSWORD_REQUIRED)) => return Err(Fail::Password(false)),
            Err(ZipError::CompressionMethodNotSupported(n)) => sink(i, &mut Broken(format!("compression non prise en charge ({n})")))?,
            Err(e) => sink(i, &mut Broken(e.to_string()))?,
        };
        if !more {
            break;
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 7z
// ---------------------------------------------------------------------------

struct Seven(sevenz_rust2::Archive);

impl Seven {
    fn iter_entries(&self) -> Vec<Entry> {
        self.0.files.iter().enumerate().map(|(i, f)| {
            let mut e = Entry::new(&f.name, f.is_directory);
            e.size = f.size;
            e.encrypted = f.has_stream && self.0.is_file_encrypted(i);
            e.mtime = f.has_last_modified_date.then(|| filetime_ms(f.last_modified_date.into())).flatten();
            // 7-Zip stores the Unix rights in the upper half of the attributes.
            if f.has_windows_attributes && f.windows_attributes & 0x8000 != 0 {
                let mode = f.windows_attributes >> 16;
                e.mode = Some(mode);
                if mode & 0o170000 == 0o120000 {
                    e.link = Some(Link::Soft(String::new()));
                }
            }
            e.refused |= f.is_anti_item;
            e
        }).collect()
    }
}

fn sevenz_open(path: &Path, password: Option<&str>, ctx: &Arc<Ctx>) -> Res<(Seven, Src)> {
    use sevenz_rust2::{Archive, Error, Password};
    let mut f = open(path, ctx)?;
    match Archive::read_with_memory_limit(&mut f, &password.map(Password::new).unwrap_or_else(Password::empty), MEM_KB) {
        Ok(a) if a.files.len() <= MAX_ENTRIES => Ok((Seven(a), f)),
        Ok(_) => msg("Cette archive contient trop d’éléments."),
        Err(Error::PasswordRequired) => Err(Fail::Password(false)),
        Err(Error::MaybeBadPassword(_)) => Err(Fail::Password(true)),
        Err(e) => {
            // Encrypted names and a wrong password look like damage.
            let mut f = open(path, ctx)?;
            if password.is_some() && matches!(Archive::read_with_memory_limit(&mut f, &Password::empty(), MEM_KB), Err(Error::PasswordRequired)) {
                return Err(Fail::Password(true));
            }
            damaged(e)
        }
    }
}

/// The entries as the format writes them, in the order of `list`.
pub fn sevenz_entries(path: &Path, password: Option<&str>, ctx: &Arc<Ctx>) -> Res<Vec<sevenz_rust2::ArchiveEntry>> {
    Ok(sevenz_open(path, password, ctx)?.0 .0.files)
}

fn sevenz_visit(path: &Path, password: Option<&str>, want: Want, ctx: &Arc<Ctx>, sink: Sink) -> Res<()> {
    use sevenz_rust2::{BlockDecoder, Error, Password};
    let (Seven(a), mut f) = sevenz_open(path, password, ctx)?;
    let pass = password.map(Password::new).unwrap_or_else(Password::empty);
    let mut by_block: Vec<Vec<usize>> = vec![vec![]; a.blocks.len()];
    for i in (0..a.files.len()).filter(|i| want(*i)) {
        if let Some(b) = a.stream_map.file_block_index[i] {
            by_block[b].push(i);
        }
    }
    for (b, wanted) in by_block.iter().enumerate() {
        ctx.check()?;
        let Some(last) = wanted.last().copied() else { continue };
        if password.is_none() && a.is_file_encrypted(last) {
            return Err(Fail::Password(false));
        }
        let mut index = a.stream_map.block_first_file_index[b];
        let mut answer: Option<Res<bool>> = None;
        let mut given = 0;
        let r = BlockDecoder::new_with_memory_limit(2, MEM_KB, b, &a, &pass, &mut f).for_each_entries(&mut |_, r| {
            let i = index;
            index += 1;
            if wanted.binary_search(&i).is_err() {
                return Ok(i < last);
            }
            given += 1;
            let s = sink(i, r);
            let go = matches!(s, Ok(true));
            if !go {
                answer = Some(s);
            }
            Ok(go && i < last)
        });
        match answer {
            Some(Ok(_)) => return Ok(()),
            Some(Err(e)) => return Err(e),
            None => {}
        }
        if let Err(e) = r {
            ctx.check()?;
            if a.is_file_encrypted(last) && given == 0 || matches!(e, Error::MaybeBadPassword(_)) {
                return Err(Fail::Password(true));
            }
            // The rest of this block is lost, the next blocks may be fine.
            for i in &wanted[given..] {
                if !sink(*i, &mut Broken(e.to_string()))? {
                    return Ok(());
                }
            }
        }
    }
    for i in (0..a.files.len()).filter(|i| a.stream_map.file_block_index[*i].is_none() && want(*i)) {
        if !sink(i, &mut io::empty())? {
            break;
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// RAR (reading only)
// ---------------------------------------------------------------------------

fn rar_fail(e: &rars::Error) -> Fail {
    use rars::ErrorKind as K;
    match e.kind() {
        K::PasswordRequired => Fail::Password(false),
        K::BadPassword => Fail::Password(true),
        K::ResourceLimit => Fail::Msg("Cette archive RAR demande trop de mémoire (plus de 1 Go) ou contient trop d’éléments.".into()),
        K::UnsupportedFormat | K::UnsupportedFeature => Fail::Msg("Cette forme d’archive RAR n’est pas prise en charge.".into()),
        _ => Fail::Msg("Archive RAR abîmée ou incomplète.".into()),
    }
}

fn rar_options(password: Option<&str>) -> rars::ArchiveReadOptions<'_> {
    rars::ArchiveReadOptions::with_optional_password(password.map(str::as_bytes))
        .with_max_rar50_dictionary_bytes(1 << 30)
        .with_max_header_count(MAX_ENTRIES as u64)
        .with_solid_skip_budget(u64::MAX)
        .with_threads(2)
}

/// First file of the set to which this one belongs: "a.part1.rar" for "a.part3.rar", "a.rar" for "a.r05".
fn rar_first(path: &Path) -> PathBuf {
    let name = path.file_name().unwrap_or_default().to_string_lossy().to_string();
    let low = name.to_ascii_lowercase();
    if let Some((base, n)) = low.strip_suffix(".rar").and_then(|s| s.rsplit_once(".part")) {
        if !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()) {
            let start = base.len() + ".part".len();
            return path.with_file_name(format!("{}{:0w$}{}", &name[..start], 1, &name[start + n.len()..], w = n.len()));
        }
    }
    let e = ext(path);
    if e.len() == 3 && e.starts_with('r') && e[1..].bytes().all(|b| b.is_ascii_digit()) { path.with_extension("rar") } else { path.into() }
}

/// Every volume of the set, and its entries.
fn rar_open(path: &Path, password: Option<&str>) -> Res<(Vec<rars::Archive>, Vec<Entry>)> {
    if parts::is_split(path) {
        return msg("Cette archive RAR a été coupée par un autre programme (.001) : réunissez d’abord ses parties.");
    }
    let path = &rar_first(path);
    if !path.exists() {
        return msg(format!("Il manque une partie de l’archive : {}.", path.file_name().unwrap_or_default().to_string_lossy()));
    }
    let read = |p: &Path| rars::ArchiveReader::read_path_with_options(p, rar_options(password)).map_err(|e| rar_fail(&e));
    let mut all = vec![read(path)?];
    if all[0].is_volume() {
        if all[0].is_first_volume() == Some(false) {
            return msg("Cette archive RAR est en plusieurs parties : ouvrez la première.");
        }
        // Old volumes have no end mark: their last file says that it goes on.
        let goes_on = |a: &rars::Archive| a.has_next_volume().unwrap_or_else(|| a.members().last().map(|m| m.meta.is_split_after).unwrap_or(false));
        while goes_on(&all[all.len() - 1]) {
            let Some(next) = all[0].volume_path(path, all.len()) else { break };
            if !next.exists() {
                return msg(format!("Il manque une partie de l’archive : {}.", next.file_name().unwrap_or_default().to_string_lossy()));
            }
            all.push(read(&next)?);
        }
    }
    let members = if all.len() == 1 { all[0].members().collect() } else { rars::volume_members(&all).map_err(|e| rar_fail(&e))? };
    let entries = members.iter().map(|m| {
        let x = &m.meta;
        let mut e = Entry::new(&old_name(&x.name), x.is_directory);
        e.size = x.unpacked_size;
        e.packed = Some(x.packed_size);
        e.encrypted = x.is_encrypted;
        e.mtime = x.modification_time().and_then(|t| i64::try_from(t.unix_nanoseconds() / 1_000_000).ok());
        if x.attr_source() == rars::AttrSource::Unix {
            e.mode = Some(x.file_attr as u32);
            if x.file_attr & 0o170000 == 0o120000 {
                e.link = Some(Link::Soft(String::new()));
            }
        }
        if x.is_redirection {
            e.link = Some(match m.readable_redirection() {
                Some(r) if r.redirection_type >= 4 => Link::Hard(clean_path(&old_name(&r.target_name)).0),
                Some(r) => Link::Soft(old_name(&r.target_name)),
                None => Link::Soft("?".into()),
            });
        }
        e
    }).collect();
    Ok((all, entries))
}

/// What the decoding thread sends.
enum Piece {
    Begin(usize),
    Data(Vec<u8>),
    End,
}

struct PieceWriter(std::sync::mpsc::SyncSender<Piece>);
impl io::Write for PieceWriter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.0.send(Piece::Data(buf.to_vec())).map_err(|_| io::Error::other(CANCELLED))?;
        Ok(buf.len())
    }
    /// Called once the content was verified.
    fn flush(&mut self) -> io::Result<()> {
        self.0.send(Piece::End).map_err(|_| io::Error::other(CANCELLED))
    }
}

struct PieceReader<'a> {
    rx: &'a Receiver<Piece>,
    now: Cursor<Vec<u8>>,
    ended: bool,
    /// The next entry started before the end of this one.
    next: Option<usize>,
    stop: &'a dyn Fn() -> bool,
}

impl PieceReader<'_> {
    fn recv(&self) -> Option<Piece> {
        loop {
            match self.rx.recv_timeout(Duration::from_millis(200)) {
                Ok(p) => return Some(p),
                Err(RecvTimeoutError::Disconnected) => return None,
                Err(RecvTimeoutError::Timeout) if (self.stop)() => return None,
                Err(RecvTimeoutError::Timeout) => {}
            }
        }
    }
}

impl Read for PieceReader<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        loop {
            let n = self.now.read(buf)?;
            if n > 0 || self.ended || buf.is_empty() {
                return Ok(n);
            }
            match self.recv() {
                Some(Piece::Data(d)) => self.now = Cursor::new(d),
                Some(Piece::End) => self.ended = true,
                other => {
                    if let Some(Piece::Begin(i)) = other {
                        self.next = Some(i);
                    }
                    self.ended = true;
                    return Err(io::Error::other("contenu abîmé"));
                }
            }
        }
    }
}

/// The RAR reader pushes the content: a thread decodes, this one hands it over.
fn rar_visit(path: &Path, password: Option<&str>, want: Want, ctx: &Arc<Ctx>, sink: Sink) -> Res<()> {
    let (all, entries) = rar_open(path, password)?;
    let wanted: Vec<bool> = entries.iter().enumerate().map(|(i, e)| want(i) && !e.dir && (e.link.is_none() || e.link == Some(Link::Soft(String::new())))).collect();
    // Folders and links have no content to decode.
    for i in (0..entries.len()).filter(|i| want(*i) && !wanted[*i]) {
        if !sink(i, &mut io::empty())? {
            return Ok(());
        }
    }
    let Some(last) = wanted.iter().rposition(|w| *w) else { return Ok(()) };
    let names: Vec<&str> = entries.iter().map(|e| e.path.as_str()).collect();
    let token = rars::ReadCancellation::new();
    let (tx, rx) = sync_channel::<Piece>(16);
    std::thread::scope(|s| {
        let (all, wanted, names, token) = (&all, &wanted, &names, &token);
        let worker = s.spawn(move || -> rars::Result<()> {
            let options = rar_options(password).with_cancellation(token);
            let begin = |i: usize| -> rars::Result<Box<dyn io::Write>> {
                tx.send(Piece::Begin(i)).map_err(|_| rars::Error::Cancelled)?;
                Ok(Box::new(PieceWriter(tx.clone())))
            };
            let mut at = 0;
            if all.len() == 1 {
                all[0].extract_with_control_and_errors(options, |_| {
                    let i = at;
                    at += 1;
                    Ok(if i > last { rars::ExtractionDecision::Stop } else if wanted[i] { rars::ExtractionDecision::Extract(begin(i)?) } else { rars::ExtractionDecision::Skip })
                }, |_, e| Ok(if matches!(rar_fail(e), Fail::Password(_)) { rars::ExtractionErrorAction::Abort } else { rars::ExtractionErrorAction::Continue }))?;
                Ok(())
            } else {
                rars::extract_volumes_to_with_options(all, options, |m| {
                    let name = clean_path(&old_name(m.name_bytes())).0;
                    let Some(i) = (at..names.len()).find(|i| names[*i] == name) else { return Ok(Box::new(io::sink()) as Box<dyn io::Write>) };
                    at = i + 1;
                    if wanted[i] { begin(i) } else { Ok(Box::new(io::sink())) }
                })
            }
        });
        let stop = || {
            if ctx.cancelled() {
                token.cancel();
            }
            ctx.cancelled()
        };
        let mut r = PieceReader { rx: &rx, now: Cursor::default(), ended: true, next: None, stop: &stop };
        let mut answer: Option<Res<()>> = None;
        while answer.is_none() {
            let i = match r.next.take().map(Piece::Begin).or_else(|| r.recv()) {
                Some(Piece::Begin(i)) => i,
                Some(_) => continue,
                None => break,
            };
            r.ended = false;
            match sink(i, &mut r) {
                Ok(true) => {
                    // The end of a content that was not read to the end.
                    let _ = io::copy(&mut r, &mut io::sink());
                }
                Ok(false) => answer = Some(Ok(())),
                Err(e) => answer = Some(Err(e)),
            }
        }
        token.cancel();
        drop(r);
        drop(rx);
        let end = worker.join().unwrap_or(Err(rars::Error::InvalidHeader("internal")));
        ctx.check()?;
        match (answer, end) {
            (Some(a), _) => a,
            (None, Err(e)) => Err(rar_fail(&e)),
            (None, Ok(())) => Ok(()),
        }
    })
}

// ---------------------------------------------------------------------------
// CAB
// ---------------------------------------------------------------------------

struct CabFile {
    entry: Entry,
    folder: usize,
    offset: u64,
}

/// The file with another header and more bytes at the end.
struct Overlay {
    file: Src,
    len: u64,
    head: Vec<u8>,
    tail: Vec<u8>,
    pos: u64,
}

impl Read for Overlay {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let (p, h) = (self.pos, self.head.len() as u64);
        let n = if p < h {
            (&self.head[p as usize..]).read(buf)?
        } else if p < self.len {
            self.file.seek(SeekFrom::Start(p))?;
            let max = buf.len().min((self.len - p) as usize);
            self.file.read(&mut buf[..max])?
        } else {
            let at = (p - self.len).min(self.tail.len() as u64) as usize;
            (&self.tail[at..]).read(buf)?
        };
        self.pos += n as u64;
        Ok(n)
    }
}

impl Seek for Overlay {
    fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
        self.pos = match to {
            SeekFrom::Start(p) => p,
            SeekFrom::Current(d) => self.pos.saturating_add_signed(d),
            SeekFrom::End(d) => (self.len + self.tail.len() as u64).saturating_add_signed(d),
        };
        Ok(self.pos)
    }
}

/// Reads the list of files. The first value is a cabinet whose files "0", "1"… are the whole compressed
/// folders: the `cab` crate starts again from the beginning for each file, which is endless on big cabinets.
fn cab_open(path: &Path, ctx: &Arc<Ctx>) -> Res<(cab::Cabinet<Overlay>, Vec<CabFile>)> {
    let mut f = open(path, ctx)?;
    let len = f.seek(SeekFrom::End(0)).unwrap_or(0);
    let mut head = vec![0u8; 36];
    let mut go = || -> io::Result<Vec<CabFile>> {
        f.seek(SeekFrom::Start(0))?;
        f.read_exact(&mut head)?;
        let u32_at = |b: &[u8], i: usize| u32::from_le_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]]);
        let u16_at = |b: &[u8], i: usize| u16::from_le_bytes([b[i], b[i + 1]]);
        let count = u16_at(&head, 28);
        f.seek(SeekFrom::Start(u32_at(&head, 16) as u64))?;
        let mut out = Vec::new();
        for _ in 0..count {
            let mut b = [0u8; 16];
            f.read_exact(&mut b)?;
            let mut name = Vec::new();
            loop {
                let mut c = [0u8; 1];
                f.read_exact(&mut c)?;
                if c[0] == 0 || name.len() > 1024 {
                    break;
                }
                name.push(c[0]);
            }
            // Bit 0x80: UTF-8 name. Otherwise the Windows western page, close to Latin-1.
            let name = if u16_at(&b, 14) & 0x80 != 0 { String::from_utf8_lossy(&name).to_string() } else { name.iter().map(|c| *c as char).collect() };
            let mut entry = Entry::new(&name, false);
            entry.size = u32_at(&b, 0) as u64;
            entry.mtime = dos_ms(u16_at(&b, 10), u16_at(&b, 12));
            out.push(CabFile { entry, folder: u16_at(&b, 8) as usize, offset: u32_at(&b, 4) as u64 });
        }
        Ok(out)
    };
    let files = go().or_else(|e| damaged(io_text(&e)))?;
    let folders = u16::from_le_bytes([head[26], head[27]]) as usize;
    if files.iter().any(|c| c.folder >= folders) {
        return msg("Ce fichier CAB est coupé en plusieurs parties : ce type n’est pas pris en charge.");
    }
    let mut tail = Vec::new();
    for i in 0..folders {
        let size = files.iter().filter(|c| c.folder == i).map(|c| c.offset + c.entry.size).max().unwrap_or(0).min(u32::MAX as u64) as u32;
        tail.extend(size.to_le_bytes());
        tail.extend(0u32.to_le_bytes());
        tail.extend((i as u16).to_le_bytes());
        tail.extend([0x21, 0, 0, 0, 0x20, 0]);
        tail.extend(format!("{i}\0").bytes());
    }
    head[16..20].copy_from_slice(&(len as u32).to_le_bytes());
    head[28..30].copy_from_slice(&(folders as u16).to_le_bytes());
    let cabinet = cab::Cabinet::new(Overlay { file: open(path, ctx)?, len, head, tail, pos: 0 }).or_else(|e| damaged(e))?;
    Ok((cabinet, files))
}

fn cab_visit(path: &Path, want: Want, ctx: &Arc<Ctx>, sink: Sink) -> Res<()> {
    let (mut cabinet, files) = cab_open(path, ctx)?;
    let mut order: Vec<usize> = (0..files.len()).filter(|i| want(*i)).collect();
    order.sort_by_key(|i| (files[*i].folder, files[*i].offset));
    let mut at = 0;
    while at < order.len() {
        let folder = files[order[at]].folder;
        let end = at + order[at..].iter().take_while(|i| files[**i].folder == folder).count();
        // A new reader is needed only when two files share the same bytes.
        while at < end {
            let mut pos = 0;
            let mut data = match cabinet.read_file(&folder.to_string()) {
                Ok(d) => d,
                Err(e) => {
                    for i in &order[at..end] {
                        if !sink(*i, &mut Broken(e.to_string()))? {
                            return Ok(());
                        }
                    }
                    at = end;
                    break;
                }
            };
            while at < end && files[order[at]].offset >= pos {
                let (i, f) = (order[at], &files[order[at]]);
                at += 1;
                let skipped = io::copy(&mut (&mut data).take(f.offset - pos), &mut io::sink());
                pos = f.offset + f.entry.size;
                let go = match skipped {
                    Ok(_) => {
                        let mut part = Exact { inner: &mut data, left: f.entry.size };
                        let go = sink(i, &mut part)?;
                        let _ = io::copy(&mut part, &mut io::sink());
                        go
                    }
                    Err(e) => sink(i, &mut Broken(e.to_string()))?,
                };
                ctx.check()?;
                if !go {
                    return Ok(());
                }
            }
        }
    }
    Ok(())
}

/// Exactly `left` bytes: less is an error.
struct Exact<R> {
    inner: R,
    left: u64,
}
impl<R: Read> Read for Exact<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let max = buf.len().min(self.left.min(usize::MAX as u64) as usize);
        if max == 0 {
            return Ok(0);
        }
        let n = self.inner.read(&mut buf[..max])?;
        if n == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        self.left -= n as u64;
        Ok(n)
    }
}

// ---------------------------------------------------------------------------
// TAR and compressed streams
// ---------------------------------------------------------------------------

fn decoder(path: &Path, format: Format, ctx: &Arc<Ctx>) -> Res<Box<dyn Read>> {
    let f = open(path, ctx)?;
    let bad = |_: io::Error| Fail::Msg("Archive abîmée ou incomplète.".into());
    Ok(match format {
        Format::Gz => Box::new(flate2::bufread::MultiGzDecoder::new(f)),
        Format::Bz2 => Box::new(bzip2::bufread::MultiBzDecoder::new(f)),
        Format::Xz => Box::new(lzma_rust2::XzReader::new_mem_limit(f, true, MEM_KB as u32)),
        Format::Lz => Box::new(lzma_rust2::LzipReader::new(f)),
        Format::Lzma => Box::new(lzma_rust2::LzmaReader::new_mem_limit(f, MEM_KB as u32, None).map_err(bad)?),
        Format::Zst => {
            let mut d = zstd::stream::read::Decoder::with_buffer(f).map_err(bad)?;
            d.window_log_max(30).map_err(bad)?;
            Box::new(d)
        }
        _ => Box::new(f),
    })
}

/// Goes through a tar, or gives the only file of a compressed stream.
fn stream_walk(path: &Path, format: Format, ctx: &Arc<Ctx>, f: &mut dyn FnMut(usize, Entry, &mut dyn Read) -> Res<bool>) -> Res<()> {
    let bad = |e: io::Error| if ctx.cancelled() { Fail::Cancelled } else { Fail::Msg(format!("Archive abîmée ou incomplète ({}).", io_text(&e))) };
    let mut stream = decoder(path, format, ctx)?;
    // A damaged beginning is reported when the content is read.
    let head = read_up_to(&mut stream, 512);
    let zeros = head.as_ref().map(|h| h.len() == 512 && h.iter().all(|b| *b == 0)).unwrap_or(false);
    let tar_name = ["tar", "tgz", "tbz2", "txz", "tzst", "tlz"].contains(&ext(path).as_str()) || path.file_stem().map(|s| s.to_string_lossy().to_ascii_lowercase().ends_with(".tar")).unwrap_or(false);
    let head = match head {
        Ok(h) if format == Format::Tar || is_tar(&h) || (zeros && tar_name) => h,
        Ok(h) => {
            let name = path.file_stem().unwrap_or_default().to_string_lossy().to_string();
            let e = Entry { unknown: true, mtime: std::fs::metadata(path).ok().and_then(|m| ms(m.modified())), ..Entry::new(&name, false) };
            return f(0, e, &mut Cursor::new(h).chain(stream)).map(|_| ());
        }
        Err(e) => return Err(bad(e)),
    };
    let mut all = Cursor::new(head).chain(stream);
    {
        let mut tar = tar::Archive::new(&mut all);
        for (i, item) in tar.entries().map_err(bad)?.enumerate() {
            ctx.check()?;
            if i >= MAX_ENTRIES {
                return msg("Cette archive contient plus d’un million d’éléments : elle n’est pas ouverte par sécurité.");
            }
            let mut item = item.map_err(bad)?;
            let text = |b: &[u8]| match std::str::from_utf8(b) {
                Ok(s) => s.to_string(),
                Err(_) => b.iter().map(|c| *c as char).collect(),
            };
            let kind = item.header().entry_type();
            let mut e = Entry::new(&text(&item.path_bytes()), kind.is_dir());
            e.size = item.size();
            e.mtime = item.header().mtime().ok().and_then(|s| i64::try_from(s).ok()).and_then(|s| s.checked_mul(1000));
            e.mode = item.header().mode().ok();
            let target = item.link_name_bytes().map(|b| text(&b)).unwrap_or_default();
            if kind.is_symlink() {
                e.link = Some(Link::Soft(if target.is_empty() { "?".into() } else { target }));
            } else if kind.is_hard_link() {
                e.link = Some(Link::Hard(clean_path(&target).0));
            } else if !(kind.is_file() || kind.is_dir() || kind.is_contiguous() || kind.is_gnu_sparse()) {
                e.refused = true;
            }
            if !f(i, e, &mut item)? {
                return Ok(());
            }
        }
    }
    // Reading to the end checks the last checksum. Padding is short: do not follow an endless one.
    io::copy(&mut all.take(64 << 20), &mut io::sink()).map_err(bad)?;
    Ok(())
}

#[cfg(test)]
pub mod tests {
    use super::super::tests::*;
    use super::*;
    use std::io::Write;

    /// Every file as (path, content).
    pub fn contents(path: &Path, password: Option<&str>) -> Res<Vec<(String, Vec<u8>)>> {
        let c = ctx(vec![]);
        let l = list(path, password, &c)?;
        let mut out = Vec::new();
        visit(path, password, &|i| !l.entries[i].dir, &c, &mut |i, r| {
            let mut v = Vec::new();
            r.read_to_end(&mut v).map_err(|e| Fail::Msg(e.to_string()))?;
            out.push((l.entries[i].path.clone(), v));
            Ok(true)
        })?;
        out.sort();
        Ok(out)
    }

    fn tar_bytes() -> Vec<u8> {
        let mut b = tar::Builder::new(Vec::new());
        for (n, d) in [("dossier/é.txt", "bonjour"), ("b.txt", "monde")] {
            let mut h = tar::Header::new_gnu();
            h.set_size(d.len() as u64);
            h.set_mode(0o644);
            h.set_mtime(1_600_000_000);
            b.append_data(&mut h, n, d.as_bytes()).unwrap();
        }
        b.into_inner().unwrap()
    }

    fn expected() -> Vec<(String, Vec<u8>)> {
        vec![("b.txt".into(), b"monde".to_vec()), ("dossier/é.txt".into(), b"bonjour".to_vec())]
    }

    #[test]
    fn tar_in_every_compression() {
        let t = Tmp::new();
        let raw = tar_bytes();
        let gz = { let mut e = flate2::write::GzEncoder::new(Vec::new(), Default::default()); e.write_all(&raw).unwrap(); e.finish().unwrap() };
        let bz = { let mut e = bzip2::write::BzEncoder::new(Vec::new(), bzip2::Compression::fast()); e.write_all(&raw).unwrap(); e.finish().unwrap() };
        let xz = { let mut e = lzma_rust2::XzWriter::new(Vec::new(), lzma_rust2::XzOptions::with_preset(1)).unwrap(); e.write_all(&raw).unwrap(); e.finish().unwrap() };
        let lzma = { let mut e = lzma_rust2::LzmaWriter::new_use_header(Vec::new(), &lzma_rust2::LzmaOptions::with_preset(1), None).unwrap(); e.write_all(&raw).unwrap(); e.finish().unwrap() };
        let zst = zstd::encode_all(&raw[..], 3).unwrap();
        for (name, data) in [("a.tar", raw), ("a.tgz", gz), ("a.tar.bz2", bz), ("a.txz", xz), ("a.tar.lzma", lzma), ("a.tzst", zst)] {
            let p = t.write(name, &data);
            assert_eq!(contents(&p, None).unwrap(), expected(), "{name}");
            let l = list(&p, None, &ctx(vec![])).unwrap();
            assert!(l.format.starts_with("TAR"), "{name} {}", l.format);
            assert_eq!(l.entries[0].mtime, Some(1_600_000_000_000));
            // Cut in the middle: an error or a warning, never a silent success.
            let cut = t.write(&format!("cut-{name}"), &data[..data.len() / 2]);
            let c = ctx(vec![]);
            assert!(list(&cut, None, &c).map(|l| l.warning.is_some()).unwrap_or(true), "{name}");
        }
    }

    #[test]
    fn single_compressed_file() {
        let t = Tmp::new();
        let mut e = flate2::write::GzEncoder::new(Vec::new(), Default::default());
        e.write_all(b"texte").unwrap();
        let p = t.write("notes.txt.gz", &e.finish().unwrap());
        assert_eq!(contents(&p, None).unwrap(), [("notes.txt".to_string(), b"texte".to_vec())]);
        let l = list(&p, None, &ctx(vec![])).unwrap();
        assert!(l.entries[0].unknown && l.format == "GZ");
    }

    #[test]
    fn old_dos_names() {
        assert_eq!(old_name(b"\x82t\x82.txt"), "été.txt");
        assert_eq!(old_name(b"\xb7 \xd2\x90"), "À ÊÉ");
        assert_eq!(old_name("déjà".as_bytes()), "déjà");
        assert_eq!(CP850.chars().count(), 128);
    }

    #[test]
    fn zip_methods_and_passwords() {
        use zip_full::{write::SimpleFileOptions, AesMode, CompressionMethod as M, ZipWriter};
        let t = Tmp::new();
        let mut z = ZipWriter::new(std::fs::File::create(t.0.join("a.zip")).unwrap());
        for (n, m) in [("s", M::Stored), ("d", M::Deflated), ("b", M::Bzip2), ("z", M::Zstd), ("x", M::Xz)] {
            z.start_file(n, SimpleFileOptions::default().compression_method(m)).unwrap();
            z.write_all(n.repeat(5000).as_bytes()).unwrap();
        }
        z.start_file("secret", SimpleFileOptions::default().with_aes_encryption(AesMode::Aes256, "clé")).unwrap();
        z.write_all(b"cache").unwrap();
        z.finish().unwrap();
        let p = t.0.join("a.zip");
        assert_eq!(contents(&p, None), Err(Fail::Password(false)));
        assert_eq!(contents(&p, Some("non")), Err(Fail::Password(true)));
        let all = contents(&p, Some("clé")).unwrap();
        assert_eq!(all.len(), 6);
        assert!(all.iter().all(|(n, d)| if n == "secret" { d == b"cache" } else { d == n.repeat(5000).as_bytes() }));
    }

    /// ZIP made by hand: DOS name, old ZipCrypto password.
    #[test]
    fn zip_dos_name() {
        let mut z = Vec::new();
        let (name, data) = (b"\x82t\x82.txt", b"abc");
        let crc = { let mut c = flate2::Crc::new(); c.update(data); c.sum() };
        let common = |v: &mut Vec<u8>| {
            v.extend([20, 0, 0, 0, 0, 0, 0, 0, 0x21, 0x50]);
            v.extend(crc.to_le_bytes());
            v.extend(3u32.to_le_bytes());
            v.extend(3u32.to_le_bytes());
            v.extend((name.len() as u16).to_le_bytes());
            v.extend([0, 0]);
        };
        z.extend(b"PK\x03\x04");
        common(&mut z);
        z.extend(name);
        z.extend(data);
        let at = z.len() as u32;
        z.extend(b"PK\x01\x02\x14\0");
        common(&mut z);
        z.extend([0; 14]);
        z.extend(name);
        let size = z.len() as u32 - at;
        z.extend(b"PK\x05\x06\0\0\0\0\x01\0\x01\0");
        z.extend(size.to_le_bytes());
        z.extend(at.to_le_bytes());
        z.extend([0, 0]);
        let t = Tmp::new();
        let p = t.write("dos.zip", &z);
        assert_eq!(contents(&p, None).unwrap(), [("été.txt".to_string(), b"abc".to_vec())]);
        assert_eq!(list(&p, None, &ctx(vec![])).unwrap().entries[0].mtime, local_ms(2020, 1, 1, 0, 0, 0));
    }

    #[test]
    fn cab_with_two_files() {
        let mut c = cab::CabinetBuilder::new();
        let f = c.add_folder(cab::CompressionType::MsZip);
        for n in ["un.txt", "sous\\deux.txt", "vide", "trois"] {
            f.add_file(n);
        }
        c.add_folder(cab::CompressionType::None).add_file("dernier");
        let mut w = c.build(Cursor::new(Vec::new())).unwrap();
        while let Some(mut f) = w.next_file().unwrap() {
            let n = f.file_name().to_string();
            if n != "vide" {
                f.write_all(n.repeat(9000).as_bytes()).unwrap();
            }
        }
        let t = Tmp::new();
        let p = t.write("a.cab", w.finish().unwrap().get_ref());
        let all = contents(&p, None).unwrap();
        assert_eq!(all.iter().map(|x| x.0.as_str()).collect::<Vec<_>>(), ["dernier", "sous/deux.txt", "trois", "un.txt", "vide"]);
        assert!(all.iter().all(|(n, d)| n == "vide" && d.is_empty() || *d == n.replace('/', "\\").repeat(9000).as_bytes()));
        // Only one of them, in the middle of the compressed folder.
        let mut got = Vec::new();
        visit(&p, None, &|i| i == 3, &ctx(vec![]), &mut |_, r| Ok(r.read_to_end(&mut got).is_ok())).unwrap();
        assert_eq!(got, "trois".repeat(9000).as_bytes());
    }

    #[test]
    fn garbage_is_refused_without_a_crash() {
        let t = Tmp::new();
        for (n, d) in [("a.zip", &b"PK\x03\x04garbage"[..]), ("b.7z", b"7z\xBC\xAF\x27\x1C\0\x04aaaaaaaaaaaaaaaaaaaaaaaaaaaa"), ("c.rar", b"Rar!\x1A\x07\x01\0zzzzzzzzzz"), ("d.cab", b"MSCF\0\0\0\0zz"), ("e.txt", b"bonjour"), ("f.xz", b"\xFD7zXZ\0\0"), ("vide.zip", b"")] {
            let p = t.write(n, d);
            assert!(matches!(contents(&p, None), Err(Fail::Msg(_))), "{n}");
        }
    }
}
