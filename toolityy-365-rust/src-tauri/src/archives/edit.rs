//! Adds and removes files in a ZIP or a 7z: a new archive is written beside the old one, read again
//! completely, and only then takes its place. Any problem leaves the old one as it was.

use super::*;
use std::collections::HashSet;
use std::fs::File;
use std::io::{BufWriter, Cursor};

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct EditReq {
    pub archive: String,
    pub password: Option<String>,
    /// Files and folders of the disk.
    pub add: Vec<String>,
    /// Folder of the archive that receives them.
    pub into: String,
    /// Paths of the archive; a folder goes with its content.
    pub delete: Vec<String>,
}

fn under(path: &str, dir: &str) -> bool {
    path == dir || path.strip_prefix(dir).is_some_and(|r| r.starts_with('/'))
}

/// What must be the same in the new archive.
fn sign(e: &Entry) -> (String, bool, u64, bool) {
    (e.path.clone(), e.dir, e.size, e.encrypted)
}

pub fn edit(req: &EditReq, ctx: &Arc<Ctx>) -> Res<Report> {
    let path = PathBuf::from(&req.archive);
    let gone = |e: io::Error| Fail::Msg(format!("{} : {}", path.display(), io_text(&e)));
    let stamp = |p: &Path| p.metadata().map(|m| (m.len(), m.modified().ok(), m.permissions().readonly()));
    let before = stamp(&path).map_err(gone)?;
    if before.2 {
        return msg("Cette archive est en lecture seule.");
    }
    if parts::is_split(&path) {
        return msg("Une archive en plusieurs parties ne peut pas être modifiée.");
    }
    let format = read::detect(&path, ctx)?;
    if !matches!(format, read::Format::Zip | read::Format::SevenZ) {
        return msg("Seules les archives ZIP et 7z peuvent être modifiées.");
    }
    let dir = path.parent().ok_or(Fail::Cancelled)?.to_path_buf();
    let mut password = req.password.clone();
    let old = with_password(&path, &mut password, ctx, |p| read::list(&path, p, ctx))?.entries;
    if let Some(e) = old.iter().find(|e| e.refused) {
        return msg(format!("Cette archive contient un élément refusé par sécurité ({}) : elle n’est pas modifiée.", e.path));
    }
    let locked = old.iter().any(|e| e.encrypted);
    if locked {
        // The new files get the same password: it has to be the right one.
        let smallest = old.iter().enumerate().filter(|(_, e)| e.encrypted && e.size > 0).min_by_key(|(_, e)| e.size).map(|x| x.0);
        with_password(&path, &mut password, ctx, |p| match (p, smallest) {
            (None, _) => Err(Fail::Password(false)),
            (_, None) => Ok(()),
            (p, Some(i)) => read::visit(&path, p, &|n| n == i, ctx, &mut |_, r| match io::copy(r, &mut io::sink()) {
                Ok(_) => Ok(false),
                Err(_) => Err(Fail::Password(true)),
            }),
        })?;
    }
    let password = password.filter(|p| !p.is_empty());
    // A 7z whose names are hidden keeps them hidden.
    let hidden = format == read::Format::SevenZ && password.is_some() && matches!(read::list(&path, None, ctx), Err(Fail::Password(_)));

    let mut report = Report { dest: req.archive.clone(), ..Default::default() };
    let mut keep: Vec<bool> = old.iter().map(|e| !req.delete.iter().any(|d| under(&e.path, d.trim_matches('/')))).collect();
    let removed = keep.iter().zip(&old).filter(|(k, e)| !**k && !e.dir).count();
    let mut items = create::collect(&req.add, &path, &mut report, ctx)?;
    if !report.errors.is_empty() {
        // Nothing is half done.
        return msg(report.errors.swap_remove(0));
    }
    let into = req.into.trim_matches('/');
    let low = |s: &str| s.to_lowercase();
    let mut names: HashSet<String> = old.iter().zip(&keep).filter(|(_, k)| **k).map(|(e, _)| low(&e.path)).collect();
    let mut known: Option<Choice> = None;
    let mut kept_items = Vec::new();
    for mut i in items.drain(..) {
        if !into.is_empty() {
            i.name = format!("{into}/{}", i.name);
        }
        let same = old.iter().position(|e| low(&e.path) == low(&i.name)).filter(|n| keep[*n]);
        match same {
            Some(n) if old[n].dir && i.dir => continue,
            Some(n) if old[n].dir != i.dir => return msg(format!("« {} » : un fichier et un dossier ont le même nom.", i.name)),
            Some(n) => {
                let c = match known {
                    Some(c) => c,
                    None => {
                        let a = ctx.ask(json!({
                            "kind": "conflict", "path": format!("{}/{}", req.archive, i.name), "name": i.name.rsplit('/').next(), "dir": false, "canReplace": true, "inside": true,
                            "oldSize": old[n].size, "oldTime": old[n].mtime, "newSize": i.size, "newTime": i.mtime,
                        }))?;
                        let c: Choice = serde_json::from_value(a["choice"].clone()).map_err(|_| Fail::Cancelled)?;
                        if a["all"] == true {
                            known = Some(c);
                        }
                        c
                    }
                };
                match c {
                    Choice::Replace => keep[n] = false,
                    Choice::Skip => {
                        report.skipped += 1;
                        continue;
                    }
                    Choice::Both => {
                        let (d, f) = i.name.rsplit_once('/').map(|(d, f)| (format!("{d}/"), f)).unwrap_or((String::new(), &i.name));
                        let (stem, ext) = split_ext(f);
                        i.name = (2..).map(|k| format!("{d}{stem} ({k}){ext}")).find(|n| !names.contains(&low(n))).unwrap_or_default();
                    }
                }
            }
            None => {}
        }
        names.insert(low(&i.name));
        kept_items.push(i);
    }
    let items = kept_items;
    let added = items.iter().filter(|i| !i.dir).count();
    if keep.iter().all(|k| *k) && items.is_empty() {
        return Ok(report);
    }
    let left = old.iter().zip(&keep).filter(|(_, k)| **k);
    let mut expected: Vec<_> = left.map(|(e, _)| sign(e)).chain(items.iter().map(|i| (i.name.clone(), i.dir, i.size, locked && !i.dir && (i.size > 0 || format == read::Format::Zip)))).collect();
    let need = before.0 + items.iter().map(|i| i.size).sum::<u64>();
    if let Some(free) = files::free_space(&dir).filter(|f| *f < need) {
        return msg(format!("Pas assez de place à côté de l’archive : il faut {}, il reste {}.", files::size_text(need), files::size_text(free)));
    }
    ctx.set_total(old.iter().map(|e| e.size).chain(items.iter().map(|i| i.size)).sum::<u64>().max(1));
    let password = if locked || hidden { password } else { None };

    let part = part_name(&dir);
    let mut work = || -> Res<()> {
        let f = File::create_new(&part).map_err(|e| Fail::Msg(format!("{} : {}", dir.display(), io_text(&e))))?;
        let f = BufWriter::with_capacity(1 << 20, f);
        let f = if format == read::Format::Zip { zip(f, &path, &keep, &items, password.as_deref(), ctx) } else { seven(f, &path, &old, &keep, &items, password.as_deref(), hidden, ctx) }?;
        let f = f.into_inner().map_err(|e| Fail::Msg(io_text(e.error())))?;
        f.sync_all().map_err(|e| Fail::Msg(io_text(&e)))?;
        drop(f);
        // Everything is read again before the old archive goes.
        let wrong = || Fail::Msg("La nouvelle archive n’a pas passé la vérification : l’ancienne reste comme elle était.".into());
        let mut found: Vec<_> = read::list(&part, password.as_deref(), ctx).map_err(|e| if e == Fail::Cancelled { e } else { wrong() })?.entries.iter().map(sign).collect();
        found.sort();
        expected.sort();
        if found != expected || !extract::test(&part, password.clone(), ctx)?.errors.is_empty() {
            return Err(wrong());
        }
        if stamp(&path).ok() != Some(before) {
            return msg("Cette archive a été changée par un autre programme pendant ce temps : rien n’a été remplacé.");
        }
        if let Some(w) = files::motw(&path) {
            files::set_motw(&part, &w);
        }
        ctx.check()?;
        publish(&part, &path, true).map_err(gone)
    };
    if let Err(e) = work() {
        let _ = std::fs::remove_file(&part);
        return Err(e);
    }
    report.done = (added + removed) as u64;
    Ok(report)
}

