//! Writes the content of an archive on the disk, without ever leaving the chosen folder and
//! without replacing anything silently. Also tests an archive.

use super::*;
use std::collections::HashSet;
use std::io::Write;

const GIB: u64 = 1 << 30;
/// Number of items above which the user is asked first.
const MANY: usize = 200_000;

/// Above this size the user is asked: a hundred times the archive, between 1 and 100 GB.
fn size_limit(archive: u64) -> u64 {
    archive.saturating_mul(100).clamp(GIB, 100 * GIB)
}

/// Asks before a very big extraction (archive bomb, or simply a lot of data).
struct Guard {
    archive: u64,
    limit: u64,
    written: u64,
}

impl Guard {
    fn ask(&mut self, size: u64, files: usize, more: bool, ctx: &Ctx) -> Res<()> {
        let yes = ctx.ask(json!({ "kind": "size", "size": size, "files": files, "archive": self.archive, "more": more }))? == true;
        if yes { Ok(()) } else { Err(Fail::Cancelled) }
    }

    /// What the archive announces.
    fn announced(&mut self, size: u64, files: usize, ctx: &Ctx) -> Res<()> {
        if size > self.limit || files > MANY {
            self.ask(size, files, false, ctx)?;
            self.limit = self.limit.max(size);
        }
        Ok(())
    }

    /// What is really written: an archive can lie.
    fn wrote(&mut self, n: u64, ctx: &Ctx) -> Res<()> {
        self.written += n;
        if self.written > self.limit {
            self.ask(self.written, 0, true, ctx)?;
            self.limit = self.limit.saturating_mul(4);
        }
        Ok(())
    }
}

/// True when `path` is one of `select`, or inside one of them.
fn selected(path: &str, select: &[String]) -> bool {
    select.is_empty() || select.iter().any(|s| path.strip_prefix(s.as_str()).map(|r| r.is_empty() || r.starts_with('/')).unwrap_or(false))
}

/// Why a content could not be read, without the technical text of the decoders.
fn damage(e: &io::Error) -> String {
    if e.raw_os_error().is_some() {
        return io_text(e);
    }
    let text = e.to_string();
    if text.starts_with("compression non prise en charge") { text } else { "contenu abîmé".into() }
}

struct Job<'a> {
    dest: PathBuf,
    ctx: &'a Arc<Ctx>,
    conflicts: Conflicts,
    guard: Guard,
    report: Report,
    /// Folders already checked or created.
    dirs: HashSet<PathBuf>,
    motw: Option<Vec<u8>>,
}

