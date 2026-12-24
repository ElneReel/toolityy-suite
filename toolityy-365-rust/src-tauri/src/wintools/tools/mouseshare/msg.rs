//! What two PC say to each other once the channel is encrypted. Anything unexpected is refused.

pub const CHUNK: usize = 60_000;
const NAME: usize = 64;

#[derive(Debug, Clone, PartialEq)]
pub enum Msg {
    /// First message of both sides. `side`: where the other PC is for the one who speaks, 0 for nowhere.
    Hello { name: String, side: u8 },
    Ping,
    /// The mouse comes in by this side; `pos` is the place along it.
    Enter { side: u8, pos: u16 },
    /// The mouse goes back.
    Leave { pos: u16 },
    /// This PC does not accept to be controlled.
    No,
    Move { dx: i16, dy: i16 },
    /// 0 left, 1 right, 2 middle, 3 and 4 side buttons.
    Button { b: u8, down: bool },
    Wheel { across: bool, delta: i16 },
    Key { vk: u8, scan: u16, ext: bool, down: bool },
    /// End of control: nothing stays pressed.
    Release,
    /// The user moved the other PC to this side of this one.
    Place { side: u8 },
    Text { size: u32 },
    Files { count: u16, size: u64 },
    File { size: u64, name: String },
    Data(Vec<u8>),
    End,
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        (n <= self.0.len()).then(|| { let (a, b) = self.0.split_at(n); self.0 = b; a })
    }
    fn u8(&mut self) -> Option<u8> { self.take(1).map(|b| b[0]) }
    fn u16(&mut self) -> Option<u16> { self.take(2).map(|b| u16::from_be_bytes(b.try_into().unwrap())) }
    fn u32(&mut self) -> Option<u32> { self.take(4).map(|b| u32::from_be_bytes(b.try_into().unwrap())) }
    fn u64(&mut self) -> Option<u64> { self.take(8).map(|b| u64::from_be_bytes(b.try_into().unwrap())) }
    fn flag(&mut self) -> Option<bool> { match self.u8()? { 0 => Some(false), 1 => Some(true), _ => None } }
    fn side(&mut self) -> Option<u8> { self.u8().filter(|s| *s <= 4) }
    fn text(&mut self, most: usize) -> Option<String> {
        let n = self.u16()? as usize;
        if n > most * 4 { return None; }
        String::from_utf8(self.take(n)?.to_vec()).ok().filter(|t| t.chars().count() <= most)
    }
}

fn text(out: &mut Vec<u8>, t: &str, most: usize) {
    let t: String = t.chars().take(most).collect();
    out.extend((t.len() as u16).to_be_bytes());
    out.extend(t.as_bytes());
}

impl Msg {
    pub fn encode(&self) -> Vec<u8> {
        let mut o = Vec::with_capacity(16);
        match self {
            Msg::Hello { name, side } => { o.extend([0, 1, *side]); text(&mut o, name, NAME); }
            Msg::Ping => o.push(1),
            Msg::Enter { side, pos } => { o.extend([2, *side]); o.extend(pos.to_be_bytes()); }
            Msg::Leave { pos } => { o.push(3); o.extend(pos.to_be_bytes()); }
            Msg::No => o.push(4),
            Msg::Move { dx, dy } => { o.push(5); o.extend(dx.to_be_bytes()); o.extend(dy.to_be_bytes()); }
            Msg::Button { b, down } => o.extend([6, *b, *down as u8]),
            Msg::Wheel { across, delta } => { o.extend([7, *across as u8]); o.extend(delta.to_be_bytes()); }
            Msg::Key { vk, scan, ext, down } => { o.extend([8, *vk]); o.extend(scan.to_be_bytes()); o.extend([*ext as u8, *down as u8]); }
            Msg::Release => o.push(9),
            Msg::Place { side } => o.extend([10, *side]),
            Msg::Text { size } => { o.push(11); o.extend(size.to_be_bytes()); }
            Msg::Files { count, size } => { o.push(12); o.extend(count.to_be_bytes()); o.extend(size.to_be_bytes()); }
            Msg::File { size, name } => { o.push(13); o.extend(size.to_be_bytes()); text(&mut o, name, 200); }
            Msg::Data(d) => { o.push(14); o.extend(d); }
            Msg::End => o.push(15),
        }
        o
    }