/// The kept files are copied as they are, without being compressed again.
fn zip<W: io::Write + io::Seek>(out: W, path: &Path, keep: &[bool], items: &[create::Item], password: Option<&str>, ctx: &Arc<Ctx>) -> Res<W> {
    let mut z = read::zip_open(path, ctx)?;
    let mut w = zip_full::ZipWriter::new(out);
    w.set_raw_comment(z.comment().to_vec().into()).map_err(create::zip_error)?;
    for i in (0..z.len()).filter(|i| keep[*i]) {
        ctx.check()?;
        let f = z.by_index_raw(i).map_err(create::zip_error)?;
        ctx.step(&read::old_name(f.name_raw()), f.size());
        w.raw_copy_file(f).map_err(create::zip_error)?;
    }
    create::zip_add(&mut w, items, password, 5, ctx)?;
    w.finish().map_err(create::zip_error)
}

/// A 7z has to be compressed again. Small files are kept in memory to be packed together.
#[allow(clippy::too_many_arguments)]
fn seven<W: io::Write + io::Seek>(out: W, path: &Path, old: &[Entry], keep: &[bool], items: &[create::Item], password: Option<&str>, hidden: bool, ctx: &Arc<Ctx>) -> Res<W> {
    use sevenz_rust2::{ArchiveEntry, SourceReader};
    const GROUP: usize = 64 << 20;
    let mut w = create::seven_writer(out, password, 5, hidden)?;
    let first = read::sevenz_entries(path, password, ctx)?;
    let mut group: Vec<(ArchiveEntry, Vec<u8>)> = Vec::new();
    let mut size = 0;
    let send = |w: &mut sevenz_rust2::ArchiveWriter<W>, group: &mut Vec<(ArchiveEntry, Vec<u8>)>| -> Res<()> {
        if !group.is_empty() {
            let (entries, data): (Vec<_>, Vec<_>) = group.drain(..).map(|(e, d)| (e, SourceReader::new(Cursor::new(d)))).unzip();
            w.push_archive_entries(entries, data).map_err(create::seven_error)?;
        }
        Ok(())
    };
    let empty = |i: usize| old[i].dir || old[i].size == 0;
    for i in (0..old.len()).filter(|i| keep[*i] && empty(*i)) {
        w.push_archive_entry(first[i].clone(), None::<&[u8]>).map_err(create::seven_error)?;
    }
    read::visit(path, password, &|i| keep[i] && !empty(i), ctx, &mut |i, r| {
        ctx.check()?;
        ctx.step(&old[i].path, old[i].size);
        if old[i].size > (GROUP / 4) as u64 {
            w.push_archive_entry(first[i].clone(), Some(r)).map_err(create::seven_error)?;
            return Ok(true);
        }
        let mut v = Vec::new();
        r.read_to_end(&mut v).map_err(|_| Fail::Msg(format!("« {} » est abîmé dans l’archive : elle n’est pas modifiée.", old[i].path)))?;
        size += v.len();
        group.push((first[i].clone(), v));
        if size > GROUP || group.len() >= 1000 {
            size = 0;
            send(&mut w, &mut group)?;
        }
        Ok(true)
    })?;
    send(&mut w, &mut group)?;
    create::seven_add(&mut w, items, ctx)?;
    w.finish().map_err(|e| Fail::Msg(io_text(&e)))
}