impl Job<'_> {
    /// Path on the disk, with names this system accepts.
    fn place(&self, rel: &str) -> PathBuf {
        rel.split('/').fold(self.dest.clone(), |p, part| p.join(safe_name(part, cfg!(windows))))
    }

    /// Creates the folders down to `dir`. A link in the way is refused: it could lead anywhere.
    fn make_dirs(&mut self, dir: &Path) -> Result<(), String> {
        if dir == self.dest || self.dirs.contains(dir) {
            return Ok(());
        }
        let parent = dir.parent().ok_or("dossier impossible")?.to_path_buf();
        self.make_dirs(&parent)?;
        match dir.symlink_metadata() {
            Ok(m) if m.is_symlink() => return Err("un raccourci de dossier se trouve sur le chemin : refusé par sécurité".into()),
            Ok(m) if m.is_dir() => {}
            Ok(_) => return Err("un fichier porte déjà le nom de ce dossier".into()),
            Err(_) => std::fs::create_dir(dir).map_err(|e| io_text(&e))?,
        }
        self.dirs.insert(dir.into());
        Ok(())
    }

    /// Writes one file under a temporary name, then gives it its name.
    /// `Err(Password)` when the content does not match and the password was never seen to work.
    fn write(&mut self, e: &Entry, path: &Path, replace: bool, r: &mut dyn Read, proven: bool) -> Res<bool> {
        let fatal = |e: &io::Error| matches!(e.kind(), io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded);
        let part = part_name(path.parent().unwrap_or(&self.dest));
        let done = (|| -> Res<Option<String>> {
            let mut f = match std::fs::File::create_new(&part) {
                Ok(f) => f,
                Err(e) => return Ok(Some(io_text(&e))),
            };
            let mut buf = vec![0u8; 128 * 1024];
            loop {
                self.ctx.check()?;
                let n = match r.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => n,
                    Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                    Err(_) if self.ctx.cancelled() => return Err(Fail::Cancelled),
                    Err(_) if e.encrypted && !proven => return Err(Fail::Password(true)),
                    Err(e) => return Ok(Some(damage(&e))),
                };
                self.guard.wrote(n as u64, self.ctx)?;
                if let Err(e) = f.write_all(&buf[..n]) {
                    return if fatal(&e) { msg("Le disque est plein.") } else { Ok(Some(io_text(&e))) };
                }
                self.ctx.step(&e.path, n as u64);
            }
            drop(f);
            if let Some(m) = &self.motw {
                files::set_motw(&part, m);
            }
            #[cfg(unix)]
            if let Some(mode) = e.mode.filter(|m| m & 0o777 != 0) {
                use std::os::unix::fs::PermissionsExt;
                // No special rights (setuid) from an archive.
                let _ = std::fs::set_permissions(&part, std::fs::Permissions::from_mode(mode & 0o777 | 0o600));
            }
            files::set_mtime(&part, e.mtime);
            Ok(publish(&part, path, replace).err().map(|e| io_text(&e)))
        })();
        match done {
            Ok(None) => Ok(true),
            other => {
                let _ = std::fs::remove_file(&part);
                match other {
                    Ok(Some(text)) => {
                        self.report.error(format!("{} : {}", e.path, text));
                        Ok(false)
                    }
                    Ok(None) => Ok(true),
                    Err(e) => Err(e),
                }
            }
        }
    }
}

pub fn extract(req: &ExtractReq, ctx: &Arc<Ctx>) -> Res<Report> {
    let archive = PathBuf::from(&req.archive);
    let mut dest = PathBuf::from(&req.dest);
    if !dest.is_absolute() {
        return msg("Choisissez un dossier.");
    }
    let mut password = req.password.clone();
    let list = with_password(&archive, &mut password, ctx, |p| read::list(&archive, p, ctx))?;
    let base = req.base.trim_matches('/');
    // Path relative to the folder shown when the extraction was asked.
    let rel = |e: &Entry| -> Option<String> {
        let r = if base.is_empty() { &e.path } else { e.path.strip_prefix(base)?.strip_prefix('/')? };
        (!r.is_empty() && selected(&e.path, &req.select)).then(|| r.to_string())
    };
    let rels: Vec<Option<String>> = list.entries.iter().map(rel).collect();
    if rels.iter().all(Option::is_none) && !list.entries.is_empty() {
        return msg("Rien à extraire.");
    }
    if req.own_folder {
        let tops: HashSet<&str> = rels.iter().flatten().filter_map(|r| r.split('/').next()).collect();
        if tops.len() > 1 {
            let name = archive.file_name().unwrap_or_default().to_string_lossy().to_string();
            dest.push(safe_name(split_ext(&name).0, cfg!(windows)));
            if dest.symlink_metadata().is_ok() {
                dest = free_name(&dest);
            }
        }
    }
    let existed = dest.is_dir();
    std::fs::create_dir_all(&dest).map_err(|e| format!("{} : {}", dest.display(), io_text(&e)))?;

    let mut job = Job {
        ctx,
        conflicts: Conflicts::default(),
        guard: Guard { archive: list.archive_size, limit: size_limit(list.archive_size), written: 0 },
        report: Report { dest: dest.to_string_lossy().to_string(), ..Default::default() },
        dirs: HashSet::new(),
        motw: files::motw(&archive),
        dest,
    };
    let r = run(&mut job, &archive, &list, &rels, password, ctx);
    if job.report.done == 0 && !existed {
        // Leaves nothing behind when nothing came out. Only removes empty folders.
        let mut made: Vec<&PathBuf> = job.dirs.iter().collect();
        made.sort_by_key(|d| std::cmp::Reverse(d.components().count()));
        if r.is_err() {
            for d in made {
                let _ = std::fs::remove_dir(d);
            }
            let _ = std::fs::remove_dir(&job.dest);
        }
    }
    r?;
    if let Some(w) = list.warning {
        job.report.error(w);
    }
    Ok(job.report)
}

