//! Seeing and using other programs on the desktop, for the tool group
//! `computer`. What is the same everywhere is here; `desktop/sway.rs`,
//! `desktop/x11.rs` and `desktop/mac.rs` speak to the system. Who may use it is not decided here,
//! see `hub/control.rs`.

// Elsewhere nothing opens, and what follows from that is never used.
#![cfg_attr(not(any(target_os = "linux", target_os = "macos")), allow(dead_code))]

use serde::Serialize;
use std::collections::BTreeSet;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};

#[cfg(target_os = "macos")]
mod mac;
#[cfg(any(target_os = "macos", test))]
mod mac_plain;
#[cfg(target_os = "linux")]
mod sway;
#[cfg(target_os = "linux")]
mod x11;

/// The longer side of a picture at most. Agents shrink larger ones themselves,
/// and then their coordinates no longer fit.
const LONG_SIDE: i32 = 1500;
/// A PNG above this is made smaller, as a message has room for 8 MiB.
const PICTURE_BYTES: usize = 5 << 20;
/// Most characters for one call.
pub const TEXT_LIMIT: usize = 2000;

/// Ends control while any app is in front.
pub const STOP_KEY: &str = if cfg!(target_os = "macos") {
    "Ctrl+Option+Escape"
} else {
    "Ctrl+Alt+Escape"
};

/// Why something was not done. The agent reads it, so that it may name what
/// was typed; nothing else may be given it.
pub type Fail = String;

/// In the system's own coordinates for the whole desktop.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    pub fn has(&self, x: i32, y: i32) -> bool {
        (self.x..self.x + self.w).contains(&x) && (self.y..self.y + self.h).contains(&y)
    }

    pub fn meet(&self, with: &Self) -> Option<Self> {
        let (x, y) = (self.x.max(with.x), self.y.max(with.y));
        let w = (self.x + self.w).min(with.x + with.w) - x;
        let h = (self.y + self.h).min(with.y + with.h) - y;
        (w > 0 && h > 0).then_some(Self { x, y, w, h })
    }
}

#[derive(Debug, Clone)]
pub struct Screen {
    pub name: String,
    pub rect: Rect,
}

#[derive(Debug, Clone)]
pub struct Window {
    pub id: u64,
    pub title: String,
    pub app: String,
    pub pid: Option<u32>,
    pub rect: Rect,
    /// It has the keyboard.
    pub focused: bool,
    /// Not on another workspace, nor made small.
    pub shown: bool,
}

/// Dots of 3 bytes: red, green, blue.
pub struct Image {
    pub w: i32,
    pub h: i32,
    pub dots: Vec<u8>,
}

/// One system. Dropping it lets go of everything it has changed.
trait Desktop {
    fn screens(&mut self) -> Result<Vec<Screen>, Fail>;
    fn windows(&mut self) -> Result<Vec<Window>, Fail>;
    /// The window that a click there reaches.
    fn under(&mut self, x: i32, y: i32) -> Result<Option<Window>, Fail>;
    fn locked(&mut self) -> Result<bool, Fail>;
    /// A part of one screen.
    fn take(&mut self, part: Rect) -> Result<Image, Fail>;
    fn to(&mut self, x: i32, y: i32) -> Result<(), Fail>;
    /// 1 is left, 2 the middle and 3 right, as X11 has it.
    fn button(&mut self, button: u8, down: bool) -> Result<(), Fail>;
    /// Steps of a wheel.
    fn wheel(&mut self, right: i32, down: i32) -> Result<(), Fail>;
    /// The key that gives this keysym, and whether that needs Shift. It may
    /// change a spare key for that.
    fn key(&mut self, sym: u32) -> Result<(u32, bool), Fail>;
    /// `mods` is what is held after it, as the masks of X11.
    fn press(&mut self, key: u32, down: bool, mods: u32) -> Result<(), Fail>;
    /// Waits until the system has taken all that was sent.
    fn settle(&mut self) -> Result<(), Fail>;
}

/// What is seen of a control that goes on, and how the user ends it from
/// anywhere. All of it goes with this.
trait Guard {
    fn stop_key(&self) -> bool;
    /// Waits a moment at most.
    fn wait(&mut self) -> Result<News, Fail>;
}

#[derive(Debug, PartialEq, Eq)]
pub enum News {
    None,
    Stop,
    Locked,
}