#[cfg(test)]
mod tests {
    use super::super::tests::*;
    use super::*;

    #[test]
    fn adds_replaces_and_removes() {
        let t = Tmp::new();
        t.write("d/a.txt", b"ancien");
        t.write("d/s/b.bin", &[9u8; 40_000]);
        t.write("d/s/zero", b"");
        t.write("d/c.txt", b"c");
        let new = t.write("neuf/a.txt", b"nouveau").to_string_lossy().to_string();
        for (format, password, hide) in [("zip", None, false), ("zip", Some("clé"), false), ("7z", None, false), ("7z", Some("clé"), true)] {
            let out = t.0.join(format!("x{}.{format}", password.is_some()));
            let archive = out.to_string_lossy().to_string();
            let password = password.map(String::from);
            create::create(&create::CreateReq { files: vec![t.0.join("d").to_string_lossy().to_string()], out: archive.clone(), format: format.into(), password: password.clone(), level: 5, hide_names: hide }, &ctx(vec![])).unwrap();
            let req = EditReq { archive: archive.clone(), password: password.clone(), add: vec![new.clone()], into: "d".into(), delete: vec!["d/c.txt".into()] };
            let r = edit(&req, &ctx(vec![json!({ "choice": "replace" })])).unwrap();
            assert_eq!((r.done, r.errors.len()), (2, 0), "{format}");
            let all = read::tests::contents(&out, password.as_deref()).unwrap();
            let names: Vec<&str> = all.iter().map(|x| x.0.as_str()).collect();
            assert_eq!(names, ["d/a.txt", "d/s/b.bin", "d/s/zero"], "{format}");
            assert_eq!((all[0].1.as_slice(), all[1].1.len()), (&b"nouveau"[..], 40_000));
            assert_eq!(read::list(&out, None, &ctx(vec![])).is_err(), hide);
            if password.is_some() {
                assert!(read::tests::contents(&out, None).is_err());
            }
            // Both, then a folder.
            edit(&EditReq { delete: vec!["d/s".into()], ..req.clone() }, &ctx(vec![json!({ "choice": "both" })])).unwrap();
            let names: Vec<String> = read::tests::contents(&out, password.as_deref()).unwrap().into_iter().map(|x| x.0).collect();
            assert_eq!(names, ["d/a (2).txt", "d/a.txt"], "{format}");
        }
        assert!(std::fs::read_dir(&t.0).unwrap().all(|e| !e.unwrap().file_name().to_string_lossy().ends_with(".part")));
    }

    #[test]
    fn a_damaged_archive_is_left_alone() {
        let t = Tmp::new();
        t.write("d/a.bin", &(0..60_000).map(|_| rand::random::<u8>()).collect::<Vec<_>>());
        t.write("d/b.txt", b"b");
        for format in ["zip", "7z"] {
            let out = t.0.join(format!("x.{format}"));
            let archive = out.to_string_lossy().to_string();
            create::create(&create::CreateReq { files: vec![t.0.join("d").to_string_lossy().to_string()], out: archive.clone(), format: format.into(), level: 5, ..Default::default() }, &ctx(vec![])).unwrap();
            let mut b = std::fs::read(&out).unwrap();
            b[20_000] ^= 0xFF;
            std::fs::write(&out, &b).unwrap();
            assert!(edit(&EditReq { archive, delete: vec!["d/b.txt".into()], ..Default::default() }, &ctx(vec![])).is_err(), "{format}");
            assert_eq!(std::fs::read(&out).unwrap(), b);
        }
        assert_eq!(std::fs::read_dir(&t.0).unwrap().count(), 3);
    }
}
