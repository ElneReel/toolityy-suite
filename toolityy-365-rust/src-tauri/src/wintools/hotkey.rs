//! Reads and writes shortcuts such as "Win+Alt+C".

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Hotkey {
    pub win: bool,
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    /// Windows virtual key code.
    pub vk: u16,
}

const NAMED: &[(&str, u16)] = &[
    ("Space", 0x20), ("Enter", 0x0D), ("Tab", 0x09), ("Esc", 0x1B), ("Backspace", 0x08),
    ("Insert", 0x2D), ("Delete", 0x2E), ("Home", 0x24), ("End", 0x23), ("PageUp", 0x21), ("PageDown", 0x22),
    ("Left", 0x25), ("Up", 0x26), ("Right", 0x27), ("Down", 0x28), ("PrintScreen", 0x2C), ("Pause", 0x13),
    ("Plus", 0xBB), ("Minus", 0xBD), ("Comma", 0xBC), ("Period", 0xBE), ("OEM1", 0xBA), ("OEM2", 0xBF),
    ("OEM3", 0xC0), ("OEM4", 0xDB), ("OEM5", 0xDC), ("OEM6", 0xDD), ("OEM7", 0xDE), ("OEM102", 0xE2),
];

pub fn key_name(vk: u16) -> String {
    match vk {
        0x30..=0x39 | 0x41..=0x5A => char::from(vk as u8).to_string(),
        0x60..=0x69 => format!("Num{}", vk - 0x60),
        0x70..=0x87 => format!("F{}", vk - 0x6F),
        _ => NAMED.iter().find(|(_, v)| *v == vk).map(|(n, _)| n.to_string()).unwrap_or_else(|| format!("VK{}", vk)),
    }
}

pub fn key_code(name: &str) -> Option<u16> {
    let up = name.trim().to_ascii_uppercase();
    if up.len() == 1 {
        let b = up.as_bytes()[0];
        return b.is_ascii_alphanumeric().then_some(b as u16);
    }
    if let Some((_, v)) = NAMED.iter().find(|(n, _)| n.eq_ignore_ascii_case(&up)) {
        return Some(*v);
    }
    let num = |p: &str| up.strip_prefix(p).and_then(|n| n.parse::<u16>().ok());
    if let Some(n) = num("NUM").filter(|n| *n <= 9) {
        return Some(0x60 + n);
    }
    if let Some(n) = num("VK").filter(|n| (1..=254).contains(n)) {
        return Some(n);
    }
    num("F").filter(|n| (1..=24).contains(n)).map(|n| 0x6F + n)
}

impl Hotkey {
    /// None when empty or not usable. A modifier is required, except for F1 to F24 and PrintScreen.
    pub fn parse(text: &str) -> Option<Hotkey> {
        let mut h = Hotkey::default();
        for part in text.split('+').map(str::trim).filter(|p| !p.is_empty()) {
            match part.to_ascii_lowercase().as_str() {
                "win" => h.win = true,
                "ctrl" => h.ctrl = true,
                "alt" => h.alt = true,
                "shift" => h.shift = true,
                _ if h.vk == 0 => h.vk = key_code(part)?,
                _ => return None,
            }
        }
        let alone = (0x70..=0x87).contains(&h.vk) || h.vk == 0x2C;
        (h.vk != 0 && (alone || h.win || h.ctrl || h.alt)).then_some(h)
    }
}

impl std::fmt::Display for Hotkey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        for (on, n) in [(self.win, "Win"), (self.ctrl, "Ctrl"), (self.alt, "Alt"), (self.shift, "Shift")] {
            if on {
                write!(f, "{}+", n)?;
            }
        }
        write!(f, "{}", key_name(self.vk))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip() {
        for t in ["Win+Alt+C", "Ctrl+Shift+F12", "Win+Alt+Space", "F8", "PrintScreen", "Alt+Num5", "Win+Shift+VK200"] {
            assert_eq!(Hotkey::parse(t).unwrap().to_string(), t);
        }
        assert_eq!(Hotkey::parse(" alt + WIN + c ").unwrap().to_string(), "Win+Alt+C");
    }

    #[test]
    fn unusable_shortcuts_are_refused() {
        for t in ["", "C", "Shift+C", "Win+Alt", "Win+C+D", "Win+Été", "F25", "Win+VK999", "Space"] {
            assert!(Hotkey::parse(t).is_none(), "{t}");
        }
    }
}
