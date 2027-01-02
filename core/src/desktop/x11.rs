//! X11: windows by the rules of window managers (EWMH), pointer and keyboard
//! through XTEST, pictures straight from the screen.

use super::{Desktop, Fail, Image, News, Rect, Screen, Window, mark};
use std::time::{Duration, Instant};
use x11rb::connection::Connection;
use x11rb::protocol::randr::ConnectionExt as _;
use x11rb::protocol::shape::{self, ConnectionExt as _};
use x11rb::protocol::xproto::{self, AtomEnum, ConnectionExt as _, ImageFormat, MapState};
use x11rb::protocol::xtest::ConnectionExt as _;
use x11rb::protocol::{ErrorKind, Event};
use x11rb::rust_connection::{ReplyError, RustConnection};
use x11rb::wrapper::ConnectionExt as _;

fn lost(e: impl std::fmt::Display) -> Fail {
    format!("The X server refused: {e}")
}

/// What asks for a window that has closed meanwhile.
fn gone<T>(result: Result<T, ReplyError>) -> Result<Option<T>, Fail> {
    match result {
        Ok(reply) => Ok(Some(reply)),
        Err(ReplyError::X11Error(_)) => Ok(None),
        Err(e) => Err(lost(e)),
    }
}

/// Sends a request and waits for its answer.
macro_rules! ask {
    ($request:expr) => {
        $request.map_err(lost)?.reply()
    };
}

struct Line {
    x: RustConnection,
    root: u32,
    size: Rect,
}

impl Line {
    fn open(name: &str) -> Result<Self, Fail> {
        let (x, screen) = x11rb::connect(Some(name))
            .map_err(|e| format!("The X desktop cannot be reached: {e}"))?;
        let screen = &x.setup().roots[screen];
        let size = Rect {
            x: 0,
            y: 0,
            w: screen.width_in_pixels.into(),
            h: screen.height_in_pixels.into(),
        };
        let root = screen.root;
        ask!(x.xtest_get_version(2, 2))
            .map_err(|_| "This X server has no XTEST, which Skanda needs for this.")?;
        Ok(Self { x, root, size })
    }

    fn atom(&self, name: &str) -> Result<u32, Fail> {
        let atom = ask!(self.x.intern_atom(false, name.as_bytes()));
        Ok(atom.map_err(lost)?.atom)
    }

    fn property(&self, window: u32, name: &str) -> Result<Option<xproto::GetPropertyReply>, Fail> {
        let atom = self.atom(name)?;
        let any = AtomEnum::ANY;
        let found = gone(ask!(self.x.get_property(
            false,
            window,
            atom,
            any,
            0,
            1 << 16
        )))?;
        Ok(found.filter(|p| p.type_ != 0))
    }

    fn numbers(&self, window: u32, name: &str) -> Result<Vec<u32>, Fail> {
        let found = self.property(window, name)?;
        Ok(found
            .and_then(|p| Some(p.value32()?.collect()))
            .unwrap_or_default())
    }

    /// The windows that lie directly on the desktop, the lowest first.
    fn top(&self) -> Result<Vec<u32>, Fail> {
        Ok(ask!(self.x.query_tree(self.root)).map_err(lost)?.children)
    }

    /// A window and all it lies in, up to the one directly on the desktop.
    fn up(&self, mut window: u32) -> Result<Vec<u32>, Fail> {
        let mut all = Vec::new();
        while window != self.root && window > 1 {
            all.push(window);
            let Some(tree) = gone(ask!(self.x.query_tree(window)))? else {
                break;
            };
            window = tree.parent;
        }
        Ok(all)
    }

    fn rect(&self, window: u32) -> Result<Option<Rect>, Fail> {
        let size = gone(ask!(self.x.get_geometry(window)))?;
        let at = gone(ask!(self.x.translate_coordinates(window, self.root, 0, 0)))?;
        Ok(size.zip(at).map(|(size, at)| Rect {
            x: at.dst_x.into(),
            y: at.dst_y.into(),
            w: size.width.into(),
            h: size.height.into(),
        }))
    }

    fn shown(&self, window: u32) -> Result<bool, Fail> {
        let found = gone(ask!(self.x.get_window_attributes(window)))?;
        Ok(found.is_some_and(|a| a.map_state == MapState::VIEWABLE))
    }

