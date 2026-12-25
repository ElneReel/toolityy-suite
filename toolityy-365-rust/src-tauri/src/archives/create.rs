//! Makes a ZIP or a 7z. The archive gets its name only when it is complete.

use super::*;
use std::fs::File;
use std::io::{BufWriter, Seek, Write};

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CreateReq {
    pub files: Vec<String>,
    pub out: String,
    /// "zip" or "7z".
    pub format: String,
    pub password: Option<String>,
    /// 1 fast, 5 normal, 9 small.
    pub level: u32,
    /// 7z only: the names are hidden too.
    pub hide_names: bool,
}

pub struct Item {
    pub path: PathBuf,
    pub name: String,
    pub dir: bool,
    pub size: u64,
    pub mtime: Option<i64>,
}

/// Every file and folder to add. Links are not followed: they could lead to the whole disk, or loop.
pub fn collect(files: &[String], out: &Path, report: &mut Report, ctx: &Ctx) -> Res<Vec<Item>> {
    let mut items = Vec::new();
    let mut tops: std::collections::HashSet<String> = Default::default();
    for f in files {
        let root = Path::new(f);
        let first = root.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| f.chars().filter(|c| c.is_alphanumeric()).collect());
        // Two chosen items may have the same name in different folders.
        let (stem, ext) = split_ext(&first);
        let mut top = first.clone();
        let mut n = 2;
        while !tops.insert(top.to_lowercase()) {
            top = format!("{stem} ({n}){ext}");
            n += 1;
        }
        for e in walkdir::WalkDir::new(root).follow_links(false).sort_by_file_name() {
            ctx.check()?;
            let e = match e {
                Ok(e) => e,
                Err(e) => {
                    report.error(format!("{} : {}", e.path().unwrap_or(root).display(), e.io_error().map(io_text).unwrap_or_else(|| "illisible".into())));
                    continue;
                }
            };
            if e.path() == out {
                continue;
            }
            if e.path_is_symlink() || !(e.file_type().is_dir() || e.file_type().is_file()) {
                report.error(format!("{} : raccourci (lien) non ajouté", e.path().display()));
                continue;
            }
            let rel = e.path().strip_prefix(root).unwrap_or(Path::new("")).to_string_lossy().replace(std::path::MAIN_SEPARATOR, "/");
            let name = if rel.is_empty() { top.clone() } else { format!("{top}/{rel}") };
            let meta = e.metadata().map_err(|x| format!("{} : {}", e.path().display(), x))?;
            items.push(Item { path: e.path().into(), name, dir: meta.is_dir(), size: if meta.is_dir() { 0 } else { meta.len() }, mtime: ms(meta.modified()) });
        }
    }
    Ok(items)
}

/// Opened only when its turn comes: Windows does not allow thousands of open files.
struct Lazy<'a> {
    path: PathBuf,
    name: String,
    file: Option<File>,
    done: bool,
    ctx: &'a Ctx,
}

impl Read for Lazy<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.ctx.cancelled() {
            return Err(io::Error::other(CANCELLED));
        }
        if self.done {
            return Ok(0);
        }
        let explain = |e: io::Error| io::Error::other(format!("« {} » : {}", self.name, io_text(&e)));
        if self.file.is_none() {
            self.file = Some(File::open(&self.path).map_err(explain)?);
        }
        let Some(f) = &mut self.file else { return Ok(0) };
        let n = f.read(buf).map_err(explain)?;
        if n == 0 && !buf.is_empty() {
            self.file = None;
            self.done = true;
        }
        self.ctx.step(&self.name, n as u64);
        Ok(n)
    }
}

