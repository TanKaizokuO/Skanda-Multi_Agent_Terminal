//! macOS, all that needs no Mac: places, keys, which window is which, and what
//! the two processes of `mac.rs` say to each other. Tested on every system.

// Only the tests use it elsewhere.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use super::{Fail, Rect, Window};
use serde::{Deserialize, Serialize};
use std::ffi::OsStr;

/// Switches it on for somebody who tries it, until it has been tried enough.
pub const TRY: &str = "SKANDA_TRY_MAC_DESKTOP";

/// The gate: nothing else of macOS is asked or done before.
pub fn tried(value: Option<&OsStr>) -> Result<(), Fail> {
    if value.is_some_and(|v| v == "1") {
        Ok(())
    } else {
        Err("Skanda cannot do this on macOS yet. It can on Linux, with Sway or X11.".into())
    }
}

/// What the user has to allow first, if anything.
pub fn missing(events: bool, pictures: bool) -> Option<Fail> {
    let what = match (events, pictures) {
        (true, true) => return None,
        (false, true) => "Accessibility",
        (true, false) => "Screen & System Audio Recording",
        (false, false) => "both Accessibility and Screen & System Audio Recording",
    };
    Some(format!(
        "macOS does not let Skanda do this. Open System Settings, Privacy & Security, and allow \
         Skanda under {what}. Then log out and in again, as a part of Skanda goes on without its \
         window and learns of it only when it starts."
    ))
}

