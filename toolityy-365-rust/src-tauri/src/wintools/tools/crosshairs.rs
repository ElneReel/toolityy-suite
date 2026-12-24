use super::super::engine::Tool;
use serde_json::Value;

pub fn create(_opts: &Value) -> Option<Box<dyn Tool>> {
    None
}

pub fn call(_app: &tauri::AppHandle, _method: &str, _args: Value) -> Result<Value, String> {
    Err("Cet outil n’est pas encore disponible.".into())
}
