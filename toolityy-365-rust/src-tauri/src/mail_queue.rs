//! Messages waiting to be sent: during the time left to undo, until the chosen
//! hour, or after a failure. Each one is a folder of `mail-queue`, written to
//! disk with a copy of its files before the interface says anything.
//!
//! A message is marked « sending » on disk before the server is contacted. If
//! that mark is found when the program starts, nobody knows whether the message
//! left: it becomes « unknown » and only the user can decide to send it again.
use crate::mail_engine::{self, Delivery, SendMailPayload};
use crate::store;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::Duration;

/// Later than that (computer asleep), the user is asked first.
const LATE_MS: i64 = 10 * 60 * 1000;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Scheduled,
    Sending,
    Failed,
    /// Perhaps sent.
    Unknown,
    /// Its hour passed while the program was closed.
    Overdue,
    /// Taken back by the user, on its way to the drafts.
    Held,
    Sent,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    pub account_id: String,
    pub payload: SendMailPayload,
    /// Copies of the attachments, in the order of `payload.attachmentPaths`.
    #[serde(default)]
    pub files: Vec<String>,
    /// "undo" (just sent by the user) or "later" (chosen hour).
    pub kind: String,
    pub state: State,
    pub send_at: i64,
    pub created_at: i64,
    #[serde(default)]
    pub last_error: String,
}

pub struct Queue {
    dir: PathBuf,
    /// Taken for every change of state, never during the sending itself.
    lock: Mutex<()>,
    started: i64,
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn valid_id(id: &str) -> Result<&str, String> {
    if !id.is_empty() && id.len() < 80 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') { Ok(id) } else { Err("Message inconnu.".into()) }
}

impl Queue {
    pub fn new(dir: PathBuf, started: i64) -> Self {
        Queue { dir, lock: Mutex::new(()), started }
    }

    fn guard(&self) -> MutexGuard<'_, ()> {
        self.lock.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn read(&self, id: &str) -> Result<Item, String> {
        let p = self.dir.join(valid_id(id)?).join("item.json");
        let txt = fs::read_to_string(p).map_err(|_| "Ce message n’est plus dans la boîte d’envoi.".to_string())?;
        serde_json::from_str(&txt).map_err(|_| "Ce message en attente est illisible.".to_string())
    }

    fn write(&self, it: &Item) -> Result<(), String> {
        let txt = serde_json::to_string_pretty(it).map_err(|e| e.to_string())?;
        store::write_atomic(&self.dir.join(valid_id(&it.id)?).join("item.json"), txt.as_bytes())
    }

    pub fn list(&self) -> Vec<Item> {
        let mut out: Vec<Item> = fs::read_dir(&self.dir)
            .map(|d| d.flatten().filter_map(|e| self.read(&e.file_name().to_string_lossy()).ok()).collect())
            .unwrap_or_default();
        out.retain(|i| i.state != State::Sent);
        out.sort_by_key(|i| (i.send_at, i.created_at));
        out
    }

    pub fn add(&self, account_id: &str, payload: SendMailPayload, send_at: i64, kind: &str) -> Result<Item, String> {
        let id = format!("q{}_{:08x}", now_ms(), rand::random::<u32>());
        let dir = self.dir.join(&id);
        let made = (|| {
            fs::create_dir_all(&dir).map_err(|e| format!("Écriture impossible : {}", e))?;
            let mut files = Vec::new();
            for (i, p) in payload.attachment_paths.iter().enumerate() {
                let name = Path::new(p).file_name().and_then(|n| n.to_str()).unwrap_or("fichier").to_string();
                let bytes = fs::read(p).map_err(|e| format!("La pièce jointe « {} » est illisible ({}). Le message n’a pas été mis en attente.", name, e))?;
                let sub = dir.join(format!("f{i}"));
                fs::create_dir_all(&sub).map_err(|e| e.to_string())?;
                let to = sub.join(name);
                store::write_atomic(&to, &bytes)?;
                files.push(to.to_string_lossy().to_string());
            }
            let it = Item {
                id: id.clone(), account_id: account_id.into(), payload, files, kind: if kind == "later" { "later" } else { "undo" }.into(),
                state: State::Scheduled, send_at, created_at: now_ms(), last_error: String::new(),
            };
            let _g = self.guard();
            self.write(&it)?;
            Ok(it)
        })();
        if made.is_err() {
            let _ = fs::remove_dir_all(&dir);
        }
        made
    }