    fn window(&self, id: u32) -> Result<Option<Window>, Fail> {
        let Some(rect) = self.rect(id)? else {
            return Ok(None);
        };
        let text = |p: Option<xproto::GetPropertyReply>| {
            p.map(|p| String::from_utf8_lossy(&p.value).into_owned())
        };
        let title = match text(self.property(id, "_NET_WM_NAME")?) {
            Some(title) => Some(title),
            None => text(self.property(id, "WM_NAME")?),
        };
        // Two texts, each ended by a zero byte: the program and its class.
        let class = text(self.property(id, "WM_CLASS")?).unwrap_or_default();
        Ok(Some(Window {
            id: id.into(),
            title: title.unwrap_or_default(),
            app: class.split('\0').nth(1).unwrap_or_default().to_owned(),
            pid: self.numbers(id, "_NET_WM_PID")?.first().copied(),
            rect,
            focused: false,
            shown: self.shown(id)?,
        }))
    }

    /// Of the windows that programs have, the one that this is or is part of.
    /// Menus and the like are in no list and stand for themselves.
    fn owner(&self, window: u32, list: &[u32]) -> Result<Option<u32>, Fail> {
        let up = self.up(window)?;
        let Some(&top) = up.last() else {
            return Ok(None);
        };
        for id in list {
            if up.contains(id) || self.up(*id)?.last() == Some(&top) {
                return Ok(Some(*id));
            }
        }
        Ok(Some(top))
    }

    fn list(&self) -> Result<Vec<u32>, Fail> {
        let list = self.numbers(self.root, "_NET_CLIENT_LIST")?;
        if !list.is_empty() {
            return Ok(list);
        }
        // Without a window manager every window on the desktop is a program's,
        // but for menus and the like.
        let mut all = Vec::new();
        for window in self.top()? {
            let found = gone(ask!(self.x.get_window_attributes(window)))?;
            if found.is_some_and(|a| !a.override_redirect && a.map_state == MapState::VIEWABLE) {
                all.push(window);
            }
        }
        Ok(all)
    }

    fn under(&self, x: i32, y: i32) -> Result<Option<u32>, Fail> {
        // The server knows what lies on top, and what lets clicks through.
        let at = self
            .x
            .translate_coordinates(self.root, self.root, x as i16, y as i16);
        let child = ask!(at).map_err(lost)?.child;
        self.owner(child, &self.list()?)
    }

    /// X11 cannot say it. A lock covers the whole desktop with a window that
    /// no window manager has, and keeps the keyboard.
    fn locked(&self) -> Result<bool, Fail> {
        for window in self.top()?.into_iter().rev() {
            let Some(a) = gone(ask!(self.x.get_window_attributes(window)))? else {
                continue;
            };
            if a.map_state != MapState::VIEWABLE || !a.override_redirect {
                continue;
            }
            if self.rect(window)?.and_then(|r| r.meet(&self.size)) != Some(self.size) {
                continue;
            }
            let async_ = xproto::GrabMode::ASYNC;
            let now = x11rb::CURRENT_TIME;
            let grab = self.x.grab_keyboard(false, self.root, now, async_, async_);
            let taken = ask!(grab).map_err(lost)?.status != xproto::GrabStatus::SUCCESS;
            if !taken {
                self.x.ungrab_keyboard(now).map_err(lost)?;
                self.x.sync().map_err(lost)?;
            }
            return Ok(taken);
        }
        Ok(false)
    }
}

pub struct X11 {
    line: Line,
    /// Keys without a meaning, and what was put on them.
    spare: Vec<(u8, u32)>,
    /// How many of them are in use, from the first.
    used: usize,
    /// Where the next one goes.
    next: usize,
}

impl X11 {
    pub fn open(name: &str) -> Result<Self, Fail> {
        let line = Line::open(name)?;
        let (from, _, all) = keys(&line.x)?;
        let free = all.iter().enumerate();
        let free = free.filter(|(_, syms)| syms.iter().all(|s| *s == 0));
        let spare = free.map(|(i, _)| (from + i as u8, 0)).collect();
        Ok(Self {
            line,
            spare,
            used: 0,
            next: 0,
        })
    }