    /// None for anything that is not exactly a message.
    pub fn decode(b: &[u8]) -> Option<Msg> {
        let mut r = Reader(b);
        let m = match r.u8()? {
            0 => { if r.u8()? != 1 { return None; } Msg::Hello { side: r.side()?, name: r.text(NAME)? } }
            1 => Msg::Ping,
            2 => Msg::Enter { side: r.side().filter(|s| *s > 0)?, pos: r.u16()? },
            3 => Msg::Leave { pos: r.u16()? },
            4 => Msg::No,
            5 => Msg::Move { dx: r.u16()? as i16, dy: r.u16()? as i16 },
            6 => Msg::Button { b: r.u8().filter(|b| *b < 5)?, down: r.flag()? },
            7 => Msg::Wheel { across: r.flag()?, delta: r.u16()? as i16 },
            8 => Msg::Key { vk: r.u8().filter(|k| (1..255).contains(k))?, scan: r.u16()?, ext: r.flag()?, down: r.flag()? },
            9 => Msg::Release,
            10 => Msg::Place { side: r.side()? },
            11 => Msg::Text { size: r.u32()? },
            12 => Msg::Files { count: r.u16()?, size: r.u64()? },
            13 => Msg::File { size: r.u64()?, name: r.text(200)? },
            14 => { let n = r.0.len(); if n == 0 || n > CHUNK { return None; } Msg::Data(r.take(n)?.to_vec()) }
            15 => Msg::End,
            _ => return None,
        };
        r.0.is_empty().then_some(m)
    }

    /// Big transfers wait behind the mouse and the keyboard.
    pub fn is_bulk(&self) -> bool {
        matches!(self, Msg::Text { .. } | Msg::Files { .. } | Msg::File { .. } | Msg::Data(_) | Msg::End)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_and_nothing_else() {
        let all = [
            Msg::Hello { name: "PC de Zoé".into(), side: 2 }, Msg::Ping, Msg::Enter { side: 1, pos: 65535 }, Msg::Leave { pos: 3 }, Msg::No, Msg::Move { dx: -5, dy: 300 }, Msg::Button { b: 4, down: true }, Msg::Wheel { across: true, delta: -120 },
            Msg::Key { vk: 65, scan: 30, ext: false, down: true }, Msg::Release, Msg::Place { side: 0 }, Msg::Text { size: 9 }, Msg::Files { count: 2, size: 1 << 40 }, Msg::File { size: 7, name: "é.txt".into() }, Msg::Data(vec![1, 2]), Msg::End,
        ];
        for m in all {
            let b = m.encode();
            assert_eq!(Msg::decode(&b).as_ref(), Some(&m));
            if !matches!(m, Msg::Data(_)) {
                for n in 0..b.len() { assert_eq!(Msg::decode(&b[..n]), None, "{m:?} {n}"); }
                assert_eq!(Msg::decode(&[&b[..], &[0]].concat()), None, "{m:?}");
            }
        }
        for b in [&[2u8, 0, 0, 0][..], &[2, 5, 0, 0], &[6, 5, 1], &[6, 0, 2], &[8, 0, 0, 0, 0, 0], &[8, 255, 0, 0, 0, 0], &[14], &[16], &[0, 2, 0, 0, 0], &[0, 1, 0, 0, 2, 0xFF, 0xFF], &[]] { assert_eq!(Msg::decode(b), None, "{b:?}"); }
        assert_eq!(Msg::decode(&[&[14u8][..], &vec![0; CHUNK + 1]].concat()), None);
        use rand::{Rng, RngCore};
        let mut r = rand::thread_rng();
        for _ in 0..20_000 { let mut b = vec![0u8; r.gen_range(0..40)]; r.fill_bytes(&mut b); if let Some(x) = b.first_mut() { *x %= 17; } Msg::decode(&b); }
    }
}