    /// Messages found « sending » when the program starts.
    pub fn recover(&self) {
        let _g = self.guard();
        for e in fs::read_dir(&self.dir).into_iter().flatten().flatten() {
            let Ok(mut it) = self.read(&e.file_name().to_string_lossy()) else { continue };
            match it.state {
                State::Sending => {
                    it.state = State::Unknown;
                    it.last_error = "Toolityy s’est arrêté pendant l’envoi.".into();
                    let _ = self.write(&it);
                }
                State::Sent => {
                    let _ = fs::remove_dir_all(e.path());
                }
                _ => {}
            }
        }
    }

    /// Next message to send, already marked on disk. Late ones wait for an answer.
    fn claim(&self, now: i64) -> (Option<Item>, bool) {
        let _g = self.guard();
        let mut changed = false;
        for mut it in self.list() {
            if it.state != State::Scheduled || it.send_at > now {
                continue;
            }
            if it.send_at < self.started || now - it.send_at > LATE_MS {
                it.state = State::Overdue;
                changed |= self.write(&it).is_ok();
                continue;
            }
            it.state = State::Sending;
            // Without the mark on disk, a crash could make it leave twice.
            match self.write(&it) {
                Ok(()) => return (Some(it), true),
                Err(e) => eprintln!("Boîte d’envoi : {e}"),
            }
        }
        (None, changed)
    }

    /// Sends what is due. Returns true when something changed.
    pub fn tick(&self, now: i64, send: &dyn Fn(&str, &SendMailPayload) -> (Delivery, Option<String>), done: &dyn Fn(&Item, &Delivery, Option<String>)) -> bool {
        let (next, changed) = self.claim(now);
        let Some(mut it) = next else { return changed };
        let mut p = it.payload.clone();
        p.attachment_paths = it.files.clone();
        let (res, note) = send(&it.account_id, &p);
        let _g = self.guard();
        match &res {
            Delivery::Sent => {
                it.state = State::Sent;
                let _ = self.write(&it);
                let _ = fs::remove_dir_all(self.dir.join(&it.id));
            }
            Delivery::NotSent(e) => {
                it.state = State::Failed;
                it.last_error = e.clone();
                let _ = self.write(&it);
            }
            Delivery::Unknown(e) => {
                it.state = State::Unknown;
                it.last_error = format!("La connexion s’est coupée à la fin de l’envoi ({e}).");
                let _ = self.write(&it);
            }
        }
        done(&it, &res, note);
        true
    }

    /// Stops a message. Its files stay usable: the original one, or the copy.
    pub fn hold(&self, id: &str) -> Result<Item, String> {
        let _g = self.guard();
        let mut it = self.read(id)?;
        if matches!(it.state, State::Sending | State::Sent) {
            return Err("Trop tard : ce message est en train de partir.".into());
        }
        it.state = State::Held;
        for (i, copy) in it.files.iter().enumerate() {
            let same = |a: &Path, b: &Path| matches!((fs::metadata(a), fs::metadata(b)), (Ok(x), Ok(y)) if x.len() == y.len());
            if let Some(orig) = it.payload.attachment_paths.get_mut(i) {
                if !same(Path::new(orig), Path::new(copy)) {
                    let dir = self.dir.with_file_name("mail-kept").join(&it.id).join(i.to_string());
                    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
                    let to = dir.join(Path::new(copy).file_name().unwrap_or_default());
                    fs::copy(copy, &to).map_err(|e| format!("Pièce jointe impossible à reprendre : {}", e))?;
                    *orig = to.to_string_lossy().to_string();
                }
            }
        }
        self.write(&it)?;
        Ok(it)
    }

    pub fn reschedule(&self, id: &str, send_at: i64) -> Result<Item, String> {
        let _g = self.guard();
        let mut it = self.read(id)?;
        if matches!(it.state, State::Sending | State::Sent) {
            return Err("Trop tard : ce message est en train de partir.".into());
        }
        it.state = State::Scheduled;
        it.send_at = send_at.max(now_ms());
        it.last_error.clear();
        self.write(&it)?;
        Ok(it)
    }