    fn fake(&self, kind: u8, detail: u8, x: i32, y: i32) -> Result<(), Fail> {
        let root = self.line.root;
        let sent = self
            .line
            .x
            .xtest_fake_input(kind, detail, 0, root, x as i16, y as i16, 0);
        sent.map_err(lost)?.check().map_err(lost)
    }

    fn put(&self, key: u8, sym: u32) -> Result<(), Fail> {
        let put = self.line.x.change_keyboard_mapping(1, key, 2, &[sym, sym]);
        put.map_err(lost)?.check().map_err(lost)
    }
}

/// The first key, how many keysyms each has, and those.
fn keys(x: &RustConnection) -> Result<(u8, usize, Vec<Vec<u32>>), Fail> {
    let (from, to) = (x.setup().min_keycode, x.setup().max_keycode);
    let all = ask!(x.get_keyboard_mapping(from, to - from + 1)).map_err(lost)?;
    let each = usize::from(all.keysyms_per_keycode);
    let all = all.keysyms.chunks(each).map(<[u32]>::to_vec).collect();
    Ok((from, each, all))
}

impl Drop for X11 {
    fn drop(&mut self) {
        if self.used > 0 {
            // Programs look a key up when they get to it.
            std::thread::sleep(Duration::from_millis(100));
            for (key, _) in &self.spare[..self.used] {
                let _ = self.put(*key, 0);
            }
        }
    }
}

impl Desktop for X11 {
    fn screens(&mut self) -> Result<Vec<Screen>, Fail> {
        let x = &self.line.x;
        let all = ask!(x.randr_get_monitors(self.line.root, true));
        let mut screens = Vec::new();
        for m in all.map(|all| all.monitors).unwrap_or_default() {
            let name = ask!(x.get_atom_name(m.name)).map_err(lost)?;
            let rect = Rect {
                x: m.x.into(),
                y: m.y.into(),
                w: m.width.into(),
                h: m.height.into(),
            };
            let name = String::from_utf8_lossy(&name.name).into_owned();
            screens.extend(rect.meet(&self.line.size).map(|rect| Screen { name, rect }));
        }
        if screens.is_empty() {
            screens.push(Screen {
                name: "screen".into(),
                rect: self.line.size,
            });
        }
        Ok(screens)
    }

    fn windows(&mut self) -> Result<Vec<Window>, Fail> {
        let line = &self.line;
        let focus = ask!(line.x.get_input_focus()).map_err(lost)?.focus;
        let list = line.list()?;
        // 1 stands for whatever lies under the pointer.
        let focused = if focus == 1 || focus == line.root {
            let at = ask!(line.x.query_pointer(line.root)).map_err(lost)?;
            line.under(at.root_x.into(), at.root_y.into())?
        } else {
            line.owner(focus, &list)?
        };
        let mut windows = Vec::new();
        for &id in &list {
            if let Some(window) = line.window(id)? {
                windows.push(Window {
                    focused: focused == Some(id),
                    ..window
                });
            }
        }
        if let Some(id) = focused.filter(|id| !list.contains(id))
            && let Some(window) = line.window(id)?
        {
            windows.push(Window {
                focused: true,
                ..window
            });
        }
        Ok(windows)
    }

    fn under(&mut self, x: i32, y: i32) -> Result<Option<Window>, Fail> {
        match self.line.under(x, y)? {
            Some(id) => self.line.window(id),
            None => Ok(None),
        }
    }

    fn locked(&mut self) -> Result<bool, Fail> {
        self.line.locked()
    }

    fn take(&mut self, part: Rect) -> Result<Image, Fail> {
        let part = part
            .meet(&self.line.size)
            .ok_or("That is no place on the screen.")?;
        let (x, y, w, h) = (part.x as i16, part.y as i16, part.w as u16, part.h as u16);
        let line = &self.line;
        let form = ImageFormat::Z_PIXMAP;
        let image = ask!(line.x.get_image(form, line.root, x, y, w, h, !0)).map_err(lost)?;
        let setup = line.x.setup();
        let bits = setup.pixmap_formats.iter().find(|f| f.depth == image.depth);
        let big = setup.image_byte_order == xproto::ImageOrder::MSB_FIRST;
        if image.depth < 24 || big || bits.is_none_or(|f| f.bits_per_pixel != 32) {
            return Err("This screen has colours that Skanda cannot read.".into());
        }
        let dots = image.data.chunks_exact(4);
        Ok(Image {
            w: part.w,
            h: part.h,
            dots: dots.flat_map(|dot| [dot[2], dot[1], dot[0]]).collect(),
        })
    }

