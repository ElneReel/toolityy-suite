//! Reads a finished WIM file again and compares it with the checksums that DISM
//! wrote inside (`/CheckIntegrity`): one SHA-1 for each 10 MB block.

use sha1::{Digest, Sha1};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

const HEADER: u64 = 208;

#[derive(Debug, PartialEq)]
pub enum Verdict {
    Good,
    Damaged(String),
    /// The file has no checksums, or in a form that is not known here.
    Unknown(String),
}

fn le(b: &[u8], at: usize, n: usize) -> u64 {
    b[at..at + n].iter().rev().fold(0, |a, &x| (a << 8) | x as u64)
}

/// `tick` receives a percentage and can stop the check with an error.
pub fn check(path: &Path, tick: &mut dyn FnMut(f64) -> Result<(), String>) -> Result<Verdict, String> {
    let mut f = File::open(path).map_err(|e| format!("Relecture de l’image impossible : {e}"))?;
    let len = f.metadata().map_err(|e| e.to_string())?.len();
    let mut h = [0u8; HEADER as usize];
    if len < HEADER || f.read_exact(&mut h).is_err() || &h[..8] != b"MSWIM\0\0\0" {
        return Ok(Verdict::Damaged("Le début du fichier n’est pas celui d’une image.".into()));
    }
    if le(&h, 16, 4) & 0x40 != 0 || le(&h, 44, 4) == 0 {
        return Ok(Verdict::Damaged("L’écriture de l’image ne s’est pas terminée.".into()));
    }
    // Resource: size on 7 bytes, flags, position, original size.
    let (files_size, files_at) = (le(&h, 48, 7), le(&h, 56, 8));
    let (table_size, table_at) = (le(&h, 124, 7), le(&h, 132, 8));
    if table_at == 0 || table_size == 0 {
        return Ok(Verdict::Unknown("L’image ne contient pas de sommes de contrôle.".into()));
    }
    let end = files_at.saturating_add(files_size);
    if end > len || table_at.saturating_add(table_size) > len {
        return Ok(Verdict::Damaged("Le fichier est plus court que prévu.".into()));
    }
    let odd = || Ok(Verdict::Unknown("Les sommes de contrôle ont une forme inconnue.".into()));
    if !(12..=64 << 20).contains(&table_size) || end <= HEADER {
        return odd();
    }
    let mut t = vec![0u8; table_size as usize];
    f.seek(SeekFrom::Start(table_at)).and_then(|_| f.read_exact(&mut t)).map_err(|e| format!("Relecture de l’image impossible : {e}"))?;
    let (count, chunk) = (le(&t, 4, 4), le(&t, 8, 4));
    if chunk == 0 || chunk > 256 << 20 || count != (end - HEADER).div_ceil(chunk) || 12 + count * 20 > table_size {
        return odd();
    }
    f.seek(SeekFrom::Start(HEADER)).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; 1 << 20];
    for i in 0..count {
        let mut left = chunk.min(end - HEADER - i * chunk);
        let mut sha = Sha1::new();
        while left > 0 {
            tick((HEADER + i * chunk) as f64 * 100.0 / end as f64)?;
            let n = (left as usize).min(buf.len());
            if let Err(e) = f.read_exact(&mut buf[..n]) {
                return Ok(Verdict::Damaged(format!("Le disque n’a pas pu relire l’image ({e}).")));
            }
            sha.update(&buf[..n]);
            left -= n as u64;
        }
        let at = 12 + i as usize * 20;
        if sha.finalize()[..] != t[at..at + 20] {
            return Ok(Verdict::Damaged("Une partie de l’image ne correspond pas à ce qui a été écrit.".into()));
        }
    }
    Ok(Verdict::Good)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Data, list of files, then the checksums, as in a real image.
    fn image(chunk: u32) -> Vec<u8> {
        let body: Vec<u8> = (0..5000u32).map(|i| (i * 7) as u8).collect();
        let mut v = vec![0u8; HEADER as usize];
        v[..5].copy_from_slice(b"MSWIM");
        v[44] = 1;
        v.extend(&body);
        let end = v.len() as u64;
        v[48..50].copy_from_slice(&1000u16.to_le_bytes());
        v[56..64].copy_from_slice(&(end - 1000).to_le_bytes());
        v.extend(b"<xml/>");
        let at = v.len() as u64;
        let mut t = Vec::new();
        let sums: Vec<_> = body.chunks(chunk as usize).map(Sha1::digest).collect();
        t.extend((12 + 20 * sums.len() as u32).to_le_bytes());
        t.extend((sums.len() as u32).to_le_bytes());
        t.extend(chunk.to_le_bytes());
        sums.iter().for_each(|s| t.extend(s.iter()));
        v[124..126].copy_from_slice(&(t.len() as u16).to_le_bytes());
        v[132..140].copy_from_slice(&at.to_le_bytes());
        v.extend(t);
        v
    }

    #[test]
    fn a_changed_or_cut_image_is_seen() {
        let p = std::env::temp_dir().join(format!("toolityy_wim_{:08x}", rand::random::<u32>()));
        let run = |v: &[u8]| {
            std::fs::write(&p, v).unwrap();
            check(&p, &mut |_| Ok(())).unwrap()
        };
        let good = image(1024);
        assert_eq!(run(&good), Verdict::Good);
        let mut bad = good.clone();
        bad[3000] ^= 1;
        assert!(matches!(run(&bad), Verdict::Damaged(_)));
        assert!(matches!(run(&good[..good.len() - 1]), Verdict::Damaged(_)));
        assert!(matches!(run(b"rien"), Verdict::Damaged(_)));
        let mut none = good.clone();
        none[124..148].fill(0);
        assert!(matches!(run(&none), Verdict::Unknown(_)));
        std::fs::write(&p, &good).unwrap();
        assert!(check(&p, &mut |_| Err("stop".into())).is_err());
        let _ = std::fs::remove_file(&p);
    }
}