    pub fn remove(&self, id: &str) -> Result<(), String> {
        let _g = self.guard();
        let it = self.read(id)?;
        if it.state == State::Sending {
            return Err("Trop tard : ce message est en train de partir.".into());
        }
        fs::remove_dir_all(self.dir.join(valid_id(id)?)).map_err(|e| e.to_string())
    }
}

static QUEUE: OnceLock<Queue> = OnceLock::new();

fn queue() -> &'static Queue {
    QUEUE.get_or_init(|| {
        let dir = store::get_appdata_root().join("mail-queue");
        let _ = fs::create_dir_all(&dir);
        Queue::new(dir, now_ms())
    })
}

pub fn start(app: tauri::AppHandle) {
    use tauri::Emitter;
    let q = queue();
    std::thread::spawn(move || {
        // One sender only, even if the program is open twice.
        let lock = fs::OpenOptions::new().create(true).truncate(false).write(true).open(q.dir.join("lock"));
        let Ok(lock) = lock else { return };
        while lock.try_lock().is_err() {
            std::thread::sleep(Duration::from_secs(5));
        }
        q.recover();
        let _ = app.emit("mailq-changed", ());
        let forward = store::get_appdata_root().join("mail-forward");
        clean_old(&forward);
        loop {
            std::thread::sleep(Duration::from_millis(700));
            let mail = app.clone();
            let changed = q.tick(now_ms(), &mail_engine::send_once, &move |it, res, note| {
                let _ = mail.emit("mailq-done", serde_json::json!({
                    "id": it.id, "subject": it.payload.subject, "to": it.payload.to, "sent": *res == Delivery::Sent, "state": it.state, "error": it.last_error, "note": note
                }));
            });
            if changed {
                let _ = app.emit("mailq-changed", ());
            }
        }
    });
}

/// Copies made to forward a message, no longer used after a month.
fn clean_old(dir: &Path) {
    for e in fs::read_dir(dir).into_iter().flatten().flatten() {
        let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|a| a > Duration::from_secs(30 * 86400));
        if old {
            let _ = fs::remove_dir_all(e.path());
        }
    }
}