/// Which desktop the core was started in. Nothing else is ever tried.
#[cfg(target_os = "linux")]
#[derive(Clone)]
enum Display {
    /// The socket of the compositor.
    Wayland(std::path::PathBuf),
    X11(String),
}

#[cfg(target_os = "linux")]
impl Display {
    fn here() -> Result<Self, Fail> {
        let var = |name| std::env::var_os(name).filter(|v| !v.is_empty());
        if let Some(name) = var("WAYLAND_DISPLAY") {
            let folder = var("XDG_RUNTIME_DIR").unwrap_or_default();
            return Ok(Self::Wayland(std::path::Path::new(&folder).join(name)));
        }
        // X11 programs inside Wayland are only some of the windows.
        if var("XDG_SESSION_TYPE").is_some_and(|t| t == "wayland") {
            return Err("Skanda does not know which Wayland desktop this is.".into());
        }
        let name = var("DISPLAY").and_then(|d| d.into_string().ok());
        let name = name.ok_or("Skanda was started without a desktop.")?;
        Ok(Self::X11(name))
    }
}

#[cfg(target_os = "linux")]
fn open() -> Result<Box<dyn Desktop>, Fail> {
    Ok(match Display::here()? {
        Display::Wayland(socket) => Box::new(sway::Sway::open(&socket)?),
        Display::X11(name) => Box::new(x11::X11::open(&name)?),
    })
}

#[cfg(target_os = "linux")]
fn guard() -> Result<Box<dyn Guard>, Fail> {
    Ok(match Display::here()? {
        Display::Wayland(socket) => Box::new(sway::Guard::open(&socket)?),
        Display::X11(name) => Box::new(x11::Guard::open(&name)?),
    })
}

#[cfg(target_os = "macos")]
fn open() -> Result<Box<dyn Desktop>, Fail> {
    Ok(Box::new(mac::Mac::open()?))
}

#[cfg(target_os = "macos")]
fn guard() -> Result<Box<dyn Guard>, Fail> {
    Ok(Box::new(mac::Guard::open()?))
}