pub fn create(req: &CreateReq, ctx: &Arc<Ctx>) -> Res<Report> {
    let out = PathBuf::from(&req.out);
    let Some(dir) = out.parent().filter(|d| out.is_absolute() && d.is_dir()) else { return msg("Choisissez un dossier qui existe.") };
    if req.files.is_empty() {
        return msg("Rien à compresser.");
    }
    if let Some(f) = req.files.iter().find(|f| Path::new(f).symlink_metadata().is_err()) {
        return msg(format!("{f} : introuvable"));
    }
    let (out, replace) = match Conflicts::default().resolve(&out, false, None, None, ctx)? {
        Target::Write(p, r) => (p, r),
        _ => return Err(Fail::Cancelled),
    };
    let mut report = Report { dest: out.to_string_lossy().to_string(), ..Default::default() };
    let part = part_name(dir);
    let mut items = collect(&req.files, &out, &mut report, ctx)?;
    items.retain(|i| {
        // A file that is locked is said now, before anything is written.
        match if i.dir { Ok(()) } else { File::open(&i.path).map(|_| ()) } {
            Ok(()) => true,
            Err(e) => {
                report.error(format!("{} : {}", i.path.display(), io_text(&e)));
                false
            }
        }
    });
    if items.is_empty() {
        return msg(report.errors.first().cloned().unwrap_or_else(|| "Rien à compresser.".into()));
    }
    ctx.set_total(items.iter().map(|i| i.size).sum::<u64>().max(1));
    let password = req.password.as_deref().filter(|p| !p.is_empty());
    let r = File::create_new(&part).map_err(|e| Fail::Msg(format!("{} : {}", dir.display(), io_text(&e)))).and_then(|f| {
        let f = BufWriter::with_capacity(1 << 20, f);
        let f = if req.format == "7z" { write_7z(f, &items, password, req, ctx) } else { write_zip(f, &items, password, req.level, ctx) }?;
        let f = f.into_inner().map_err(|e| Fail::Msg(io_text(e.error())))?;
        f.sync_all().map_err(|e| Fail::Msg(io_text(&e)))?;
        drop(f);
        ctx.check()?;
        publish(&part, &out, replace).map_err(|e| Fail::Msg(format!("{} : {}", out.display(), io_text(&e))))
    });
    if let Err(e) = r {
        let _ = std::fs::remove_file(&part);
        return Err(e);
    }
    report.done = items.iter().filter(|i| !i.dir).count() as u64;
    Ok(report)
}

pub fn zip_error(e: zip_full::result::ZipError) -> Fail {
    Fail::Msg(match e {
        zip_full::result::ZipError::Io(e) => io_text(&e),
        e => e.to_string(),
    })
}

fn write_zip<W: Write + Seek>(out: W, items: &[Item], password: Option<&str>, level: u32, ctx: &Ctx) -> Res<W> {
    let mut z = zip_full::ZipWriter::new(out);
    zip_add(&mut z, items, password, level, ctx)?;
    z.finish().map_err(zip_error)
}

pub fn zip_add<W: Write + Seek>(z: &mut zip_full::ZipWriter<W>, items: &[Item], password: Option<&str>, level: u32, ctx: &Ctx) -> Res<()> {
    use chrono::{Datelike, TimeZone, Timelike};
    use zip_full::{write::FullFileOptions, AesMode, CompressionMethod, DateTime};
    let bad = zip_error;
    for i in items {
        ctx.check()?;
        let mut o = FullFileOptions::default().compression_method(CompressionMethod::Deflated).compression_level(Some(level.clamp(1, 9) as i64)).large_file(i.size >= 0xF000_0000);
        if let Some(t) = i.mtime.and_then(|t| chrono::Local.timestamp_millis_opt(t).earliest()) {
            if let Ok(d) = u16::try_from(t.year()).map_err(|_| ()).and_then(|y| DateTime::from_date_and_time(y, t.month() as u8, t.day() as u8, t.hour() as u8, t.minute() as u8, t.second() as u8).map_err(|_| ())) {
                o = o.last_modified_time(d);
            }
            // Also the exact date, whatever the time zone of the reader.
            if let Ok(s) = i32::try_from(t.timestamp()) {
                o = o.with_extended_timestamp(Some(s as u32), None, None).map_err(bad)?;
            }
        }
        #[cfg(unix)]
        if let Ok(m) = i.path.metadata() {
            use std::os::unix::fs::PermissionsExt;
            o = o.unix_permissions(m.permissions().mode() & 0o777);
        }
        if i.dir {
            z.add_directory(i.name.as_str(), o).map_err(bad)?;
            continue;
        }
        if let Some(p) = password {
            o = o.with_aes_encryption(AesMode::Aes256, p);
        }
        z.start_file(i.name.as_str(), o).map_err(bad)?;
        let mut f = Lazy { path: i.path.clone(), name: i.name.clone(), file: None, done: false, ctx };
        let mut buf = vec![0u8; 128 * 1024];
        loop {
            let n = f.read(&mut buf).map_err(|e| Fail::Msg(io_text(&e)))?;
            if n == 0 {
                break;
            }
            z.write_all(&buf[..n]).map_err(|e| Fail::Msg(io_text(&e)))?;
        }
    }
    Ok(())
}