fn run(job: &mut Job, archive: &Path, list: &Listing, rels: &[Option<String>], mut password: Option<String>, ctx: &Arc<Ctx>) -> Res<()> {
    let picked = || list.entries.iter().zip(rels).enumerate().filter_map(|(i, (e, r))| r.as_ref().map(|r| (i, e, r)));
    let total = picked().filter(|(_, e, _)| !e.dir).fold(0u64, |a, (_, e, _)| a.saturating_add(e.size));
    let unknown = picked().any(|(_, e, _)| e.unknown);
    job.guard.announced(total, picked().count(), ctx)?;
    if let Some(free) = files::free_space(&job.dest) {
        if total > free {
            return msg(format!("Pas assez de place : il faut {}, il reste {}.", files::size_text(total), files::size_text(free)));
        }
    }
    ctx.set_total(if unknown { 0 } else { total });
    ctx.set_read_total(list.archive_size);

    let is_data = |e: &Entry| !e.dir && !e.refused && match &e.link {
        None => true,
        // The target is the content: only needed where links are created.
        Some(Link::Soft(t)) => t.is_empty() && cfg!(unix),
        Some(Link::Hard(_)) => false,
    };
    let mut dir_dates = Vec::new();
    for (_, e, r) in picked() {
        ctx.check()?;
        if e.refused {
            job.report.error(format!("{} : refusé par sécurité (emplacement ou type interdit)", e.path));
        } else if e.dir {
            let d = job.place(r);
            match job.make_dirs(&d) {
                Ok(()) => dir_dates.push((d, e.mtime)),
                Err(t) => job.report.error(format!("{} : {}", e.path, t)),
            }
        }
    }

    // Where each file went, for the links and in case the password has to be asked again.
    let mut finished: HashSet<usize> = HashSet::new();
    let mut chosen: HashMap<usize, Option<(PathBuf, bool)>> = HashMap::new();
    let mut links: Vec<(usize, String)> = Vec::new();
    let mut proven = false;
    let wanted: HashSet<usize> = picked().filter(|(_, e, _)| is_data(e)).map(|(i, ..)| i).collect();
    with_password(archive, &mut password, ctx, |p| {
        if p.is_none() && list.entries.iter().enumerate().any(|(i, e)| e.encrypted && wanted.contains(&i)) {
            return Err(Fail::Password(false));
        }
        let left = wanted.iter().filter(|i| !finished.contains(i)).copied().collect::<HashSet<_>>();
        if left.is_empty() {
            return Ok(());
        }
        read::visit(archive, p, &|i| left.contains(&i), ctx, &mut |i, r| {
            let (e, rel) = (&list.entries[i], rels[i].as_deref().unwrap_or_default());
            if e.link.is_some() {
                let mut t = Vec::new();
                let _ = r.take(4096).read_to_end(&mut t);
                links.push((i, String::from_utf8_lossy(&t).to_string()));
                finished.insert(i);
                return Ok(true);
            }
            if let std::collections::hash_map::Entry::Vacant(v) = chosen.entry(i) {
                let path = job.place(rel);
                if let Err(t) = path.parent().map(|d| job.make_dirs(d)).unwrap_or(Ok(())) {
                    job.report.error(format!("{} : {}", e.path, t));
                    finished.insert(i);
                    return Ok(true);
                }
                v.insert(match job.conflicts.resolve(&path, false, (!e.unknown).then_some(e.size), e.mtime, ctx)? {
                    Target::Write(p, replace) => Some((p, replace)),
                    _ => None,
                });
            }
            match chosen[&i].clone() {
                None => {
                    job.report.skipped += 1;
                    ctx.step(&e.path, e.size);
                }
                Some((path, replace)) => {
                    if job.write(e, &path, replace, r, proven)? {
                        job.report.done += 1;
                        proven |= e.encrypted && e.size > 0;
                    } else {
                        chosen.insert(i, None);
                    }
                }
            }
            finished.insert(i);
            Ok(true)
        })
    })?;

    // Copies of another entry, then shortcuts: last, so that no file is written through them.
    let by_path: HashMap<&str, usize> = chosen.iter().filter(|(_, t)| t.is_some()).map(|(i, _)| (list.entries[*i].path.as_str(), *i)).collect();
    for (_, e, r) in picked().filter(|(_, e, _)| !e.refused && !e.dir) {
        let Some(Link::Hard(target)) = &e.link else { continue };
        let source = by_path.get(target.as_str()).and_then(|i| chosen[i].clone());
        let Some((source, _)) = source else {
            job.report.error(format!("{} : copie de « {} », qui n’a pas été extrait", e.path, target));
            continue;
        };
        let path = job.place(r);
        if let Err(t) = path.parent().map(|d| job.make_dirs(d)).unwrap_or(Ok(())) {
            job.report.error(format!("{} : {}", e.path, t));
            continue;
        }
        match job.conflicts.resolve(&path, false, None, e.mtime, ctx)? {
            Target::Write(p, replace) if p != source => {
                let f = std::fs::File::open(&source).map_err(|e| format!("{} : {}", source.display(), io_text(&e)));
                match f {
                    Ok(mut f) => job.report.done += job.write(&Entry { encrypted: false, ..e.clone() }, &p, replace, &mut f, true)? as u64,
                    Err(t) => job.report.error(t),
                }
            }
            _ => job.report.skipped += 1,
        }
    }
    for (i, e, _) in picked().filter(|(_, e, _)| !e.refused && !e.dir) {
        if let Some(Link::Soft(t)) = &e.link {
            if !t.is_empty() || !cfg!(unix) {
                links.push((i, t.clone()));
            }
        }
    }
    links.sort();
    for (i, target) in links {
        make_link(job, &list.entries[i], rels[i].as_deref().unwrap_or_default(), &target)?;
    }
    for (d, t) in dir_dates.iter().rev() {
        files::set_dir_mtime(d, *t);
    }
    Ok(())
}