/// Who asks, and who knows: see `mac.rs`.
#[derive(Debug, PartialEq, Serialize, Deserialize)]
pub enum Ask {
    /// The process that gets the keys.
    Front,
    /// The window that a click there reaches.
    Under(i32, i32),
    Layout,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
pub enum Said {
    /// The mark is on every screen; whether the stop key works.
    Ready(bool),
    /// The mark is still there.
    Seen,
    Stop,
    Broken(String),
    Front(Option<u32>),
    Under(u32),
    Layout(Layout),
}

/// From a side in points to the whole numbers that all else counts in.
pub fn rect(x: f64, y: f64, w: f64, h: f64) -> Rect {
    let (left, top) = (x.round() as i32, y.round() as i32);
    Rect {
        x: left,
        y: top,
        w: (x + w).round() as i32 - left,
        h: (y + h).round() as i32 - top,
    }
}

/// The middle of a point, so that none lies on the edge between two screens.
pub fn middle(x: i32, y: i32) -> (f64, f64) {
    (f64::from(x) + 0.5, f64::from(y) + 0.5)
}

/// The same place for AppKit, which counts up from the bottom of the main
/// screen where the rest of macOS counts down from its top.
pub fn upward((x, y): (f64, f64), main_height: f64) -> (f64, f64) {
    (x, main_height - y)
}

/// The dots of a picture of `part`, when a point is that many dots wide.
pub fn dots(part: &Rect, scale: f64) -> (usize, usize) {
    let side = |points: i32| (f64::from(points) * scale).round().max(1.0) as usize;
    (side(part.w), side(part.h))
}

/// A line of the window list of macOS.
#[derive(Debug, Clone)]
pub struct Entry {
    pub id: u32,
    pub pid: u32,
    /// 0 for the windows of apps, more for what lies above them.
    pub layer: i32,
    pub clear: bool,
    pub app: String,
    pub title: String,
    pub rect: Rect,
}

impl Entry {
    pub fn window(&self, focused: bool, shown: bool) -> Window {
        Window {
            id: self.id.into(),
            title: self.title.clone(),
            app: self.app.clone(),
            pid: Some(self.pid),
            rect: self.rect,
            focused,
            shown,
        }
    }
}

/// The Dock and the menu bar lie from here on.
const DOCK: i32 = 20;
const MENU_BAR: i32 = 24;
/// Dialogs that hold up their app.
const MODAL: i32 = 8;

/// The windows that programs have. Both lists go from front to back, as macOS
/// gives them, and `front` is the process that gets the keys.
pub fn windows(shown: &[Entry], all: &[Entry], front: Option<u32>) -> Vec<Window> {
    let of = |e: &&Entry| Some(e.pid) == front && !e.clear;
    let usual = shown
        .iter()
        .find(|e| of(e) && (e.layer == 0 || e.layer == MODAL));
    let focused = usual.or(shown.iter().find(of)).map(|e| e.id);
    let listed = shown
        .iter()
        .filter(|e| (0..DOCK).contains(&e.layer) && !e.clear || Some(e.id) == focused);
    let mut windows: Vec<Window> = listed
        .map(|e| e.window(Some(e.id) == focused, true))
        .collect();
    // Programs keep many windows that were never shown. Those have no title.
    let hidden = all.iter().filter(|e| {
        e.layer == 0 && !e.title.is_empty() && !shown.iter().any(|shown| shown.id == e.id)
    });
    windows.extend(hidden.map(|e| e.window(false, false)));
    windows
}

/// The window that a click reaches, by its number. The menu bar is that of the
/// app in front, though the system draws it: Skanda's own must be refused too.
pub fn hit(id: u32, shown: &[Entry], front: Option<u32>) -> Option<Window> {
    let found = shown.iter().find(|e| e.id == id)?;
    let mut window = found.window(false, true);
    if found.layer == MENU_BAR {
        // Without an app it is not known whose it is.
        window.pid = Some(front?);
        let app = shown.iter().find(|e| Some(e.pid) == front);
        window.app = app.map(|e| e.app.clone()).unwrap_or_default();
    }
    Some(window)
}

/// What the session says of itself. `None` is a word that is not there.
pub struct Session {
    /// In front of the user, and not behind another one's.
    pub on_console: Option<bool>,
    /// macOS leaves it out while nothing is locked.
    pub locked: Option<bool>,
}

/// The word for the lock is in no documentation, so the cover that the lock
/// puts on the screens counts too.
pub fn locked(session: Option<Session>, shown: &[Entry], screens: &[Rect]) -> bool {
    let Some(session) = session else {
        return true;
    };
    let covered = shown.iter().any(|e| {
        let covers = |s: &Rect| e.rect.meet(s) == Some(*s);
        e.app == "loginwindow" && !e.clear && screens.iter().any(covers)
    });
    session.on_console != Some(true) || session.locked == Some(true) || covered
}

/// Whether every screen shows a window of this process, whole.
pub fn marked(shown: &[Entry], pid: u32, screens: &[Rect]) -> bool {
    let marks = |s: &Rect| {
        let mut own = shown.iter().filter(|e| e.pid == pid && !e.clear);
        own.any(|e| e.rect.meet(s) == Some(e.rect))
    };
    !screens.is_empty() && screens.iter().all(marks)
}

/// The characters of the keyboard layout in use: key, with Shift, character.
#[derive(Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Layout(pub Vec<(u16, bool, char)>);

/// The keys that layouts put characters on, without the number pad.
pub fn character_keys() -> impl Iterator<Item = u16> {
    (0..=0x32).chain([0x5d, 0x5e])
}

/// Marks a character that goes out as itself and not as a key.
const TEXT: u32 = 1 << 31;

/// Keys that are the same in every layout, by their keysyms (`Events.h`).
const FIXED: [(u32, u16); 31] = [
    (0xff0d, 0x24),
    (0xff09, 0x30),
    (0x20, 0x31),
    (0xff08, 0x33),
    (0xff1b, 0x35),
    (0xffeb, 0x37),
    (0xffe1, 0x38),
    (0xffe9, 0x3a),
    (0xffe3, 0x3b),
    // Where other keyboards have Insert, those of Apple have Help.
    (0xff63, 0x72),
    (0xff50, 0x73),
    (0xff55, 0x74),
    (0xffff, 0x75),
    (0xff57, 0x77),
    (0xff56, 0x79),
    (0xff51, 0x7b),
    (0xff53, 0x7c),
    (0xff54, 0x7d),
    (0xff52, 0x7e),
    (0xffbe, 0x7a),
    (0xffbf, 0x78),
    (0xffc0, 0x63),
    (0xffc1, 0x76),
    (0xffc2, 0x60),
    (0xffc3, 0x61),
    (0xffc4, 0x62),
    (0xffc5, 0x64),
    (0xffc6, 0x65),
    (0xffc7, 0x6d),
    (0xffc8, 0x67),
    (0xffc9, 0x6f),
];

/// The key for a keysym, and whether it needs Shift. A character that is not
/// on the keyboard stands for itself.
pub fn key(sym: u32, layout: &Layout) -> Result<(u32, bool), Fail> {
    if let Some((_, key)) = FIXED.iter().find(|(s, _)| *s == sym) {
        return Ok(((*key).into(), false));
    }
    let c = match sym {
        0x20..=0xff => char::from_u32(sym),
        0x0100_0000..=0x0110_ffff => char::from_u32(sym - 0x0100_0000),
        _ => None,
    };
    let c = c.ok_or("This keyboard has no such key.")?;
    let on = |shift: bool| layout.0.iter().find(|(_, s, at)| *s == shift && *at == c);
    Ok(match on(false).or(on(true)) {
        Some((key, shift, _)) => ((*key).into(), *shift),
        None => (TEXT | c as u32, false),
    })
}

/// What one press sends: the number of a key, or a character.
#[derive(Debug, PartialEq)]
pub enum Press {
    Key(u16),
    Text(char),
}

/// Held with Ctrl, Option or Command, a character alone would be taken for the
/// key with the number 0, which is an A: then it is refused.
pub fn press(key: u32, down: bool, mods: u32) -> Result<Press, Fail> {
    if key & TEXT == 0 {
        return Ok(Press::Key(key as u16));
    }
    if down && mods & (4 | 8 | 64) != 0 {
        return Err("The keyboard layout in use has no key for this character.".into());
    }
    let c = char::from_u32(key & !TEXT);
    Ok(Press::Text(c.ok_or("That is no character.")?))
}

/// The flags of an event (`IOLLEvent.h`), from the masks of X11 that are held.
/// Arrows and the like carry two of their own, as from a real keyboard.
pub fn flags(key: u16, mods: u32) -> u64 {
    let held = [
        (1, 0x0002_0000),
        (4, 0x0004_0000),
        (8, 0x0008_0000),
        (64, 0x0010_0000),
    ];
    let held = held.iter().filter(|(mask, _)| mods & mask != 0);
    let held = held.fold(0, |all, (_, flag)| all | flag);
    let (pad, function) = (0x0020_0000, 0x0080_0000);
    held | match key {
        0x7b..=0x7e => pad | function,
        0x60..=0x65 | 0x67 | 0x6d | 0x6f | 0x72..=0x7a => function,
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: u32, pid: u32, layer: i32, app: &str, rect: Rect) -> Entry {
        Entry {
            id,
            pid,
            layer,
            clear: false,
            app: app.into(),
            title: format!("title {id}"),
            rect,
        }
    }

    const MAIN: Rect = Rect {
        x: 0,
        y: 0,
        w: 1512,
        h: 982,
    };
    const LEFT: Rect = Rect {
        x: -1920,
        y: -98,
        w: 1920,
        h: 1080,
    };

    #[test]
    fn only_the_one_word_opens_the_gate() {
        assert_eq!(tried(Some(OsStr::new("1"))), Ok(()));
        for closed in [None, Some(""), Some("0"), Some("true"), Some("1 ")] {
            let said = tried(closed.map(OsStr::new)).unwrap_err();
            assert!(said.contains("cannot do this on macOS yet"), "{said}");
        }
    }

    #[test]
    fn a_missing_permission_is_named() {
        assert_eq!(missing(true, true), None);
        let (events, pictures) = ("Accessibility", "Screen & System Audio Recording");
        let said = missing(false, true).unwrap();
        assert!(said.contains(events) && !said.contains(pictures), "{said}");
        let said = missing(true, false).unwrap();
        assert!(!said.contains(events) && said.contains(pictures), "{said}");
        let said = missing(false, false).unwrap();
        assert!(said.contains(events) && said.contains(pictures), "{said}");
    }

    #[test]
    fn places_are_turned_over_for_appkit() {
        // The first point of the main screen is the highest one of AppKit.
        assert_eq!(upward(middle(0, 0), 982.0), (0.5, 981.5));
        assert_eq!(upward(middle(1511, 981), 982.0), (1511.5, 0.5));
        // A screen to the left that reaches higher and has negative places.
        assert_eq!(upward(middle(-1920, -98), 982.0), (-1919.5, 1079.5));
        assert_eq!(upward(middle(-1, 981), 982.0), (-0.5, 0.5));
    }

    #[test]
    fn a_picture_of_a_retina_screen_has_more_dots_than_points() {
        assert_eq!(dots(&MAIN, 2.0), (3024, 1964));
        assert_eq!(dots(&LEFT, 1.0), (1920, 1080));
        assert_eq!(dots(&rect(3.0, 3.0, 0.2, 7.0), 1.5), (1, 11));
    }

    #[test]
    fn halves_of_points_leave_no_gap() {
        assert_eq!(
            rect(-0.5, 10.4, 100.0, 20.2),
            Rect {
                x: -1,
                y: 10,
                w: 101,
                h: 21
            }
        );
        let (a, b) = (rect(0.0, 0.0, 10.5, 5.0), rect(10.5, 0.0, 10.0, 5.0));
        assert_eq!(a.x + a.w, b.x);
    }

    #[test]
    fn windows_go_from_front_to_back_and_one_has_the_keyboard() {
        let mut clear = entry(3, 20, 0, "Editor", MAIN);
        clear.clear = true;
        let shown = [
            entry(1, 5, 1000, "core", MAIN),
            entry(2, 6, 25, "Control Center", MAIN),
            clear,
            entry(4, 30, 0, "Skanda", MAIN),
            entry(5, 20, 0, "Editor", LEFT),
            entry(6, 20, 0, "Editor", MAIN),
            entry(7, 7, -2_147_483_603, "Finder", MAIN),
        ];
        let mut never = entry(9, 20, 0, "Editor", MAIN);
        never.title.clear();
        let mut all = shown.to_vec();
        all.extend([never, entry(8, 20, 0, "Editor", MAIN)]);
        let list = windows(&shown, &all, Some(20));
        let seen: Vec<_> = list.iter().map(|w| (w.id, w.focused, w.shown)).collect();
        let want = [
            (4, false, true),
            (5, true, true),
            (6, false, true),
            (8, false, false),
        ];
        assert_eq!(seen, want);
        // The bare desktop has the keys.
        let list = windows(&shown, &all, Some(7));
        let front = list.iter().find(|w| w.focused).unwrap();
        assert_eq!((front.id, front.app.as_str()), (7, "Finder"));
        for nobody in [None, Some(99)] {
            assert!(!windows(&shown, &all, nobody).iter().any(|w| w.focused));
        }
    }

    #[test]
    fn a_dialog_has_the_keyboard_before_the_window_below() {
        let shown = [
            entry(1, 20, MODAL, "Editor", MAIN),
            entry(2, 20, 0, "Editor", MAIN),
        ];
        assert!(windows(&shown, &shown, Some(20))[0].focused);
    }

    #[test]
    fn the_menu_bar_belongs_to_the_app_in_front() {
        let shown = [
            entry(
                1,
                6,
                MENU_BAR,
                "Window Server",
                rect(0.0, 0.0, 1512.0, 37.0),
            ),
            entry(2, 30, 0, "Skanda", MAIN),
            entry(3, 20, 0, "Editor", MAIN),
        ];
        let whose = |id, front| hit(id, &shown, front).map(|w| (w.pid, w.app));
        assert_eq!(whose(1, Some(30)), Some((Some(30), "Skanda".into())));
        assert_eq!(whose(1, Some(8)), Some((Some(8), String::new())));
        assert_eq!(whose(1, None), None);
        assert_eq!(whose(3, Some(30)), Some((Some(20), "Editor".into())));
        assert_eq!(whose(0, Some(30)), None);
    }

    #[test]
    fn what_is_not_known_to_be_open_is_locked() {
        let says = |on_console, locked| Some(Session { on_console, locked });
        let screens = [MAIN, LEFT];
        assert!(!locked(says(Some(true), None), &[], &screens));
        assert!(!locked(says(Some(true), Some(false)), &[], &screens));
        assert!(locked(None, &[], &screens));
        assert!(locked(says(None, None), &[], &screens));
        assert!(locked(says(Some(false), None), &[], &screens));
        assert!(locked(says(Some(true), Some(true)), &[], &screens));
        // The cover of the lock, should macOS name its state otherwise one day.
        let cover = entry(1, 9, 2004, "loginwindow", LEFT);
        assert!(locked(says(Some(true), None), &[cover], &screens));
        let small = entry(1, 9, 0, "loginwindow", rect(5.0, 5.0, 300.0, 200.0));
        assert!(!locked(says(Some(true), None), &[small], &screens));
        let other = entry(1, 9, 0, "Editor", MAIN);
        assert!(!locked(says(Some(true), None), &[other], &screens));
    }

    #[test]
    fn a_screen_without_the_mark_is_found() {
        let mark = |id, x, y| entry(id, 5, 1000, "core", rect(x, y, 200.0, 30.0));
        let (main, left) = (mark(1, 600.0, 48.0), mark(2, -1000.0, -60.0));
        assert!(marked(&[main.clone(), left.clone()], 5, &[MAIN, LEFT]));
        assert!(!marked(std::slice::from_ref(&main), 5, &[MAIN, LEFT]));
        assert!(!marked(&[main, left.clone()], 6, &[MAIN, LEFT]));
        // Half of it is on the other screen.
        assert!(!marked(&[mark(1, -100.0, 48.0), left], 5, &[MAIN, LEFT]));
        assert!(!marked(&[], 5, &[]));
    }

    #[test]
    fn keys_follow_the_layout_and_the_rest_goes_as_text() {
        // Some of a French keyboard, where digits need Shift.
        let layout = Layout(vec![
            (0x0c, false, 'a'),
            (0x0c, true, 'A'),
            (0x12, false, '&'),
            (0x12, true, '1'),
            (0x13, false, 'é'),
        ]);
        let on = |sym| key(sym, &layout).unwrap();
        assert_eq!(on('a'.into()), (0x0c, false));
        assert_eq!(on('A'.into()), (0x0c, true));
        assert_eq!(on('1'.into()), (0x12, true));
        assert_eq!(on(0xe9), (0x13, false));
        assert_eq!(on(0x20), (0x31, false));
        assert_eq!(on(0xff0d), (0x24, false));
        let (euro, shift) = on(0x0100_20ac);
        assert_eq!((press(euro, true, 1), shift), (Ok(Press::Text('€')), false));
        let (face, _) = on(0x0101_f600);
        assert_eq!(press(face, false, 0), Ok(Press::Text('😀')));
        assert!(key(0xff14, &layout).is_err());
    }

    #[test]
    fn a_character_without_a_key_never_becomes_another_shortcut() {
        let (key, _) = key('s'.into(), &Layout::default()).unwrap();
        for held in [4, 8, 64, 65] {
            assert!(press(key, true, held).is_err());
            // Whatever was pressed can always be let go.
            assert_eq!(press(key, false, held), Ok(Press::Text('s')));
        }
        assert_eq!(press(0x01, true, 64), Ok(Press::Key(0x01)));
    }

    #[test]
    fn every_key_with_a_name_is_on_a_mac() {
        for (name, sym) in super::super::NAMED {
            let (key, shift) = key(sym, &Layout::default()).unwrap();
            assert!(key & TEXT == 0 && !shift, "{name}");
        }
        for m in [0xffe1, 0xffe3, 0xffe9, 0xffeb] {
            assert!(key(m, &Layout::default()).unwrap().0 & TEXT == 0);
        }
    }

    #[test]
    fn modifiers_become_those_of_a_mac() {
        assert_eq!(flags(0x01, 0), 0);
        assert_eq!(flags(0x01, 1), 0x2_0000);
        assert_eq!(flags(0x01, 4 | 8), 0xc_0000);
        assert_eq!(flags(0x01, 64), 0x10_0000);
        assert_eq!(flags(0x7b, 64), 0xb0_0000);
        assert_eq!(flags(0x60, 0), 0x80_0000);
        assert_eq!(flags(0x38, 1), 0x2_0000);
    }

    #[test]
    fn the_two_processes_understand_each_other() {
        for said in [
            Said::Ready(true),
            Said::Seen,
            Said::Broken("a \"word\"\n".into()),
            Said::Front(None),
            Said::Under(7),
            Said::Layout(Layout(vec![(1, true, '"')])),
        ] {
            let line = serde_json::to_string(&said).unwrap();
            assert!(!line.contains('\n'));
            assert_eq!(serde_json::from_str::<Said>(&line).unwrap(), said);
        }
        let line = serde_json::to_string(&Ask::Under(-5, 7)).unwrap();
        assert_eq!(
            serde_json::from_str::<Ask>(&line).unwrap(),
            Ask::Under(-5, 7)
        );
    }
}