    fn to(&mut self, x: i32, y: i32) -> Result<(), Fail> {
        self.fake(xproto::MOTION_NOTIFY_EVENT, 0, x, y)
    }

    fn button(&mut self, button: u8, down: bool) -> Result<(), Fail> {
        let kind = if down {
            xproto::BUTTON_PRESS_EVENT
        } else {
            xproto::BUTTON_RELEASE_EVENT
        };
        self.fake(kind, button, 0, 0)
    }

    fn wheel(&mut self, right: i32, down: i32) -> Result<(), Fail> {
        // X11 has a button for each way to scroll.
        for (step, back, on) in [(down, 4, 5), (right, 6, 7)] {
            if step != 0 {
                let button = if step < 0 { back } else { on };
                self.button(button, true)?;
                self.button(button, false)?;
            }
        }
        Ok(())
    }

    fn key(&mut self, sym: u32) -> Result<(u32, bool), Fail> {
        let x = &self.line.x;
        let (from, each, all) = keys(x)?;
        let state = ask!(x.query_pointer(self.line.root)).map_err(lost)?.mask;
        let state = u32::from(u16::from(state));
        // The layout in use, of those the user changes between.
        let group = (state >> 13 & 3) as usize * 2;
        let letter =
            char::from_u32(sym & 0x00ff_ffff).filter(|c| c.is_alphabetic() && sym < 0xff00);
        let caps = state & 2 != 0 && letter.is_some();
        for (i, syms) in all.iter().enumerate() {
            let at = |column: usize| syms.get(column).copied().filter(|_| column < each);
            let key = u32::from(from) + i as u32;
            // A letter that is alone on its key has its capital with Shift.
            let low = at(group) == Some(sym);
            let high = at(group + 1) == Some(sym);
            if low || high {
                return Ok((key, high && !low || caps && low));
            }
        }
        if let Some(at) = self.spare[..self.used].iter().position(|(_, s)| *s == sym) {
            return Ok((self.spare[at].0.into(), false));
        }
        if self.spare.is_empty() {
            return Err("This keyboard has no spare key for a character that is not on it.".into());
        }
        let at = self.next % self.spare.len();
        self.next += 1;
        self.used = self.used.max(at + 1);
        // What was typed with the old one has to be read first.
        std::thread::sleep(Duration::from_millis(if self.next > at + 1 {
            60
        } else {
            5
        }));
        self.spare[at].1 = sym;
        self.put(self.spare[at].0, sym)?;
        std::thread::sleep(Duration::from_millis(30));
        Ok((self.spare[at].0.into(), false))
    }

    fn press(&mut self, key: u32, down: bool, _mods: u32) -> Result<(), Fail> {
        let kind = if down {
            xproto::KEY_PRESS_EVENT
        } else {
            xproto::KEY_RELEASE_EVENT
        };
        self.fake(kind, key as u8, 0, 0)
    }

    fn settle(&mut self) -> Result<(), Fail> {
        self.line.x.sync().map_err(lost)
    }
}

/// The mark over all windows, and the stop key. The server takes both back
/// when the connection ends.
pub struct Guard {
    line: Line,
    grabbed: bool,
    marks: Vec<u32>,
    looked: Instant,
}

impl Guard {
    pub fn open(name: &str) -> Result<Self, Fail> {
        let mut guard = Self {
            line: Line::open(name)?,
            grabbed: false,
            marks: Vec::new(),
            looked: Instant::now(),
        };
        guard.grabbed = guard.grab()?;
        let screens = X11::open(name)?.screens()?;
        for screen in screens {
            guard.show(screen.rect)?;
        }
        guard.line.x.sync().map_err(lost)?;
        Ok(guard)
    }