/// `core --mark`, the process that shows the mark on macOS.
#[cfg(target_os = "macos")]
pub fn show_mark() -> std::process::ExitCode {
    mac::helper::run()
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn open() -> Result<Box<dyn Desktop>, Fail> {
    Err("Skanda cannot do this on Windows. It can on Linux, with Sway or X11.".into())
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn guard() -> Result<Box<dyn Guard>, Fail> {
    open().map(|_| unreachable!("no desktop opens here"))
}

/// Why apps cannot be controlled here, if so.
pub fn problem() -> Option<String> {
    open().err()
}

/// A line for the user's own Sway configuration, with a stop key that does not
/// depend on Skanda. Under X11 Skanda's key needs no help.
pub fn stop_line(program: &std::path::Path) -> Option<String> {
    #[cfg(target_os = "linux")]
    if matches!(Display::here(), Ok(Display::Wayland(_))) {
        let program = program.to_str()?.replace('\'', r"'\''");
        return Some(format!(
            "bindsym Ctrl+Alt+End exec '{program}' --stop-control"
        ));
    }
    let _ = program;
    None
}

/// Flags that the thread of a control and its calls share.
#[derive(Default)]
pub struct Shared {
    /// The mark can be seen. Nothing is done before.
    pub marked: AtomicBool,
    pub over: AtomicBool,
}

/// Shows the mark and waits for the end of a control. Gives why it ended,
/// unless it was ended from elsewhere.
pub fn watch(shared: &Shared, until: Instant, ready: impl FnOnce(bool)) -> Option<Over> {
    let mut guard = match guard() {
        Ok(guard) => guard,
        Err(why) => return Some(Over::Broken(why)),
    };
    shared.marked.store(true, Ordering::SeqCst);
    ready(guard.stop_key());
    while !shared.over.load(Ordering::SeqCst) {
        if Instant::now() >= until {
            return Some(Over::Time);
        }
        match guard.wait() {
            Ok(News::None) => {}
            Ok(News::Stop) => return Some(Over::Stopped),
            Ok(News::Locked) => return Some(Over::Locked),
            Err(why) => return Some(Over::Broken(why)),
        }
    }
    None
}

#[derive(Debug)]
pub enum Over {
    Stopped,
    Time,
    Locked,
    /// Without the mark and the stop key there is no control.
    Broken(String),
}

/// A picture that was sent, which the coordinates of an agent are in.
#[derive(Debug, Clone)]
pub struct Shot {
    /// What of the desktop it shows.
    part: Rect,
    w: i32,
    h: i32,
    /// The window it is of, and where that was.
    of: Option<(u64, Rect)>,
}

impl Shot {
    pub fn size(&self) -> (i32, i32) {
        (self.w, self.h)
    }

    /// From a dot of the picture to the middle of the dots it stands for.
    fn place(&self, x: i64, y: i64) -> Option<(i32, i32)> {
        if !(0..i64::from(self.w)).contains(&x) || !(0..i64::from(self.h)).contains(&y) {
            return None;
        }
        let scaled = |at: i64, size: i32, from: i32| {
            ((2 * at + 1) * i64::from(size) / (2 * i64::from(from))) as i32
        };
        Some((
            self.part.x + scaled(x, self.part.w, self.w),
            self.part.y + scaled(y, self.part.h, self.h),
        ))
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Do {
    Windows,
    Picture {
        window: Option<u64>,
        screen: Option<String>,
    },
    Move {
        x: i64,
        y: i64,
    },
    Click {
        x: i64,
        y: i64,
        button: u8,
        count: u8,
    },
    Scroll {
        x: i64,
        y: i64,
        right: i32,
        down: i32,
    },
    Type(String),
    Press(Combination),
}

/// What the user is shown of something done. Never what was typed.
#[derive(Debug, Clone, Default, Serialize)]
pub struct Act {
    /// The title of the window it went to.
    pub window: Option<String>,
    /// On the desktop, not in the picture.
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub characters: Option<usize>,
    pub keys: Option<String>,
}

pub enum Gave {
    Windows(Vec<Screen>, Vec<Window>),
    Picture(Shot, Vec<u8>),
    Done,
}

/// The limits of one call, and what it must know of Skanda.
pub struct Call<'a> {
    /// Ends it between two steps.
    pub stop: &'a AtomicBool,
    pub shared: &'a Shared,
    /// The processes of Skanda's windows.
    pub own: &'a BTreeSet<u32>,
    pub shot: Option<Shot>,
}

const STOPPED: &str = "This was stopped.";
const OWN: &str = "This would go to Skanda's own window, which agents must not use. \
                   Ask the user to do it.";

impl Call<'_> {
    fn go(&self) -> Result<(), Fail> {
        let over = self.stop.load(Ordering::SeqCst) || self.shared.over.load(Ordering::SeqCst);
        if over { Err(STOPPED.into()) } else { Ok(()) }
    }

    fn pause(&self, ms: u64) -> Result<(), Fail> {
        thread::sleep(Duration::from_millis(ms));
        self.go()
    }

    fn is_own(&self, window: &Window) -> bool {
        window.pid.is_some_and(|pid| self.own.contains(&pid))
            || window.app.eq_ignore_ascii_case("skanda")
    }

    /// The window with the keyboard, which must not be Skanda's.
    fn keyboard(&self, desktop: &mut dyn Desktop) -> Result<Option<String>, Fail> {
        self.go()?;
        // Without one the keys may go to a lock that does not show otherwise.
        let window = desktop.windows()?.into_iter().find(|w| w.focused);
        let window = window.ok_or("No window has the keyboard. Click into one first.")?;
        if self.is_own(&window) {
            return Err(OWN.into());
        }
        Ok(Some(window.title))
    }

    /// Where a dot of the last picture is now.
    fn place(&self, desktop: &mut dyn Desktop, x: i64, y: i64) -> Result<(i32, i32), Fail> {
        let shot = self.shot.as_ref();
        let shot = shot.ok_or("Take a picture first: coordinates are those of the last one.")?;
        let at = shot.place(x, y).ok_or_else(|| {
            let (w, h) = (shot.w - 1, shot.h - 1);
            format!("That is outside the last picture, which goes from 0,0 to {w},{h}.")
        })?;
        if let Some((id, was)) = shot.of {
            let now = desktop.windows()?.into_iter().find(|w| w.id == id);
            if !now.is_some_and(|w| w.shown && w.rect == was) {
                return Err("That window has moved since the last picture. Take a new one.".into());
            }
        }
        Ok(at)
    }

    /// Goes to a dot of the picture, unless Skanda lies there.
    fn aim(&self, hands: &mut Hands, act: &mut Act, x: i64, y: i64) -> Result<(), Fail> {
        let (x, y) = self.place(hands.desktop, x, y)?;
        (act.x, act.y) = (Some(x), Some(y));
        let window = hands.desktop.under(x, y)?;
        act.window = window.as_ref().map(|w| w.title.clone());
        if window.is_some_and(|w| self.is_own(&w)) {
            return Err(OWN.into());
        }
        hands.desktop.to(x, y)?;
        hands.desktop.settle()?;
        // Programs that react to the pointer have to see it first.
        self.pause(20)
    }

    /// Does one thing. `act` is filled in as far as it got.
    pub fn run(&self, what: &Do, act: &mut Act) -> Result<Gave, Fail> {
        self.go()?;
        let mut desktop = open()?;
        let desktop = &mut *desktop;
        if desktop.locked()? {
            return Err("The screen is locked.".into());
        }
        let mut hands = Hands {
            desktop,
            held: Vec::new(),
            button: None,
        };
        match what {
            Do::Windows => {
                let screens = hands.desktop.screens()?;
                return Ok(Gave::Windows(screens, hands.desktop.windows()?));
            }
            Do::Picture { window, screen } => {
                let (shot, png) = picture(hands.desktop, *window, screen.as_deref(), act)?;
                return Ok(Gave::Picture(shot, png));
            }
            Do::Move { x, y } => {
                let (x, y) = self.place(hands.desktop, *x, *y)?;
                (act.x, act.y) = (Some(x), Some(y));
                hands.desktop.to(x, y)?;
            }
            Do::Click {
                x,
                y,
                button,
                count,
            } => {
                self.aim(&mut hands, act, *x, *y)?;
                for _ in 0..*count {
                    hands.button(*button)?;
                    self.pause(15)?;
                    hands.let_go()?;
                    self.pause(30)?;
                }
            }
            Do::Scroll { x, y, right, down } => {
                self.aim(&mut hands, act, *x, *y)?;
                let steps = right.abs().max(down.abs());
                for step in 0..steps {
                    let one = |all: i32| if step < all.abs() { all.signum() } else { 0 };
                    hands.desktop.wheel(one(*right), one(*down))?;
                    self.pause(8)?;
                }
            }
            Do::Type(text) => {
                act.characters = Some(0);
                for c in text.chars() {
                    // Looked at each time, as the user may go to Skanda meanwhile.
                    act.window = self.keyboard(hands.desktop)?;
                    hands.stroke(symbol(c)?)?;
                    act.characters = act.characters.map(|n| n + 1);
                    self.pause(4)?;
                }
            }
            Do::Press(keys) => {
                act.window = self.keyboard(hands.desktop)?;
                match keys.shown() {
                    Some(shown) => act.keys = Some(shown),
                    None => act.characters = Some(1),
                }
                for &m in &keys.mods {
                    hands.hold(m)?;
                }
                self.pause(5)?;
                hands.stroke(keys.sym)?;
            }
        }
        hands.let_go()?;
        hands.desktop.settle()?;
        Ok(Gave::Done)
    }
}

/// Keeps what is pressed, and releases it however a call ends.
struct Hands<'a> {
    desktop: &'a mut dyn Desktop,
    held: Vec<(u32, u32)>,
    button: Option<u8>,
}

impl Hands<'_> {
    fn mods(&self) -> u32 {
        self.held.iter().fold(0, |all, (_, mask)| all | mask)
    }

    fn down(&mut self, key: u32, mask: u32) -> Result<(), Fail> {
        // First, so that a key is let go even if this fails half way.
        self.held.push((key, mask));
        let mods = self.mods();
        self.desktop.press(key, true, mods)
    }

    fn up(&mut self) -> Result<(), Fail> {
        let Some((key, _)) = self.held.pop() else {
            return Ok(());
        };
        let mods = self.mods();
        self.desktop.press(key, false, mods)
    }

    fn hold(&mut self, m: Mod) -> Result<(), Fail> {
        let (key, _) = self.desktop.key(m.sym())?;
        self.down(key, m.mask())
    }

    fn stroke(&mut self, sym: u32) -> Result<(), Fail> {
        let (key, shift) = self.desktop.key(sym)?;
        let shift = shift && self.mods() & Mod::Shift.mask() == 0;
        if shift {
            self.hold(Mod::Shift)?;
        }
        self.down(key, 0)?;
        self.desktop.settle()?;
        self.up()?;
        if shift {
            self.up()?;
        }
        self.desktop.settle()
    }

    fn button(&mut self, button: u8) -> Result<(), Fail> {
        self.button = Some(button);
        self.desktop.button(button, true)?;
        self.desktop.settle()
    }

    fn let_go(&mut self) -> Result<(), Fail> {
        let mut result = Ok(());
        if let Some(button) = self.button.take() {
            result = self.desktop.button(button, false);
        }
        while !self.held.is_empty() {
            result = self.up().and(result);
        }
        result
    }
}

