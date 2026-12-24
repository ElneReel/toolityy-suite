//! How well a name answers what is typed, without capitals nor accents.

pub fn fold_char(c: char) -> char {
    match c.to_lowercase().next().unwrap_or(c) {
        'à' | 'á' | 'â' | 'ä' | 'ã' | 'å' => 'a', 'ç' | 'ć' | 'č' => 'c', 'è' | 'é' | 'ê' | 'ë' | 'ě' | 'ę' => 'e', 'ì' | 'í' | 'î' | 'ï' => 'i', 'ñ' | 'ń' => 'n',
        'ò' | 'ó' | 'ô' | 'ö' | 'õ' | 'ø' => 'o', 'ù' | 'ú' | 'û' | 'ü' => 'u', 'ÿ' | 'ý' => 'y', 'š' | 'ś' => 's', 'ž' | 'ź' | 'ż' => 'z', 'ł' => 'l',
        '’' => '\'', '\u{a0}' => ' ', c => c,
    }
}

/// One character out for one in, so that places stay the same.
pub fn fold(s: &str) -> String {
    s.chars().map(fold_char).collect()
}

/// 0 when the name does not match; about 200 for a perfect one. `q` is already folded.
pub fn score(q: &str, name: &str) -> i32 {
    let words: Vec<&str> = q.split_whitespace().collect();
    if words.is_empty() { return 0; }
    let n = fold(name);
    if n == q { return 220; }
    let c: Vec<char> = n.chars().collect();
    let start = |i: usize| i == 0 || !c[i - 1].is_alphanumeric();
    // Every word somewhere in the name, best at the start of a word.
    let mut total = 0;
    let mut all = true;
    for w in &words {
        let wc: Vec<char> = w.chars().collect();
        let best = (0..c.len().saturating_sub(wc.len() - 1)).filter(|i| c[*i..*i + wc.len()] == wc[..]).map(|i| {
            let end = c.get(i + wc.len()).map(|x| !x.is_alphanumeric()).unwrap_or(true);
            (if i == 0 { 60 } else if start(i) { 45 } else { 12 }) + if end { 15 } else { 0 }
        }).max();
        match best { Some(b) => total += b + (wc.len() as i32 * 5).min(40), None => { all = false; break; } }
    }
    let near = (30 - (c.len() as i32 - q.chars().count() as i32).abs()).max(0);
    if all {
        return 40 + total / words.len() as i32 + near;
    }
    // Letters in order: "vsc" finds "Visual Studio Code".
    let want: Vec<char> = q.chars().filter(|x| !x.is_whitespace()).collect();
    if want.len() < 2 { return 0; }
    let (mut i, mut heads, mut first) = (0, 0, None);
    for x in &want {
        // The start of a word is worth more than the next letter found.
        let Some(j) = (i..c.len()).find(|j| c[*j] == *x && start(*j)).or_else(|| (i..c.len()).find(|j| c[*j] == *x)) else { return 0 };
        first.get_or_insert(j);
        heads += start(j) as i32;
        i = j + 1;
    }
    let (n, span) = (want.len() as i32, (i - first.unwrap_or(0)) as i32);
    if heads == n { 90 + near } else if span <= n + n / 2 && heads > 0 { 45 + heads * 5 + near / 2 } else { 0 }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn order_of_names() {
        let s = |q: &str, n: &str| score(&fold(q), n);
        assert!(s("word", "Word") > s("word", "WordPad") && s("word", "WordPad") > s("word", "Microsoft Word 2021 x") - 40);
        assert!(s("bloc", "Bloc-notes") > s("bloc", "Adblock") && s("bloc", "Adblock") > 0);
        assert!(s("parametres", "Paramètres") >= 200 && s("ÉCRAN", "Réglages d’écran") > 80);
        assert!(s("vsc", "Visual Studio Code") >= 90 && s("studio code", "Visual Studio Code") > 100);
        assert_eq!([s("xyz", "Excel"), s("", "Excel"), s("elx", "Excel"), s("a", "Zoom")], [0; 4]);
    }
}