pub fn seven_error(e: sevenz_rust2::Error) -> Fail {
    Fail::Msg(match e {
        sevenz_rust2::Error::Io(e, _) => io_text(&e),
        e => e.to_string(),
    })
}

pub fn seven_writer<W: Write + Seek>(out: W, password: Option<&str>, level: u32, hide_names: bool) -> Res<sevenz_rust2::ArchiveWriter<W>> {
    use sevenz_rust2::encoder_options::{AesEncoderOptions, Lzma2Options};
    use sevenz_rust2::{ArchiveWriter, Password};
    let mut z = ArchiveWriter::new(out).map_err(seven_error)?;
    let lzma = Lzma2Options::from_level(match level { 0..=2 => 1, 3..=6 => 5, _ => 9 });
    z.set_content_methods(match password {
        Some(p) => vec![AesEncoderOptions::new(Password::new(p)).into(), lzma.into()],
        None => vec![lzma.into()],
    });
    z.set_encrypt_header(password.is_some() && hide_names);
    Ok(z)
}

fn write_7z<W: Write + Seek>(out: W, items: &[Item], password: Option<&str>, req: &CreateReq, ctx: &Ctx) -> Res<W> {
    let mut z = seven_writer(out, password, req.level, req.hide_names)?;
    seven_add(&mut z, items, ctx)?;
    z.finish().map_err(|e| Fail::Msg(io_text(&e)))
}