impl Drop for Hands<'_> {
    fn drop(&mut self) {
        let _ = self.let_go();
        let _ = self.desktop.settle();
    }
}

fn picture(
    desktop: &mut dyn Desktop,
    window: Option<u64>,
    screen: Option<&str>,
    act: &mut Act,
) -> Result<(Shot, Vec<u8>), Fail> {
    let screens = desktop.screens()?;
    let windows = desktop.windows()?;
    let (part, of) = if let Some(id) = window {
        let window = windows.iter().find(|w| w.id == id);
        let window = window.ok_or("There is no such window. Ask for the list again.")?;
        act.window = Some(window.title.clone());
        let parts = screens.iter().filter_map(|s| s.rect.meet(&window.rect));
        let part = parts.max_by_key(|r| i64::from(r.w) * i64::from(r.h));
        let part = part.filter(|_| window.shown).ok_or(
            "That window is not on the screen now: it is on another workspace or made small.",
        )?;
        (part, Some((id, window.rect)))
    } else {
        let screen = if let Some(name) = screen {
            let found = screens.iter().find(|s| s.name == name);
            found.ok_or("There is no such screen. Ask for the list again.")?
        } else {
            let front = windows.iter().find(|w| w.focused && w.shown);
            let with_front = front.and_then(|w| {
                let (x, y) = (w.rect.x + w.rect.w / 2, w.rect.y + w.rect.h / 2);
                screens.iter().find(|s| s.rect.has(x, y))
            });
            let first = with_front.or(screens.first());
            first.ok_or("There is no screen.")?
        };
        (screen.rect, None)
    };
    let mut image = desktop.take(part)?;
    let mut longest = LONG_SIDE;
    loop {
        image = image.within(longest);
        let png = image.png()?;
        if png.len() <= PICTURE_BYTES {
            let (w, h) = (image.w, image.h);
            return Ok((Shot { part, w, h, of }, png));
        }
        longest = longest * 2 / 3;
    }
}