    /// `false` if another program has the stop key.
    fn grab(&self) -> Result<bool, Fail> {
        let (from, _, all) = keys(&self.line.x)?;
        let escape = all.iter().position(|syms| syms.contains(&0xff1b));
        let Some(escape) = escape else {
            return Ok(false);
        };
        let async_ = xproto::GrabMode::ASYNC;
        // With Caps Lock and Num Lock on or off.
        for locks in [0, 2, 16, 18u16] {
            let mods = xproto::ModMask::from(4 | 8 | locks);
            let key = from + escape as u8;
            let grab = self
                .line
                .x
                .grab_key(false, self.line.root, mods, key, async_, async_);
            match grab.map_err(lost)?.check() {
                Ok(()) => {}
                Err(ReplyError::X11Error(e)) if e.error_kind == ErrorKind::Access => {
                    return Ok(false);
                }
                Err(e) => return Err(lost(e)),
            }
        }
        Ok(true)
    }

    fn show(&mut self, screen: Rect) -> Result<(), Fail> {
        let (w, h, dots) = mark(self.grabbed);
        // Without see-through corners, on its own dark colour.
        let ground = [29, 39, 43];
        let solid = dots.chunks(4).flat_map(|dot| {
            let alpha = u32::from(dot[3]);
            let mix = |c: usize| (u32::from(dot[c]) * alpha + ground[c] * (255 - alpha)) / 255;
            [mix(0) as u8, mix(1) as u8, mix(2) as u8]
        });
        let image = Image {
            w: w as i32,
            h: h as i32,
            dots: solid.collect(),
        };
        let image = image.within(w as i32 / 2);
        let x = &self.line.x;
        let window = x.generate_id().map_err(lost)?;
        let (w, h) = (image.w as u16, image.h as u16);
        let (left, top) = (screen.x + (screen.w - image.w) / 2, screen.y + 10);
        let look = xproto::CreateWindowAux::new()
            .override_redirect(1)
            .event_mask(xproto::EventMask::VISIBILITY_CHANGE | xproto::EventMask::EXPOSURE);
        let depth = x.setup().roots[0].root_depth;
        let kind = xproto::WindowClass::INPUT_OUTPUT;
        let (left, top) = (left as i16, top as i16);
        let made = x.create_window(
            depth,
            window,
            self.line.root,
            left,
            top,
            w,
            h,
            0,
            kind,
            0,
            &look,
        );
        made.map_err(lost)?.check().map_err(lost)?;
        // Kept by the server as the background, so that it need not be drawn again.
        let (picture, pen) = (
            x.generate_id().map_err(lost)?,
            x.generate_id().map_err(lost)?,
        );
        let dots = image.dots.chunks(3).flat_map(|d| [d[2], d[1], d[0], 0]);
        let dots: Vec<u8> = dots.collect();
        x.create_pixmap(depth, picture, window, w, h)
            .map_err(lost)?;
        x.create_gc(pen, picture, &xproto::CreateGCAux::new())
            .map_err(lost)?;
        let form = ImageFormat::Z_PIXMAP;
        let put = x.put_image(form, picture, pen, w, h, 0, 0, 0, depth, &dots);
        put.map_err(lost)?.check().map_err(lost)?;
        let look = xproto::ChangeWindowAttributesAux::new().background_pixmap(picture);
        x.change_window_attributes(window, &look).map_err(lost)?;
        // Clicks go to what lies below.
        let order = xproto::ClipOrdering::UNSORTED;
        let through =
            x.shape_rectangles(shape::SO::SET, shape::SK::INPUT, order, window, 0, 0, &[]);
        through.map_err(lost)?.check().map_err(lost)?;
        x.map_window(window).map_err(lost)?;
        self.marks.push(window);
        Ok(())
    }
}

impl super::Guard for Guard {
    fn stop_key(&self) -> bool {
        self.grabbed
    }

    fn wait(&mut self) -> Result<News, Fail> {
        std::thread::sleep(Duration::from_millis(50));
        while let Some(event) = self.line.x.poll_for_event().map_err(lost)? {
            match event {
                Event::KeyPress(_) => return Ok(News::Stop),
                Event::VisibilityNotify(e) if e.state != xproto::Visibility::UNOBSCURED => {
                    let up = xproto::ConfigureWindowAux::new().stack_mode(xproto::StackMode::ABOVE);
                    self.line.x.configure_window(e.window, &up).map_err(lost)?;
                }
                _ => {}
            }
        }
        self.line.x.flush().map_err(lost)?;
        if self.looked.elapsed() > Duration::from_secs(1) {
            self.looked = Instant::now();
            if self.line.locked()? {
                return Ok(News::Locked);
            }
        }
        Ok(News::None)
    }
}