pub fn seven_add<W: Write + Seek>(z: &mut sevenz_rust2::ArchiveWriter<W>, items: &[Item], ctx: &Ctx) -> Res<()> {
    use sevenz_rust2::{ArchiveEntry, NtTime, SourceReader};
    let bad = seven_error;
    let entry = |i: &Item| {
        let mut e = if i.dir { ArchiveEntry::new_directory(&i.name) } else { ArchiveEntry::new_file(&i.name) };
        if let Some(t) = i.mtime.and_then(system_time).and_then(|t| NtTime::try_from(t).ok()) {
            e.last_modified_date = t;
            e.has_last_modified_date = true;
        }
        #[cfg(unix)]
        if let Ok(m) = i.path.metadata() {
            use std::os::unix::fs::PermissionsExt;
            e.has_windows_attributes = true;
            e.windows_attributes = if i.dir { 0x10 } else { 0x20 } | 0x8000 | (m.permissions().mode() & 0xFFFF) << 16;
        }
        e
    };
    for i in items.iter().filter(|i| i.dir || i.size == 0) {
        z.push_archive_entry(entry(i), None::<Lazy>).map_err(bad)?;
    }
    // Small files are packed together, which makes a much smaller archive.
    let files: Vec<&Item> = items.iter().filter(|i| !i.dir && i.size > 0).collect();
    let mut at = 0;
    while at < files.len() {
        ctx.check()?;
        let mut size = 0;
        let count = files[at..].iter().take_while(|i| { size += i.size; size <= 64 << 20 }).count().clamp(1, 1000);
        let group = &files[at..at + count];
        at += count;
        let readers = group.iter().map(|i| SourceReader::new(Lazy { path: i.path.clone(), name: i.name.clone(), file: None, done: false, ctx })).collect();
        z.push_archive_entries(group.iter().map(|i| entry(i)).collect(), readers).map_err(bad)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::tests::*;
    use super::*;

    fn source(t: &Tmp) -> Vec<String> {
        t.write("src/dossier/é.txt", "accent".repeat(3000).as_bytes());
        t.write("src/dossier/sous/b.bin", &[7u8; 70_000]);
        t.write("src/dossier/zero", b"");
        std::fs::create_dir_all(t.0.join("src/dossier/vide")).unwrap();
        t.write("src/seul.txt", b"seul");
        t.write("autre/seul.txt", b"autre");
        ["src/dossier", "src/seul.txt", "autre/seul.txt"].map(|n| t.0.join(n).to_string_lossy().to_string()).to_vec()
    }

    #[test]
    fn zip_and_7z_come_back_identical() {
        let t = Tmp::new();
        let files = source(&t);
        files::set_mtime(&t.0.join("src/seul.txt"), Some(1_500_000_000_000));
        for (format, password, hide) in [("zip", None, false), ("zip", Some("clé"), false), ("7z", None, false), ("7z", Some("clé"), false), ("7z", Some("clé"), true)] {
            let out = t.0.join(format!("a-{}-{hide}.{format}", password.is_some()));
            let r = create(&CreateReq { files: files.clone(), out: out.to_string_lossy().to_string(), format: format.into(), password: password.map(String::from), level: 5, hide_names: hide }, &ctx(vec![])).unwrap();
            assert_eq!((r.done, r.errors.len()), (5, 0), "{:?}", r.errors);
            if password.is_some() {
                assert_eq!(read::tests::contents(&out, None), Err(Fail::Password(false)), "{format}");
                assert_eq!(read::tests::contents(&out, Some("faux")).is_err(), true);
                assert_eq!(read::list(&out, None, &ctx(vec![])).is_err(), hide);
            }
            let all = read::tests::contents(&out, password).unwrap();
            let names: Vec<&str> = all.iter().map(|x| x.0.as_str()).collect();
            assert_eq!(names, ["dossier/sous/b.bin", "dossier/zero", "dossier/é.txt", "seul (2).txt", "seul.txt"], "{format}");
            assert_eq!(all[0].1, [7u8; 70_000]);
            assert_eq!(all[2].1, "accent".repeat(3000).as_bytes());
            assert_eq!((all[3].1.as_slice(), all[4].1.as_slice()), (&b"autre"[..], &b"seul"[..]));
            let l = read::list(&out, password, &ctx(vec![])).unwrap();
            assert!(l.entries.iter().any(|e| e.dir && e.path == "dossier/vide"));
            assert_eq!(l.entries.iter().find(|e| e.path == "seul.txt").unwrap().mtime, Some(1_500_000_000_000));
        }
        // No temporary file stays.
        assert!(std::fs::read_dir(&t.0).unwrap().all(|e| !e.unwrap().file_name().to_string_lossy().ends_with(".part")));
    }

    #[test]
    fn existing_archive_and_missing_file() {
        let t = Tmp::new();
        let files = source(&t);
        let out = t.write("a.zip", b"precieux");
        let req = CreateReq { files, out: out.to_string_lossy().to_string(), format: "zip".into(), level: 1, ..Default::default() };
        let r = create(&req, &ctx(vec![json!({ "choice": "both" })])).unwrap();
        assert!(r.dest.ends_with("a (2).zip"));
        assert_eq!(create(&req, &ctx(vec![json!({ "choice": "skip" })])).unwrap_err(), Fail::Cancelled);
        assert_eq!(std::fs::read(&out).unwrap(), b"precieux");
        assert!(create(&CreateReq { files: vec![t.0.join("absent").to_string_lossy().to_string()], ..req }, &ctx(vec![])).is_err());
    }
}