impl Image {
    /// Smaller, if a side is longer than that: each dot is the mean of those
    /// it stands for, so that small text stays readable.
    fn within(self, longest: i32) -> Self {
        let long = self.w.max(self.h);
        if long <= longest {
            return self;
        }
        let side = |s: i32| (i64::from(s) * i64::from(longest) / i64::from(long)).max(1) as usize;
        let (w, h) = (side(self.w), side(self.h));
        let (from_w, from_h) = (self.w as usize, self.h as usize);
        let mut dots = Vec::with_capacity(w * h * 3);
        for y in 0..h {
            let rows = y * from_h / h..((y + 1) * from_h / h).max(y * from_h / h + 1);
            for x in 0..w {
                let cols = x * from_w / w..((x + 1) * from_w / w).max(x * from_w / w + 1);
                let mut sum = [0u32; 3];
                for row in rows.clone() {
                    for dot in
                        self.dots[(row * from_w + cols.start) * 3..][..cols.len() * 3].chunks(3)
                    {
                        (0..3).for_each(|c| sum[c] += u32::from(dot[c]));
                    }
                }
                let count = (rows.len() * cols.len()) as u32;
                dots.extend(sum.map(|s| (s / count) as u8));
            }
        }
        Self {
            w: w as i32,
            h: h as i32,
            dots,
        }
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    fn png(&self) -> Result<Vec<u8>, Fail> {
        let mut out = Vec::new();
        let mut encoder = png::Encoder::new(&mut out, self.w as u32, self.h as u32);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
        writer
            .write_image_data(&self.dots)
            .map_err(|e| e.to_string())?;
        writer.finish().map_err(|e| e.to_string())?;
        Ok(out)
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    fn png(&self) -> Result<Vec<u8>, Fail> {
        Err("There are no pictures on this system.".into())
    }
}

/// The mark that lies over all windows, as a PNG. It is drawn at twice the
/// size it is shown in.
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn mark_file(stop_key: bool) -> &'static [u8] {
    if stop_key {
        include_bytes!("desktop/mark-key.png")
    } else {
        include_bytes!("desktop/mark.png")
    }
}

/// Its size, and red, green, blue and alpha of each dot.
#[cfg(target_os = "linux")]
fn mark(stop_key: bool) -> (usize, usize, Vec<u8>) {
    let mut reader = png::Decoder::new(std::io::Cursor::new(mark_file(stop_key)))
        .read_info()
        .expect("the mark is a PNG");
    let mut dots = vec![0; reader.output_buffer_size().expect("the mark is small")];
    let info = reader.next_frame(&mut dots).expect("the mark is a PNG");
    (info.width as usize, info.height as usize, dots)
}

/// The keysym of a character: its own number in Latin-1, as X11 has it, and a
/// number made from Unicode for all others.
fn symbol(c: char) -> Result<u32, Fail> {
    Ok(match c {
        '\n' => 0xff0d,
        '\t' => 0xff09,
        c if c.is_control() => {
            return Err(format!(
                "The character U+{:04X} is a control character, which cannot be typed.",
                c as u32
            ));
        }
        ' '..='~' | '\u{a0}'..='\u{ff}' => c as u32,
        c => 0x0100_0000 + c as u32,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mod {
    Shift,
    Control,
    Alt,
    Super,
}

impl Mod {
    fn named(name: &str) -> Option<Self> {
        Some(match name {
            "shift" => Self::Shift,
            "ctrl" | "control" => Self::Control,
            "alt" => Self::Alt,
            "super" | "win" | "meta" => Self::Super,
            "option" | "opt" if cfg!(target_os = "macos") => Self::Alt,
            "cmd" | "command" if cfg!(target_os = "macos") => Self::Super,
            _ => return None,
        })
    }

    fn sym(self) -> u32 {
        match self {
            Self::Shift => 0xffe1,
            Self::Control => 0xffe3,
            Self::Alt => 0xffe9,
            Self::Super => 0xffeb,
        }
    }

    fn mask(self) -> u32 {
        match self {
            Self::Shift => 1,
            Self::Control => 4,
            Self::Alt => 8,
            Self::Super => 64,
        }
    }
}

/// Keys that are pressed together.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Combination {
    mods: Vec<Mod>,
    sym: u32,
    /// The name of the key, when that is no character.
    name: Option<&'static str>,
}

const NAMED: [(&str, u32); 28] = [
    ("enter", 0xff0d),
    ("tab", 0xff09),
    ("escape", 0xff1b),
    ("backspace", 0xff08),
    ("delete", 0xffff),
    ("insert", 0xff63),
    ("home", 0xff50),
    ("end", 0xff57),
    ("pageup", 0xff55),
    ("pagedown", 0xff56),
    ("left", 0xff51),
    ("up", 0xff52),
    ("right", 0xff53),
    ("down", 0xff54),
    ("space", 0x20),
    ("super", 0xffeb),
    ("f1", 0xffbe),
    ("f2", 0xffbf),
    ("f3", 0xffc0),
    ("f4", 0xffc1),
    ("f5", 0xffc2),
    ("f6", 0xffc3),
    ("f7", 0xffc4),
    ("f8", 0xffc5),
    ("f9", 0xffc6),
    ("f10", 0xffc7),
    ("f11", 0xffc8),
    ("f12", 0xffc9),
];

impl Combination {
    /// From a text such as `ctrl+shift+t`.
    pub fn parse(text: &str) -> Result<Self, Fail> {
        let lower = text.trim().to_lowercase();
        // The last key may be a plus itself.
        let (held, last) = match lower.strip_suffix('+') {
            Some(rest) => (rest.strip_suffix('+').unwrap_or(rest), "+"),
            None => lower.rsplit_once('+').unwrap_or(("", &lower)),
        };
        let mut mods = Vec::new();
        for name in held.split('+').filter(|name| !name.is_empty()) {
            let m = Mod::named(name).ok_or(if cfg!(target_os = "macos") {
                "Keys to hold are ctrl, shift, option and cmd."
            } else {
                "Keys to hold are ctrl, shift, alt and super."
            })?;
            if !mods.contains(&m) {
                mods.push(m);
            }
        }
        let mut chars = last.chars();
        let (sym, name) = match (chars.next(), chars.next()) {
            (Some(c), None) => (symbol(c)?, None),
            _ => {
                let short = match last {
                    "esc" => "escape",
                    "return" => "enter",
                    "del" => "delete",
                    other => other,
                };
                let found = NAMED.iter().find(|(name, _)| *name == short);
                let (name, sym) = found.ok_or(
                    "There is no such key. Use a character, or a name such as enter, tab, \
                     escape, backspace, delete, home, pagedown, left, f5 or space.",
                )?;
                (*sym, Some(*name))
            }
        };
        Ok(Self { mods, sym, name })
    }

    /// For the user. Not for one character alone, as passwords are made of them.
    fn shown(&self) -> Option<String> {
        let plain = self.mods.iter().all(|m| *m == Mod::Shift);
        let key = match self.name {
            Some(name) => name.to_owned(),
            None if plain => return None,
            None => char::from_u32(self.sym & 0x00ff_ffff)?.to_string(),
        };
        let mods = self.mods.iter().map(|m| match m {
            Mod::Alt if cfg!(target_os = "macos") => "Option+".into(),
            Mod::Super if cfg!(target_os = "macos") => "Command+".into(),
            m => format!("{m:?}+"),
        });
        Some(mods.chain([key]).collect())
    }
}

/// Base64, as MCP has its pictures and the window the pieces of a file.
pub fn base64(bytes: &[u8]) -> String {
    const SIGNS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for three in bytes.chunks(3) {
        let at = |i: usize| u32::from(three.get(i).copied().unwrap_or(0));
        let all = at(0) << 16 | at(1) << 8 | at(2);
        for i in 0..4 {
            let sign = SIGNS[(all >> (18 - 6 * i) & 63) as usize];
            out.push(if i > three.len() { '=' } else { sign.into() });
        }
    }
    out
}

/// So that what one call types never mixes with another.
pub type Turn = Arc<std::sync::Mutex<()>>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_dot_of_a_picture_is_found_on_the_desktop() {
        let part = Rect {
            x: 100,
            y: 50,
            w: 3000,
            h: 1500,
        };
        let shot = Shot {
            part,
            w: 1500,
            h: 750,
            of: None,
        };
        assert_eq!(shot.place(0, 0), Some((101, 51)));
        assert_eq!(shot.place(1499, 749), Some((3099, 1549)));
        for (x, y) in [(-1, 0), (0, -1), (1500, 0), (0, 750), (i64::MAX, 0)] {
            assert_eq!(shot.place(x, y), None);
        }
    }

    #[test]
    fn a_picture_is_made_smaller_by_the_mean() {
        let dots = (0..4 * 2 * 3).map(|i| if i < 12 { 0 } else { 200 });
        let image = Image {
            w: 4,
            h: 2,
            dots: dots.collect(),
        };
        let small = image.within(2);
        assert_eq!((small.w, small.h, small.dots), (2, 1, vec![100; 6]));
    }

    #[test]
    fn key_combinations_are_read_and_shown_without_plain_characters() {
        let keys = |text| Combination::parse(text).unwrap();
        assert_eq!(keys("ctrl+shift+T").mods, [Mod::Control, Mod::Shift]);
        assert_eq!(keys("ctrl+shift+t").shown().unwrap(), "Control+Shift+t");
        assert_eq!(keys("Ctrl++").shown().unwrap(), "Control++");
        assert_eq!(keys("+").sym, u32::from('+'));
        assert_eq!(keys("Esc").shown().unwrap(), "escape");
        assert_eq!(keys("s").shown(), None);
        assert_eq!(keys("shift+s").shown(), None);
        for wrong in ["", "hyper+a", "ctrl+nokey", "a+b"] {
            assert!(Combination::parse(wrong).is_err(), "{wrong}");
        }
    }

    #[test]
    fn base64_is_padded() {
        for (from, to) in [
            ("", ""),
            ("f", "Zg=="),
            ("fo", "Zm8="),
            ("foob", "Zm9vYg=="),
        ] {
            assert_eq!(base64(from.as_bytes()), to);
        }
    }

    #[test]
    fn characters_have_keysyms() {
        assert_eq!(symbol('ß'), Ok(0xdf));
        assert_eq!(symbol('€'), Ok(0x0100_20ac));
        assert!(symbol('\u{1b}').is_err());
    }
}
