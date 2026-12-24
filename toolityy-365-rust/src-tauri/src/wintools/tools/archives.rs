//! Right-click entries for archives. The work itself is in `crate::archives`, shared with the explorer page.

use super::super::engine::Tool;
use super::super::shellmenu::{self, Verb};
use serde_json::{json, Value};

const ID: &str = "archives";
const READ: &[&str] = &[".zip", ".7z", ".rar", ".tar", ".gz", ".tgz", ".bz2", ".tbz2", ".xz", ".txz", ".zst", ".tzst", ".lzma", ".cab", ".iso"];
const VERBS: &[Verb] = &[
    Verb { tool: ID, verb: "open", label: "Ouvrir avec Toolityy", on: READ },
    Verb { tool: ID, verb: "here", label: "Extraire ici", on: READ },
    Verb { tool: ID, verb: "to", label: "Extraire vers un dossier…", on: READ },
    Verb { tool: ID, verb: "zip", label: "Compresser en ZIP", on: &["*", "Directory"] },
];

struct Archives;

fn enabled() -> bool {
    super::super::config().tools.get(ID).map(|t| t.enabled).unwrap_or(false)
}

/// The menu works without the engine: Windows starts the program when it is used.
/// The entries stay when the program stops, and go away when the tool is switched off.
impl Drop for Archives {
    fn drop(&mut self) {
        if !enabled() {
            if let Err(e) = shellmenu::set(VERBS, false) {
                eprintln!("archives: {e}");
            }
        }
    }
}

impl Tool for Archives {
    /// The options are only read by the window.
    fn on_opts(&mut self, _opts: &Value) -> bool {
        true
    }
}

pub fn create(_opts: &Value) -> Option<Box<dyn Tool>> {
    // Also true when the program was moved: the entries are written again with its new place.
    if !shellmenu::is_set(VERBS) {
        if let Err(e) = shellmenu::set(VERBS, true) {
            eprintln!("archives: {e}");
            let _ = shellmenu::set(VERBS, false);
            return None;
        }
    }
    Some(Box::new(Archives))
}

pub fn call(_app: &tauri::AppHandle, method: &str, _args: Value) -> Result<Value, String> {
    match method {
        "status" => Ok(json!({ "installed": shellmenu::is_set(VERBS), "extensions": READ })),
        _ => Err("Action inconnue.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn entries_are_valid_for_the_menu() {
        for v in VERBS {
            // The command line only accepts these names.
            let args = ["x", shellmenu::VERB_FLAG, v.tool, v.verb, "C:\\a b.zip"].map(String::from);
            assert_eq!(shellmenu::from_args(&args), Some((ID.into(), v.verb.into(), "C:\\a b.zip".into())));
            assert!(v.on.iter().all(|t| *t == "*" || *t == "Directory" || t.starts_with('.') && t.to_lowercase() == **t));
        }
    }
}
