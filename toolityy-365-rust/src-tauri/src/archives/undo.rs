//! Takes back the last move, copy, new name or new folder. Nothing changed since is ever removed, and
//! what is removed goes to the recycle bin.

use super::*;
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, PartialEq)]
pub enum Step {
    Moved { from: PathBuf, to: PathBuf },
    /// A file that was written, with its size and date.
    File { path: PathBuf, size: u64, mtime: Option<i64> },
    Dir(PathBuf),
}

impl Step {
    pub fn file(path: &Path) -> Option<Step> {
        let m = path.symlink_metadata().ok()?;
        Some(Step::File { path: path.into(), size: m.len(), mtime: ms(m.modified()) })
    }
}

struct Last {
    label: String,
    steps: Vec<Step>,
    /// Files replaced by the action: they are gone.
    lost: u64,
}

static LAST: Mutex<Option<Last>> = Mutex::new(None);

fn last() -> std::sync::MutexGuard<'static, Option<Last>> {
    LAST.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn remember(label: &str, steps: Vec<Step>, lost: u64) {
    if !steps.is_empty() {
        *last() = Some(Last { label: label.into(), steps, lost });
    }
}

/// What the button says, if there is something to take back.
pub fn label() -> Option<String> {
    last().as_ref().map(|l| l.label.clone())
}

pub fn undo(ctx: &Arc<Ctx>) -> Res<Report> {
    let Some(l) = last().take() else { return msg("Rien à annuler.") };
    let r = back(&l.steps, l.lost, &files::to_bin, ctx)?;
    Ok(r)
}

fn back(steps: &[Step], lost: u64, bin: &dyn Fn(&Path) -> Result<(), String>, ctx: &Arc<Ctx>) -> Res<Report> {
    let mut r = Report::default();
    for s in steps.iter().rev() {
        ctx.check()?;
        let Step::Moved { from, to } = s else { continue };
        ctx.step(&from.to_string_lossy(), 0);
        let same = from.to_string_lossy().to_lowercase() == to.to_string_lossy().to_lowercase();
        let done = if to.symlink_metadata().is_err() {
            Err(format!("{} : n’est plus là", to.display()))
        } else if !same && from.symlink_metadata().is_ok() {
            Err(format!("{} : autre chose a pris sa place", from.display()))
        } else {
            if let Some(p) = from.parent() {
                let _ = std::fs::create_dir_all(p);
            }
            if same { std::fs::rename(to, from) } else { files::move_back(to, from, ctx) }.map_err(|e| format!("{} : {}", to.display(), io_text(&e)))
        };
        match done {
            Ok(()) => r.done += 1,
            Err(e) => r.error(e),
        }
    }
    let known: HashMap<&Path, (u64, Option<i64>)> = steps.iter().filter_map(|s| if let Step::File { path, size, mtime } = s { Some((path.as_path(), (*size, *mtime))) } else { None }).collect();
    let dirs: HashSet<&Path> = steps.iter().filter_map(|s| if let Step::Dir(p) = s { Some(p.as_path()) } else { None }).collect();
    let unchanged = |p: &Path| p.symlink_metadata().is_ok_and(|m| m.is_file() && known.get(p) == Some(&(m.len(), ms(m.modified()))));
    let mut gone: Vec<&Path> = Vec::new();
    for s in steps {
        ctx.check()?;
        let p = match s {
            Step::Moved { .. } => continue,
            Step::File { path, .. } | Step::Dir(path) => path.as_path(),
        };
        if gone.iter().any(|g| p.starts_with(g)) || p.symlink_metadata().is_err() {
            continue;
        }
        ctx.step(&p.to_string_lossy(), 0);
        if matches!(s, Step::Dir(_)) {
            // A whole folder goes at once, when it only holds what was put in it.
            let whole = walkdir::WalkDir::new(p).into_iter().all(|e| e.is_ok_and(|e| if e.file_type().is_dir() { dirs.contains(e.path()) } else { unchanged(e.path()) }));
            if !whole {
                continue;
            }
        } else if !unchanged(p) {
            r.error(format!("{} : modifié depuis, il reste là", p.display()));
            continue;
        }
        // An empty folder has nothing to keep.
        match std::fs::remove_dir(p).or_else(|_| bin(p)) {
            Ok(()) => {
                r.done += 1;
                gone.push(p);
            }
            Err(e) => {
                r.error(format!("{} : {e}", p.display()));
                gone.push(p);
            }
        }
    }
    for s in steps.iter().rev() {
        if let Step::Dir(p) = s {
            // Only works on an empty folder.
            let _ = std::fs::remove_dir(p);
        }
    }
    if lost > 0 {
        r.error(format!("{lost} fichier(s) remplacé(s) ne peuvent pas revenir."));
    }
    Ok(r)
}

#[cfg(test)]
mod tests {
    use super::super::tests::*;
    use super::*;

    /// The real recycle bin is not used by the tests.
    fn erase(p: &Path) -> Result<(), String> {
        if p.is_dir() { std::fs::remove_dir_all(p) } else { std::fs::remove_file(p) }.map_err(|e| e.to_string())
    }

    #[test]
    fn copies_go_and_changed_files_stay() {
        let t = Tmp::new();
        t.write("a/x.txt", b"x");
        t.write("a/s/y.txt", b"y");
        t.write("a/s/z.txt", b"z");
        std::fs::create_dir(t.0.join("c")).unwrap();
        let s = |n: &str| t.0.join(n).to_string_lossy().to_string();
        let copy = || files::transfer_steps(&[s("a")], &s("c"), false, &ctx(vec![])).unwrap();
        let (_, steps, lost) = copy();
        assert_eq!((steps.len(), lost), (5, 0));
        let r = back(&steps, 0, &erase, &ctx(vec![])).unwrap();
        assert!(r.errors.is_empty() && !t.0.join("c/a").exists() && t.0.join("a/x.txt").exists());
        let (_, steps, _) = copy();
        t.write("c/a/s/y.txt", b"travail");
        t.write("c/a/s/ajout.txt", b"neuf");
        let r = back(&steps, 0, &erase, &ctx(vec![])).unwrap();
        assert_eq!(r.errors.len(), 1);
        assert_eq!(std::fs::read(t.0.join("c/a/s/y.txt")).unwrap(), b"travail");
        assert!(t.0.join("c/a/s/ajout.txt").exists() && !t.0.join("c/a/s/z.txt").exists() && !t.0.join("c/a/x.txt").exists());
    }

    #[test]
    fn moves_come_back_unless_the_place_is_taken() {
        let t = Tmp::new();
        t.write("a/x.txt", b"x");
        t.write("y.txt", b"y");
        std::fs::create_dir(t.0.join("c")).unwrap();
        let s = |n: &str| t.0.join(n).to_string_lossy().to_string();
        let (_, steps, _) = files::transfer_steps(&[s("a"), s("y.txt")], &s("c"), true, &ctx(vec![])).unwrap();
        assert!(!t.0.join("a").exists());
        t.write("y.txt", b"autre");
        let r = back(&steps, 0, &erase, &ctx(vec![])).unwrap();
        assert_eq!((r.done, r.errors.len()), (1, 1));
        assert!(t.0.join("a/x.txt").exists() && t.0.join("c/y.txt").exists());
        assert_eq!(std::fs::read(t.0.join("y.txt")).unwrap(), b"autre");
        // New name, capitals only.
        let r = back(&[Step::Moved { from: t.0.join("Y.txt"), to: t.0.join("y.txt") }], 0, &erase, &ctx(vec![])).unwrap();
        assert_eq!(r.done, 1);
    }
}