/// Windows needs special rights for links, and they are rarely useful there: only reported.
#[cfg(not(unix))]
fn make_link(job: &mut Job, e: &Entry, _rel: &str, _target: &str) -> Res<()> {
    job.report.error(format!("{} : raccourci (lien) non recréé", e.path));
    Ok(())
}

/// Creates a link only when it stays inside the extraction folder.
#[cfg(unix)]
fn make_link(job: &mut Job, e: &Entry, rel: &str, target: &str) -> Res<()> {
    let mut depth = rel.split('/').count() as i64 - 1;
    let inside = !target.is_empty() && target != "?" && !target.starts_with('/') && target.split('/').all(|p| {
        depth += match p { "" | "." => 0, ".." => -1, _ => 1 };
        depth >= 0
    });
    if !inside {
        job.report.error(format!("{} : raccourci vers l’extérieur, refusé par sécurité", e.path));
        return Ok(());
    }
    let path = job.place(rel);
    if let Err(t) = path.parent().map(|d| job.make_dirs(d)).unwrap_or(Ok(())) {
        job.report.error(format!("{} : {}", e.path, t));
        return Ok(());
    }
    if let Target::Write(p, replace) = job.conflicts.resolve(&path, false, None, e.mtime, job.ctx)? {
        let part = part_name(p.parent().unwrap_or(&job.dest));
        match std::os::unix::fs::symlink(target, &part).and_then(|_| publish(&part, &p, replace)) {
            Ok(()) => job.report.done += 1,
            Err(x) => {
                let _ = std::fs::remove_file(&part);
                job.report.error(format!("{} : {}", e.path, io_text(&x)));
            }
        }
    }
    Ok(())
}

