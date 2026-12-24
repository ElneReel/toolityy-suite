//! The list of tools. The order is the order in which they see keys and clicks.

use super::engine::Tool;
use super::ToolInfo;
use serde_json::Value;

macro_rules! tools {
    ($($id:ident [$(($a:literal, $k:literal)),*]);+ $(;)?) => {
        $(pub mod $id;)+
        pub const INFOS: &[ToolInfo] = &[$(ToolInfo { id: stringify!($id), hotkeys: &[$(($a, $k)),*] }),+];

        /// Runs on the engine thread when the tool is switched on.
        pub fn create(id: &str, opts: &Value) -> Option<Box<dyn Tool>> {
            match id { $(stringify!($id) => $id::create(opts),)+ _ => None }
        }

        /// Runs on a worker thread, whether the tool is on or off.
        pub fn call(app: &tauri::AppHandle, id: &str, method: &str, args: Value) -> Result<Value, String> {
            match id { $(stringify!($id) => $id::call(app, method, args),)+ _ => Err("Outil inconnu.".into()) }
        }
    };
}

tools! {
    // First: what goes to the other PC is not for the tools of this one.
    mouseshare [("back", "Win+Alt+Backspace"), ("edges", "")];
    colorpicker [("pick", "Win+Alt+C")];
    textextract [("capture", "Win+Alt+T")];
    ruler [("measure", "Win+Alt+L")];
    zoomit [("zoom", "Win+Alt+Z"), ("draw", "Win+Alt+X"), ("live", ""), ("timer", "")];
    croplock [("thumbnail", "Win+Alt+J"), ("screenshot", "")];
    shortcutguide [("show", "Win+Alt+Q")];
    powerdisplay [("panel", "Win+Alt+Y")];
    lightswitch [("toggle", "Win+Alt+N")];
    alwaysontop [("pin", "Win+Alt+P"), ("more", ""), ("less", "")];
    fancyzones [("editor", "Win+Alt+F"), ("nextTab", "Win+PageDown"), ("prevTab", "Win+PageUp"), ("nextLayout", ""), ("rotate", "")];
    workspaces [("editor", "Win+Alt+E")];
    grabmove [];
    windowhopper [("next", "Win+Alt+H"), ("prev", "Win+Alt+Shift+H")];
    findmouse [("find", "Win+Alt+S")];
    highlighter [("toggle", "Win+Alt+I")];
    crosshairs [("toggle", "Win+Alt+O"), ("glide", "")];
    mousejump [("jump", "Win+Alt+U")];
    cursorwrap [("toggle", "")];
    cursorhide [];
    mouselock [];
    awake [("toggle", "")];
    peek [("open", "Win+Alt+W")];
    archives [];
    locksmith [];
    hosts [];
    envvars [];
    registry [];
    powerrename [];
    imageresizer [];
    newplus [];
    cmdnotfound [];
    keyboard [("toggle", "")];
    quickaccent [];
    advancedpaste [("plain", "Win+Alt+V"), ("panel", ""), ("markdown", ""), ("json", ""), ("ocr", "")];
    launcher [("open", "Win+Alt+Enter")];
}

#[cfg(test)]
mod tests {
    use super::super::{hotkey::Hotkey, Config, duplicate_of, ToolConfig};
    use super::*;

    #[test]
    fn default_shortcuts_are_valid_and_all_different() {
        let mut c = Config::default();
        for i in INFOS {
            c.tools.insert(i.id.into(), ToolConfig { enabled: true, ..Default::default() });
        }
        for i in INFOS {
            for (a, k) in i.hotkeys {
                assert!(k.is_empty() || Hotkey::parse(k).is_some(), "{} {}", i.id, k);
                assert_eq!(duplicate_of(INFOS, &c, i.id, a), None, "{}", i.id);
            }
        }
    }
}