#[tauri::command]
pub async fn mailq_add(app: tauri::AppHandle, account_id: String, mut payload: SendMailPayload, delay_ms: i64, send_at: Option<i64>) -> Result<Item, String> {
    use tauri::Emitter;
    let it = tauri::async_runtime::spawn_blocking(move || {
        // Wrong address or missing file: said now, not when the user has left.
        payload.message_id = mail_engine::check_message(&account_id, &payload)?;
        let (at, kind) = match send_at {
            Some(t) if t <= now_ms() => return Err("Choisissez une heure à venir.".to_string()),
            Some(t) => (t, "later"),
            None => (now_ms() + delay_ms.clamp(0, 120_000), "undo"),
        };
        queue().add(&account_id, payload, at, kind)
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = app.emit("mailq-changed", ());
    Ok(it)
}

/// For the backup.
pub fn waiting() -> Vec<Item> {
    queue().list()
}

#[tauri::command]
pub async fn mailq_list() -> Vec<Item> {
    queue().list()
}

#[tauri::command]
pub async fn mailq_hold(id: String) -> Result<Item, String> {
    queue().hold(&id)
}

#[tauri::command]
pub async fn mailq_reschedule(app: tauri::AppHandle, id: String, send_at: i64) -> Result<Item, String> {
    use tauri::Emitter;
    let it = queue().reschedule(&id, send_at)?;
    let _ = app.emit("mailq-changed", ());
    Ok(it)
}

#[tauri::command]
pub async fn mailq_remove(app: tauri::AppHandle, id: String) -> Result<(), String> {
    use tauri::Emitter;
    queue().remove(&id)?;
    let _ = app.emit("mailq-changed", ());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn setup(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("toolityy_q_{}_{}", name, std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(d.join("mail-queue")).unwrap();
        d
    }
    fn letter(files: Vec<String>) -> SendMailPayload {
        SendMailPayload { to: "a@ex.fr".into(), subject: "S".into(), text: "T".into(), attachment_paths: files, ..Default::default() }
    }

    #[test]
    fn sent_once_with_its_file_even_if_the_original_is_gone() {
        let d = setup("once");
        let f = d.join("devis.txt");
        fs::write(&f, "contenu").unwrap();
        let q = Queue::new(d.join("mail-queue"), 0);
        let t = now_ms();
        let it = q.add("acc", letter(vec![f.to_string_lossy().into()]), t + 10_000, "undo").unwrap();
        fs::remove_file(&f).unwrap();
        let n = AtomicUsize::new(0);
        let send = |_: &str, p: &SendMailPayload| {
            n.fetch_add(1, Ordering::SeqCst);
            assert_eq!(fs::read_to_string(&p.attachment_paths[0]).unwrap(), "contenu");
            assert!(p.attachment_paths[0].ends_with("devis.txt"));
            // Seen from outside during the sending: neither undo nor a second sending.
            assert!(q.hold(&it.id).is_err() && q.remove(&it.id).is_err() && q.reschedule(&it.id, 0).is_err());
            assert!(q.claim(t + 20_000).0.is_none());
            (Delivery::Sent, None)
        };
        assert!(!q.tick(t + 9_000, &send, &|_, _, _| {}));
        assert!(q.tick(t + 10_000, &send, &|_, _, _| {}));
        assert!(!q.tick(t + 11_000, &send, &|_, _, _| {}));
        assert_eq!(n.load(Ordering::SeqCst), 1);
        assert!(q.list().is_empty());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn after_a_crash_the_user_decides() {
        let d = setup("crash");
        let q = Queue::new(d.join("mail-queue"), 0);
        let t = now_ms();
        let it = q.add("acc", letter(vec![]), t, "undo").unwrap();
        assert_eq!(q.claim(t).0.unwrap().id, it.id);
        // The program stops here, then starts again.
        let q = Queue::new(d.join("mail-queue"), t + 1000);
        q.recover();
        let never = |_: &str, _: &SendMailPayload| -> (Delivery, Option<String>) { panic!("sent twice") };
        q.tick(t + 2000, &never, &|_, _, _| {});
        assert_eq!(q.list()[0].state, State::Unknown);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn late_messages_wait_for_an_answer() {
        let d = setup("late");
        let q = Queue::new(d.join("mail-queue"), 0);
        let t = now_ms();
        q.add("acc", letter(vec![]), t, "later").unwrap();
        let q = Queue::new(d.join("mail-queue"), t + 5000);
        let never = |_: &str, _: &SendMailPayload| -> (Delivery, Option<String>) { panic!("must ask first") };
        assert!(q.tick(t + 6000, &never, &|_, _, _| {}));
        let it = q.list().remove(0);
        assert_eq!(it.state, State::Overdue);
        let it = q.reschedule(&it.id, t + 7000).unwrap();
        // Asleep for an hour.
        assert!(q.tick(it.send_at + 3_600_000, &never, &|_, _, _| {}));
        assert_eq!(q.list()[0].state, State::Overdue);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn failure_doubt_and_undo_lose_nothing() {
        let d = setup("undo");
        let f = d.join("a.txt");
        fs::write(&f, "v1").unwrap();
        let q = Queue::new(d.join("mail-queue"), 0);
        let t = now_ms();
        let it = q.add("acc", letter(vec![f.to_string_lossy().into()]), t, "undo").unwrap();
        q.tick(t, &|_, _| (Delivery::NotSent("non".into()), None), &|_, _, _| {});
        assert_eq!((q.list()[0].state, q.list()[0].last_error.as_str()), (State::Failed, "non"));
        q.reschedule(&it.id, 0).unwrap();
        q.tick(now_ms(), &|_, _| (Delivery::Unknown("coupure".into()), None), &|_, _, _| {});
        assert_eq!(q.list()[0].state, State::Unknown);
        fs::remove_file(&f).unwrap();
        let held = q.hold(&it.id).unwrap();
        q.remove(&it.id).unwrap();
        assert_eq!(fs::read_to_string(&held.payload.attachment_paths[0]).unwrap(), "v1");
        assert!(q.add("acc", letter(vec!["Z:/absent.pdf".into()]), t, "undo").unwrap_err().contains("absent.pdf"));
        assert!(q.list().is_empty() && q.hold("../x").is_err());
        let _ = fs::remove_dir_all(&d);
    }
}