/// Decodes everything and writes nothing.
pub fn test(archive: &Path, mut password: Option<String>, ctx: &Arc<Ctx>) -> Res<Report> {
    let list = with_password(archive, &mut password, ctx, |p| read::list(archive, p, ctx))?;
    let mut report = Report { dest: archive.to_string_lossy().to_string(), ..Default::default() };
    let total = list.entries.iter().fold(0u64, |a, e| a.saturating_add(e.size));
    let mut guard = Guard { archive: list.archive_size, limit: size_limit(list.archive_size), written: 0 };
    guard.announced(total, 0, ctx)?;
    ctx.set_total(if list.entries.iter().any(|e| e.unknown) { 0 } else { total });
    ctx.set_read_total(list.archive_size);
    let has_data = |e: &Entry| !e.dir && !matches!(e.link, Some(Link::Hard(_)));
    let (mut finished, mut proven) = (HashSet::new(), false);
    with_password(archive, &mut password, ctx, |p| {
        if p.is_none() && list.entries.iter().any(|e| e.encrypted) {
            return Err(Fail::Password(false));
        }
        let before = finished.clone();
        read::visit(archive, p, &|i| has_data(&list.entries[i]) && !before.contains(&i), ctx, &mut |i, r| {
            let e = &list.entries[i];
            let mut buf = vec![0u8; 128 * 1024];
            let result = loop {
                ctx.check()?;
                match r.read(&mut buf) {
                    Ok(0) => break Ok(()),
                    Ok(n) => {
                        guard.wrote(n as u64, ctx)?;
                        ctx.step(&e.path, n as u64);
                    }
                    Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
                    Err(e) => break Err(e),
                }
            };
            match result {
                Ok(()) => {
                    report.done += 1;
                    proven |= e.encrypted && e.size > 0;
                }
                Err(_) if ctx.cancelled() => return Err(Fail::Cancelled),
                Err(_) if e.encrypted && !proven => return Err(Fail::Password(true)),
                Err(x) => report.error(format!("{} : {}", e.path, damage(&x))),
            }
            finished.insert(i);
            Ok(true)
        })
    })?;
    if let Some(w) = list.warning {
        report.error(w);
    }
    Ok(report)
}

