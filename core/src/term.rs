//! Just enough of the terminal language: escape sequences in shell output,
//! the replay buffer and its safe starting point. No I/O here.

use std::collections::VecDeque;

pub const REPLAY_LIMIT: usize = 4 << 20;
/// Longest sequence that is still collected across chunks.
const MAX_SEQUENCE: usize = 32 << 10;
const ESC: u8 = 0x1b;

enum Seq<'a> {
    Csi { params: &'a [u8], last: u8 },
    Osc(&'a [u8]),
    Dcs(&'a [u8]),
    Other(&'a [u8]),
}

/// Parses the sequence at `b[0] == ESC`. `None` means more bytes are needed.
fn sequence(b: &[u8]) -> Option<(Seq<'_>, usize)> {
    let kind = *b.get(1)?;
    match kind {
        ESC => Some((Seq::Other(&[]), 1)),
        b'[' => {
            let end = 2 + b[2..].iter().position(|c| !(0x20..=0x3f).contains(c))?;
            let params = &b[2..end];
            let last = b[end];
            // A control byte here means the sequence was cut short.
            let len = if (0x40..=0x7e).contains(&last) {
                end + 1
            } else {
                end
            };
            Some((Seq::Csi { params, last }, len))
        }
        b']' | b'P' | b'X' | b'^' | b'_' => {
            let at = 2 + b[2..]
                .iter()
                .position(|&c| c == ESC || c == 0x18 || c == 0x1a || (kind == b']' && c == 7))?;
            let body = &b[2..at];
            let len = match b[at] {
                ESC if *b.get(at + 1)? == b'\\' => at + 2,
                ESC => return Some((Seq::Other(&b[..at]), at)),
                _ => at + 1,
            };
            let seq = match kind {
                b']' => Seq::Osc(body),
                b'P' => Seq::Dcs(body),
                _ => Seq::Other(body),
            };
            Some((seq, len))
        }
        _ => {
            let end = 1 + b[1..].iter().position(|c| !(0x20..=0x2f).contains(c))?;
            Some((Seq::Other(&b[1..=end]), end + 1))
        }
    }
}

/// Terminal modes that must be set again when the replay is cut at the front.
const MODES: [u16; 8] = [1, 25, 1000, 1002, 1003, 1006, 1049, 2004];

/// Reads shell output as it streams by.
#[derive(Default)]
pub struct Scanner {
    carry: Vec<u8>,
    /// Which of `MODES` differ from the terminal's defaults.
    changed: [bool; MODES.len()],
}

impl Scanner {
    /// Calls `osc` with the payload of every OSC sequence.
    pub fn feed(&mut self, data: &[u8], mut osc: impl FnMut(&[u8])) {
        let mut joined = std::mem::take(&mut self.carry);
        let buf = if joined.is_empty() {
            data
        } else {
            joined.extend_from_slice(data);
            &joined
        };
        let mut i = 0;
        while let Some(at) = buf[i..].iter().position(|&c| c == ESC) {
            let start = i + at;
            let Some((seq, len)) = sequence(&buf[start..]) else {
                if buf.len() - start <= MAX_SEQUENCE {
                    self.carry = buf[start..].to_vec();
                    return;
                }
                i = start + 1;
                continue;
            };
            match seq {
                Seq::Osc(body) => osc(body),
                Seq::Csi {
                    params,
                    last: last @ (b'h' | b'l'),
                } => self.set_modes(params, last),
                Seq::Other(b"c") => self.changed = Default::default(),
                _ => {}
            }
            i = start + len;
        }
    }

    fn set_modes(&mut self, params: &[u8], last: u8) {
        let Some(list) = params.strip_prefix(b"?") else {
            return;
        };
        for part in list.split(|&c| c == b';') {
            let Some(mode) = std::str::from_utf8(part).ok().and_then(|s| s.parse().ok()) else {
                continue;
            };
            let mode = if matches!(mode, 47u16 | 1047) {
                1049
            } else {
                mode
            };
            if let Some(i) = MODES.iter().position(|&m| m == mode) {
                // Only the cursor (25) is on by default.
                self.changed[i] = (last == b'h') != (mode == 25);
            }
        }
    }

    pub fn alternate_screen(&self) -> bool {
        self.switched(1049)
    }

    /// The program in front wants pasted text marked as such.
    pub fn marks_pastes(&self) -> bool {
        self.switched(2004)
    }

    /// Is `mode` other than the terminal has it by default?
    fn switched(&self, mode: u16) -> bool {
        MODES
            .iter()
            .zip(self.changed)
            .any(|(&m, on)| m == mode && on)
    }

    fn mode_prefix(&self) -> Vec<u8> {
        let mut out = Vec::new();
        for (&mode, changed) in MODES.iter().zip(self.changed) {
            if changed {
                let last = if mode == 25 { 'l' } else { 'h' };
                out.extend_from_slice(format!("\x1b[?{mode}{last}").as_bytes());
            }
        }
        out
    }
}

/// ConPTY asks where the cursor is before it lets the shell start. Takes that
/// question out of `data`, and says whether it was there.
pub fn take_cursor_query(data: &mut Vec<u8>) -> bool {
    const ASK: &[u8] = b"\x1b[6n";
    let Some(at) = data.windows(ASK.len()).position(|w| w == ASK) else {
        return false;
    };
    data.drain(at..at + ASK.len());
    true
}

/// What a shell tells the core about itself.
#[derive(Debug, PartialEq)]
pub enum Report {
    /// At a prompt, from our integration.
    Prompt { cwd: String },
    /// A command starts. Empty when the shell kept it private.
    Command(String),
    /// A plain OSC 7, from shells without our integration.
    Folder { host: String, path: String },
}

/// Reads an OSC payload. Our own reports must carry the shell's nonce, so
/// that printing a file cannot fake a command or a folder.
pub fn report(osc: &[u8], nonce: &str) -> Option<Report> {
    let text = std::str::from_utf8(osc).ok()?;
    if let Some(url) = text.strip_prefix("7;file://") {
        let slash = url.find('/')?;
        return Some(Report::Folder {
            host: url[..slash].to_owned(),
            path: percent_decode(&url[slash..])?,
        });
    }
    let mut parts = text.strip_prefix("6973;")?.splitn(3, ';');
    let (from, kind, value) = (parts.next()?, parts.next()?, parts.next()?);
    if from != nonce {
        return None;
    }
    match kind {
        "P" => Some(Report::Prompt {
            cwd: unescape(value),
        }),
        "C" => Some(Report::Command(unescape(value))),
        // The folder alone, unescaped, from a shell that reports no commands
        // (cmd, whose prompt cannot escape).
        "W" => Some(Report::Folder {
            host: String::new(),
            path: value.to_owned(),
        }),
        _ => None,
    }
}

fn unescape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        out.push(match c {
            '\\' => match chars.next() {
                Some('n') => '\n',
                Some(other) => other,
                None => break,
            },
            c => c,
        });
    }
    out
}

fn percent_decode(s: &str) -> Option<String> {
    let mut parts = s.split('%');
    let mut out = parts.next()?.as_bytes().to_vec();
    for part in parts {
        let hex = part.get(..2)?;
        out.push(u8::from_str_radix(hex, 16).ok()?);
        out.extend_from_slice(&part.as_bytes()[2..]);
    }
    String::from_utf8(out).ok()
}

/// Where the bytes that were cut off a replay left the terminal. A string, which
/// a picture is, may be megabytes long and hold newlines of its own.
#[derive(Default, Clone, Copy, PartialEq, Debug)]
enum Open {
    #[default]
    Nothing,
    /// The escape, whose next byte says what it starts.
    Escape,
    /// An OSC string, which a bell ends too.
    Osc,
    /// A DCS, SOS, PM or APC string.
    Dcs,
}

impl Open {
    fn ends_at(self, c: u8) -> bool {
        matches!(c, ESC | 0x18 | 0x1a) || (self == Open::Osc && c == 7)
    }

    fn follow(&mut self, mut gone: &[u8]) {
        // Only the last escape can have started a string that is still open.
        if let Some(at) = gone.iter().rposition(|&c| c == ESC) {
            *self = Open::Escape;
            gone = &gone[at + 1..];
        }
        if *self == Open::Escape {
            let Some((&kind, rest)) = gone.split_first() else {
                return;
            };
            *self = match kind {
                b']' => Open::Osc,
                b'P' | b'X' | b'^' | b'_' => Open::Dcs,
                _ => Open::Nothing,
            };
            gone = rest;
        }
        if *self != Open::Nothing && gone.iter().any(|&c| self.ends_at(c)) {
            *self = Open::Nothing;
        }
    }
}

/// The last `REPLAY_LIMIT` bytes of a chat's output.
#[derive(Default)]
pub struct Replay {
    bytes: VecDeque<u8>,
    cut: bool,
    /// What the first byte is in the middle of.
    open: Open,
}

impl Replay {
    pub fn push(&mut self, data: &[u8]) {
        let skipped = data.len().saturating_sub(REPLAY_LIMIT);
        let (gone, data) = data.split_at(skipped);
        let over = (self.bytes.len() + data.len()).saturating_sub(REPLAY_LIMIT);
        if over > 0 {
            let (a, b) = self.bytes.as_slices();
            let first = over.min(a.len());
            self.open.follow(&a[..first]);
            self.open.follow(&b[..over - first]);
            self.bytes.drain(..over);
        }
        self.open.follow(gone);
        self.cut |= over > 0 || skipped > 0;
        self.bytes.extend(data);
    }

    /// What a fresh terminal needs to show this chat. It starts with a full
    /// reset, so it may also be sent to a terminal that already has content.
    /// `answered` removes questions to the terminal that were already answered
    /// once, so that a window does not type the answers into the shell again.
    /// What writes the clipboard is removed always: old output must not replace
    /// what is on it now.
    pub fn snapshot(&self, scanner: &Scanner, answered: bool) -> Vec<u8> {
        let (a, b) = self.bytes.as_slices();
        let all = [a, b].concat();
        let mut out = b"\x1bc".to_vec();
        let mut rest = &all[..];
        if self.cut {
            out.extend(scanner.mode_prefix());
            let mut open = self.open;
            if open == Open::Escape {
                open.follow(&rest[..rest.len().min(1)]);
                if open != Open::Nothing {
                    rest = &rest[1..];
                }
            }
            if matches!(open, Open::Osc | Open::Dcs) {
                match after_string(rest, open) {
                    Some(at) => rest = &rest[at..],
                    // Its end is still to come: the terminal is put in a string
                    // that it knows nothing of, and swallows the rest.
                    None => {
                        out.extend_from_slice(match open {
                            Open::Osc => b"\x1b]999;",
                            _ => b"\x1bP999{",
                        });
                        rest = &[];
                    }
                }
            } else {
                rest = &rest[safe_start(rest)..];
            }
        }
        strip(rest, answered, &mut out);
        out
    }
}

/// Where text goes on after the string that `b` starts in the middle of.
fn after_string(b: &[u8], open: Open) -> Option<usize> {
    let at = b.iter().position(|&c| open.ends_at(c))?;
    Some(match b[at] {
        ESC if b.get(at + 1) == Some(&b'\\') => at + 2,
        // Another sequence cuts it short, and is kept.
        ESC => at,
        _ => at + 1,
    })
}

/// An offset that is not inside an escape sequence or a UTF-8 character:
/// after a newline, or at the start of a sequence.
fn safe_start(b: &[u8]) -> usize {
    for (i, &c) in b.iter().enumerate() {
        if c == b'\n' {
            return i + 1;
        }
        if c == ESC && b.get(i + 1) != Some(&b'\\') {
            return i;
        }
    }
    b.iter().position(|&c| c & 0xc0 != 0x80).unwrap_or(b.len())
}

/// OSC 52. xterm.js also reads its number with leading zeros, and acts on one
/// that the next sequence cuts short.
fn writes_clipboard(sequence: &[u8]) -> bool {
    sequence.strip_prefix(b"\x1b]").is_some_and(|mut body| {
        while let Some(rest) = body.strip_prefix(b"0") {
            body = rest;
        }
        body.starts_with(b"52;")
    })
}

/// Sequences that make a terminal answer, or act outside its screen.
fn is_replayable(seq: &Seq) -> bool {
    match seq {
        Seq::Csi { params, last } => !match last {
            b'c' | b'n' => true,
            b'p' => params.ends_with(b"$"),
            // What pictures can be drawn (XTSMGRAPHICS).
            b'S' => params.starts_with(b"?"),
            b'q' => params.starts_with(b">"),
            b'u' => params.starts_with(b"?"),
            // The size of the window and of a cell, which programs that draw pictures ask.
            b't' => {
                let first = params.split(|&c| c == b';' || c == b':').next();
                let first = first.and_then(|p| std::str::from_utf8(p).ok()?.parse().ok());
                matches!(first, Some(14u16 | 16 | 18))
            }
            _ => false,
        },
        Seq::Osc(body) => {
            !(body.ends_with(b";?") || [&b"9;"[..], b"777;"].iter().any(|p| body.starts_with(p)))
        }
        Seq::Dcs(body) => !(body.starts_with(b"$q") || body.starts_with(b"+q")),
        Seq::Other(body) => *body != b"Z",
    }
}

fn strip(mut b: &[u8], answered: bool, out: &mut Vec<u8>) {
    while let Some(at) = b.iter().position(|&c| c == ESC) {
        out.extend_from_slice(&b[..at]);
        b = &b[at..];
        let Some((seq, len)) = sequence(b) else {
            break;
        };
        if !writes_clipboard(&b[..len]) && (!answered || is_replayable(&seq)) {
            out.extend_from_slice(&b[..len]);
        }
        b = &b[len..];
    }
    out.extend_from_slice(b);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn oscs(scanner: &mut Scanner, pieces: &[&[u8]]) -> Vec<Vec<u8>> {
        let mut got = Vec::new();
        for p in pieces {
            scanner.feed(p, |o| got.push(o.to_vec()));
        }
        got
    }

    #[test]
    fn sequences_split_across_chunks() {
        let mut s = Scanner::default();
        let got = oscs(
            &mut s,
            &[b"a\x1b", b"]7;file://h/x\x1b", b"\\b\x1b]1;y\x07"],
        );
        assert_eq!(got, [b"7;file://h/x".to_vec(), b"1;y".to_vec()]);
        let mut s = Scanner::default();
        oscs(&mut s, &[b"\x1b[?10", b"49;2004h\x1b[?25l"]);
        assert!(s.alternate_screen());
        assert_eq!(s.mode_prefix(), b"\x1b[?25l\x1b[?1049h\x1b[?2004h");
        oscs(&mut s, &[b"\x1b[?1049l\x1b[?25h\x1b[?2004l"]);
        assert_eq!(s.mode_prefix(), b"");
    }

    #[test]
    fn reports_need_the_nonce() {
        let command = report(b"6973;n1;C;echo a\\\\b\\n;c", "n1");
        assert_eq!(command, Some(Report::Command("echo a\\b\n;c".into())));
        assert_eq!(report(b"6973;n2;P;/tmp", "n1"), None);
        let folder = Report::Folder {
            host: "me".into(),
            path: "/a b%".into(),
        };
        assert_eq!(report(b"7;file://me/a%20b%25", "n1"), Some(folder));
        assert_eq!(report(b"7;file://me/%zz", "n1"), None);
        assert_eq!(report(b"0;title", "n1"), None);
    }

    #[test]
    fn folder_alone_is_taken_as_written() {
        let report = report(br"6973;n1;W;C:\new\a;b", "n1");
        let folder = Report::Folder {
            host: String::new(),
            path: r"C:\new\a;b".into(),
        };
        assert_eq!(report, Some(folder));
    }

    #[test]
    fn cursor_query_is_taken_out_once_found() {
        let mut data = b"\x1b[?25l\x1b[6nrest".to_vec();
        assert!(take_cursor_query(&mut data));
        assert_eq!(data, b"\x1b[?25lrest");
        assert!(!take_cursor_query(&mut data));
    }

    #[test]
    fn endless_sequence_does_not_grow() {
        let mut s = Scanner::default();
        oscs(&mut s, &[b"\x1b]", &vec![b'x'; MAX_SEQUENCE * 2], b"y"]);
        assert!(s.carry.len() <= MAX_SEQUENCE);
        assert_eq!(oscs(&mut s, &[b"\x1b]2;t\x07"]), [b"2;t".to_vec()]);
    }

    #[test]
    fn replay_keeps_the_newest_bytes() {
        let mut r = Replay::default();
        r.push(b"hello");
        assert_eq!(r.snapshot(&Scanner::default(), true), b"\x1bchello");
        r.push(&vec![b'a'; REPLAY_LIMIT]);
        r.push(b"\nend");
        assert_eq!(r.bytes.len(), REPLAY_LIMIT);
        assert_eq!(r.snapshot(&Scanner::default(), true), b"\x1bcend");
    }

    #[test]
    fn cut_replay_starts_at_a_boundary() {
        assert_eq!(safe_start(b"1;31mred\nnext"), 9);
        assert_eq!(safe_start(b"1;31mred\x1b[0m\n"), 8);
        assert_eq!(safe_start(b"title\x1b\\ok\n"), 10, "ST is not a start");
        assert_eq!(safe_start("ééé".as_bytes()), 0);
        assert_eq!(safe_start(&"ééé".as_bytes()[1..]), 1, "mid character");
    }

    /// A Sixel picture of about `size` bytes. Its newlines mean nothing to it.
    fn picture(size: usize) -> Vec<u8> {
        let mut out = b"\x1bP0;1q\"1;1;800;600#0;2;100;0;0\n".to_vec();
        while out.len() < size {
            out.extend_from_slice(b"#0!800~-\n");
        }
        out.extend_from_slice(b"\x1b\\");
        out
    }

    /// Feeds `data` as the shell would, in pieces.
    fn replayed(data: &[u8]) -> Vec<u8> {
        let (mut scanner, mut replay) = (Scanner::default(), Replay::default());
        for piece in data.chunks(64 << 10) {
            scanner.feed(piece, |_| {});
            replay.push(piece);
        }
        assert!(scanner.carry.len() <= MAX_SEQUENCE);
        replay.snapshot(&scanner, true)
    }

    #[test]
    fn a_long_picture_passes_whole() {
        let sent = [b"before\r\n", &picture(1 << 20)[..], b"\r\nprompt$ "].concat();
        assert_eq!(replayed(&sent), [b"\x1bc", &sent[..]].concat());
    }

    #[test]
    fn a_replay_cut_inside_a_picture_starts_after_it() {
        let after: &[u8] = b"\r\nprompt$ ";
        let iterm = [
            b"\x1b]1337;File=inline=1:".to_vec(),
            b"iVBORw0K\n".repeat(200_000),
            b"\x07".to_vec(),
        ]
        .concat();
        // Wherever the cut falls: on the escape, on the byte after it, or far inside.
        for picture in [picture(1 << 20), iterm] {
            for kept in [picture.len() - 1, picture.len() - 2, picture.len() / 2, 3] {
                let text = vec![b'.'; REPLAY_LIMIT - kept - after.len()];
                let out = replayed(&[b"old\n", &picture[..], after, &text].concat());
                assert_eq!(out, [b"\x1bc", after, &text].concat(), "{kept}");
            }
        }
    }

    #[test]
    fn a_replay_of_the_middle_of_a_picture_prints_nothing_of_it() {
        let mut unfinished = picture(REPLAY_LIMIT + 100);
        unfinished.truncate(unfinished.len() - 2);
        // The rest is still to come, and the terminal waits for it inside a string.
        assert_eq!(replayed(&unfinished), b"\x1bc\x1bP999{");
        let iterm = [b"\x1b]1337;File=inline=1:", &vec![b'A'; REPLAY_LIMIT][..]].concat();
        assert_eq!(replayed(&iterm), b"\x1bc\x1b]999;");
    }

    #[test]
    fn replay_does_not_ask_what_pictures_can_be_drawn() {
        let asks: &[u8] = b"\x1b[?1;1S\x1b[?2;1;0S\x1b[14;0t\x1b[016t\x1b[18t";
        let keeps: &[u8] = b"\x1b[3S\x1b[22;0t";
        let mut r = Replay::default();
        r.push(asks);
        r.push(keeps);
        let out = r.snapshot(&Scanner::default(), true);
        assert_eq!(out, [b"\x1bc", keeps].concat());
    }

    #[test]
    fn replay_does_not_ask_the_terminal_again() {
        let asks: &[u8] = b"a\x1b[6n\x1b[c\x1b[>0q\x1b]11;?\x07\x1bP+q544e\x1b\\b";
        let keeps: &[u8] = b"\x1b[31m\x1b[2 q\x1b]0;title\x07\x1b(B\x1b[u";
        let mut r = Replay::default();
        r.push(asks);
        r.push(b"\x1b]52;c;eA==\x07");
        r.push(keeps);
        let s = Scanner::default();
        assert_eq!(r.snapshot(&s, true), [b"\x1bcab", keeps].concat());
        // The first window still gets the questions, but not what writes the clipboard.
        assert_eq!(r.snapshot(&s, false), [b"\x1bc", asks, keeps].concat());
    }

    #[test]
    fn no_replay_writes_the_clipboard() {
        let mut r = Replay::default();
        r.push(b"a\x1b]52;c;eA==\x1b\\b\x1b]052;;eA==\x07c");
        // Cut short by the next sequence, and wrapped for tmux.
        r.push(b"\x1b]52;c;eA==\x1b[md\x1bPtmux;\x1b\x1b]52;c;eA==\x07\x1b\\e");
        for answered in [false, true] {
            let out = r.snapshot(&Scanner::default(), answered);
            assert_eq!(out, b"\x1bcabc\x1b[md\x1bPtmux;\x1b\x1b\\e");
        }
    }
}