/// Beginning of one file of the archive, `max` bytes at most, and its real size when it is known.
pub fn read_entry(archive: &Path, entry: &str, mut password: Option<String>, max: u64, ctx: &Arc<Ctx>) -> Res<Vec<u8>> {
    let list = with_password(archive, &mut password, ctx, |p| read::list(archive, p, ctx))?;
    let Some(at) = list.entries.iter().position(|e| e.path == entry && !e.dir && e.link.is_none()) else { return msg("Fichier introuvable dans l’archive.") };
    let mut out = Vec::new();
    with_password(archive, &mut password, ctx, |p| {
        if p.is_none() && list.entries[at].encrypted {
            return Err(Fail::Password(false));
        }
        out.clear();
        read::visit(archive, p, &|i| i == at, ctx, &mut |_, r| match r.take(max).read_to_end(&mut out) {
            Ok(_) => Ok(false),
            Err(_) if list.entries[at].encrypted => Err(Fail::Password(true)),
            Err(e) => msg(damage(&e)),
        })
    })?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::super::tests::*;
    use super::*;
    use zip_full::{write::SimpleFileOptions, ZipWriter};

    fn zip(t: &Tmp, name: &str, files: &[(&str, &[u8])], password: Option<&str>) -> String {
        let p = t.0.join(name);
        let mut z = ZipWriter::new(std::fs::File::create(&p).unwrap());
        for (n, d) in files {
            let mut o = SimpleFileOptions::default().last_modified_time(zip_full::DateTime::from_date_and_time(2020, 5, 6, 7, 8, 10).unwrap());
            if let Some(p) = password {
                o = o.with_aes_encryption(zip_full::AesMode::Aes256, p);
            }
            if n.ends_with('/') { z.add_directory(*n, o).unwrap() } else {
                z.start_file(*n, o).unwrap();
                z.write_all(d).unwrap();
            }
        }
        z.finish().unwrap();
        p.to_string_lossy().to_string()
    }

    fn req(archive: String, dest: &Path) -> ExtractReq {
        ExtractReq { archive, dest: dest.to_string_lossy().to_string(), ..Default::default() }
    }

    fn tree(dir: &Path) -> Vec<String> {
        let mut v: Vec<String> = walkdir::WalkDir::new(dir).min_depth(1).into_iter().map(|e| e.unwrap().path().strip_prefix(dir).unwrap().to_string_lossy().replace('\\', "/")).collect();
        v.sort();
        v
    }

    #[test]
    fn everything_or_a_selection_with_dates() {
        let t = Tmp::new();
        let a = zip(&t, "a.zip", &[("d/", b""), ("d/e/x.txt", b"x"), ("d/y.txt", b"y"), ("dz.txt", b"z"), ("vide/", b"")], None);
        let out = t.0.join("out");
        let r = extract(&req(a.clone(), &out), &ctx(vec![])).unwrap();
        assert_eq!((r.done, r.errors.len()), (3, 0));
        assert_eq!(tree(&out), ["d", "d/e", "d/e/x.txt", "d/y.txt", "dz.txt", "vide"]);
        assert_eq!(ms(out.join("d/y.txt").metadata().unwrap().modified()), local_ms(2020, 5, 6, 7, 8, 10));
        let out = t.0.join("out2");
        let r = extract(&ExtractReq { select: vec!["d/e".into()], base: "d".into(), ..req(a, &out) }, &ctx(vec![])).unwrap();
        assert_eq!(r.done, 1);
        assert_eq!(tree(&out), ["e", "e/x.txt"]);
    }

    #[test]
    fn nothing_leaves_the_folder() {
        let t = Tmp::new();
        let a = zip(&t, "a.zip", &[("../dehors.txt", b"1"), ("a/../../b.txt", b"1"), ("C:/x.txt", b"1"), ("..\\c.txt", b"1"), ("/racine.txt", b"1"), ("CON.txt", b"1"), ("ff:flux", b"1"), ("ok.txt", b"1")], None);
        let out = t.0.join("sous/out");
        let r = extract(&req(a, &out), &ctx(vec![])).unwrap();
        assert_eq!(r.errors.len(), 4, "{:?}", r.errors);
        assert_eq!(tree(&t.0), if cfg!(windows) {
            vec!["a.zip", "sous", "sous/out", "sous/out/_CON.txt", "sous/out/ff_flux", "sous/out/ok.txt", "sous/out/racine.txt"]
        } else {
            vec!["a.zip", "sous", "sous/out", "sous/out/CON.txt", "sous/out/ff:flux", "sous/out/ok.txt", "sous/out/racine.txt"]
        });
    }

    #[cfg(windows)]
    #[test]
    fn junctions_are_not_followed() {
        let t = Tmp::new();
        let (out, other) = (t.0.join("out"), t.0.join("ailleurs"));
        std::fs::create_dir_all(&out).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        let ok = std::process::Command::new("cmd").args(["/c", "mklink", "/J"]).arg(out.join("d")).arg(&other).output().unwrap().status.success();
        assert!(ok);
        let a = zip(&t, "a.zip", &[("d/x.txt", b"1"), ("y.txt", b"1")], None);
        let r = extract(&req(a, &out), &ctx(vec![])).unwrap();
        assert_eq!((r.done, r.errors.len()), (1, 1));
        assert!(tree(&other).is_empty());
        std::fs::remove_dir(out.join("d")).unwrap();
    }

    #[test]
    fn existing_files_are_asked_about() {
        let t = Tmp::new();
        let a = zip(&t, "a.zip", &[("a.txt", b"new"), ("b.txt", b"new"), ("c.txt", b"new")], None);
        for n in ["a", "b", "c"] {
            t.write(&format!("out/{n}.txt"), b"old");
        }
        let out = t.0.join("out");
        let (c, log) = asked(vec![json!({ "choice": "skip" }), json!({ "choice": "both" }), json!({ "choice": "replace" })]);
        let r = extract(&req(a.clone(), &out), &c).unwrap();
        assert_eq!((r.done, r.skipped, log.lock().unwrap().len()), (2, 1, 3));
        let read = |n: &str| std::fs::read_to_string(out.join(n)).unwrap();
        assert_eq!([read("a.txt"), read("b.txt"), read("b (2).txt"), read("c.txt")], ["old", "old", "new", "new"]);
        // Cancelled at the question: nothing changes and no temporary file stays.
        assert_eq!(extract(&req(a, &out), &ctx(vec![Value::Null])).unwrap_err(), Fail::Cancelled);
        assert_eq!(tree(&out), ["a.txt", "b (2).txt", "b.txt", "c.txt"]);
    }

    #[test]
    fn password_is_asked_until_it_works() {
        let t = Tmp::new();
        let a = zip(&t, "a.zip", &[("a.txt", b"secret"), ("b.txt", b"secret")], Some("bon"));
        let (c, log) = asked(vec![json!("faux"), json!("bon")]);
        let r = extract(&req(a.clone(), &t.0.join("out")), &c).unwrap();
        assert_eq!((r.done, r.errors.len()), (2, 0));
        assert_eq!(log.lock().unwrap().iter().map(|q| q["wrong"] == true).collect::<Vec<_>>(), [false, true]);
        assert_eq!(extract(&req(a.clone(), &t.0.join("out3")), &ctx(vec![])).unwrap_err(), Fail::Cancelled);
        assert!(!t.0.join("out3").exists());
        assert_eq!(test(Path::new(&a), Some("bon".into()), &ctx(vec![])).unwrap().done, 2);
        assert_eq!(read_entry(Path::new(&a), "b.txt", Some("bon".into()), 3, &ctx(vec![])).unwrap(), b"sec");
    }

    #[test]
    fn own_folder_only_when_needed() {
        let t = Tmp::new();
        let two = zip(&t, "deux.zip", &[("a.txt", b"1"), ("b.txt", b"1")], None);
        let one = zip(&t, "un.zip", &[("d/a.txt", b"1"), ("d/b.txt", b"1")], None);
        let out = t.0.join("out");
        for a in [two.clone(), two, one] {
            extract(&ExtractReq { own_folder: true, ..req(a, &out) }, &ctx(vec![])).unwrap();
        }
        assert_eq!(tree(&out), ["d", "d/a.txt", "d/b.txt", "deux", "deux (2)", "deux (2)/a.txt", "deux (2)/b.txt", "deux/a.txt", "deux/b.txt"]);
    }

    #[test]
    fn bombs_are_announced() {
        let c = ctx(vec![json!(false)]);
        let mut g = Guard { archive: 1000, limit: size_limit(1000), written: 0 };
        assert_eq!(g.limit, GIB);
        assert_eq!(size_limit(u64::MAX), 100 * GIB);
        assert!(g.announced(GIB, 1, &c).is_ok());
        assert_eq!(g.announced(2 * GIB, 1, &c), Err(Fail::Cancelled));
        // An archive that lies about its size is stopped while writing.
        let (c, log) = asked(vec![json!(true), json!(false)]);
        let mut g = Guard { archive: 1, limit: 10, written: 0 };
        assert!(g.wrote(11, &c).is_ok() && g.wrote(20, &c).is_ok() && g.wrote(20, &c).is_err());
        assert_eq!(log.lock().unwrap().len(), 2);
    }

    #[test]
    fn damage_is_reported_and_the_rest_comes_out() {
        let t = Tmp::new();
        let a = zip(&t, "a.zip", &[("a.txt", &b"unique-contenu".repeat(1)), ("b.txt", b"bien")], None);
        let mut d = std::fs::read(&a).unwrap();
        // Breaks the compressed data of the first file, after its 30-byte header and its name.
        d[37] ^= 0xFF;
        d[38] ^= 0xFF;
        std::fs::write(&a, d).unwrap();
        let out = t.0.join("out");
        let r = extract(&req(a.clone(), &out), &ctx(vec![])).unwrap();
        assert_eq!((r.done, r.errors.len()), (1, 1), "{:?}", r.errors);
        assert_eq!(tree(&out), ["b.txt"]);
        let r = test(Path::new(&a), None, &ctx(vec![])).unwrap();
        assert_eq!((r.done, r.errors.len()), (1, 1));
    }

    #[test]
    fn tar_copies_and_links() {
        let t = Tmp::new();
        let mut b = tar::Builder::new(Vec::new());
        let mut add = |name: &str, kind: tar::EntryType, link: &str, data: &[u8]| {
            let mut h = tar::Header::new_gnu();
            h.set_entry_type(kind);
            h.set_size(data.len() as u64);
            h.set_mode(0o644);
            h.set_path(name).unwrap();
            if !link.is_empty() {
                h.set_link_name(link).unwrap();
            }
            h.set_cksum();
            b.append(&h, data).unwrap();
        };
        add("a.txt", tar::EntryType::Regular, "", b"1");
        add("copie.txt", tar::EntryType::Link, "a.txt", b"");
        add("lien", tar::EntryType::Symlink, "a.txt", b"");
        add("mauvais", tar::EntryType::Symlink, "../../x", b"");
        add("tube", tar::EntryType::Fifo, "", b"");
        let p = t.write("a.tar", &b.into_inner().unwrap());
        let out = t.0.join("out");
        let r = extract(&req(p.to_string_lossy().to_string(), &out), &ctx(vec![])).unwrap();
        assert_eq!(std::fs::read(out.join("copie.txt")).unwrap(), b"1");
        assert!(!out.join("tube").exists() && out.join("mauvais").symlink_metadata().is_err());
        assert_eq!(r.errors.len(), if cfg!(unix) { 2 } else { 3 });
    }

    #[cfg(windows)]
    #[test]
    fn mark_of_the_web_and_long_paths() {
        let t = Tmp::new();
        let long = format!("{}/fin.txt", vec!["dossier-assez-long-pour-depasser"; 10].join("/"));
        let a = zip(&t, "a.zip", &[(&long, b"1")], None);
        let mark = b"[ZoneTransfer]\r\nZoneId=3\r\n";
        std::fs::write(format!("{a}:Zone.Identifier"), mark).unwrap();
        let out = t.0.join("out");
        let r = extract(&req(a, &out), &ctx(vec![])).unwrap();
        assert_eq!((r.done, r.errors.clone()), (1, vec![]));
        let f = out.join(long.replace('/', "\\"));
        assert_eq!(std::fs::read(format!("{}:Zone.Identifier", f.display())).unwrap(), mark);
        assert_eq!(ms(f.metadata().unwrap().modified()), local_ms(2020, 5, 6, 7, 8, 10));
    }

    /// Archives made by other programs. Run by hand with a folder in ARC_SAMPLES; the result goes to result.txt there.
    #[test]
    #[ignore]
    fn real_samples() {
        let dir = PathBuf::from(std::env::var("ARC_SAMPLES").unwrap());
        let mut lines = Vec::new();
        for e in walkdir::WalkDir::new(&dir).sort_by_file_name().into_iter().flatten().filter(|e| e.file_type().is_file() && !e.path().starts_with(dir.join("src"))) {
            if e.file_name() == "result.txt" {
                continue;
            }
            let password = std::env::var("ARC_PASSWORD").ok();
            let line = match test(e.path(), password, &ctx(vec![])) {
                Err(x) => format!("STOP {x:?}"),
                Ok(r) if !r.errors.is_empty() => format!("ERRORS {} ok, {:?}", r.done, r.errors),
                Ok(r) => {
                    let mut list = read::tests::contents(e.path(), None).unwrap_or_default();
                    list.retain(|x| !x.0.is_empty());
                    format!("OK {} {:?}", r.done, list.iter().take(4).map(|x| (x.0.as_str(), x.1.len())).collect::<Vec<_>>())
                }
            };
            lines.push(format!("{} : {line}", e.path().strip_prefix(&dir).unwrap().display()));
        }
        std::fs::write(dir.join("result.txt"), lines.join("\n")).unwrap();
    }
}
