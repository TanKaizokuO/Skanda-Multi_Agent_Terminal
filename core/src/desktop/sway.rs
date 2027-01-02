//! Sway: pictures, pointer and keyboard through the protocols of wlroots, and
//! the windows through Sway's own socket, as no protocol says where they are.

use super::{Desktop, Fail, Image, News, Rect, STOP_KEY, Screen, Window, mark};
use serde_json::Value;
use std::fs::File;
use std::io::{Read, Write};
use std::os::fd::{AsFd, AsRawFd, FromRawFd};
use std::os::unix::fs::FileExt;
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::time::{Duration, Instant};
use wayland_client::globals::{GlobalList, GlobalListContents, registry_queue_init};
use wayland_client::protocol::{
    wl_buffer::WlBuffer,
    wl_compositor::WlCompositor,
    wl_output::{self, WlOutput},
    wl_pointer::{Axis, AxisSource, ButtonState},
    wl_region::WlRegion,
    wl_registry::{self, WlRegistry},
    wl_seat::WlSeat,
    wl_shm::{self, WlShm},
    wl_shm_pool::WlShmPool,
    wl_surface::WlSurface,
};
use wayland_client::{Connection, Dispatch, EventQueue, Proxy, QueueHandle, WEnum, delegate_noop};
use wayland_protocols_misc::zwp_virtual_keyboard_v1::client::{
    zwp_virtual_keyboard_manager_v1::ZwpVirtualKeyboardManagerV1,
    zwp_virtual_keyboard_v1::ZwpVirtualKeyboardV1,
};
use wayland_protocols_wlr::layer_shell::v1::client::{
    zwlr_layer_shell_v1::{Layer, ZwlrLayerShellV1},
    zwlr_layer_surface_v1::{self, Anchor, KeyboardInteractivity, ZwlrLayerSurfaceV1},
};
use wayland_protocols_wlr::screencopy::v1::client::{
    zwlr_screencopy_frame_v1::{self, ZwlrScreencopyFrameV1},
    zwlr_screencopy_manager_v1::ZwlrScreencopyManagerV1,
};
use wayland_protocols_wlr::virtual_pointer::v1::client::{
    zwlr_virtual_pointer_manager_v1::ZwlrVirtualPointerManagerV1,
    zwlr_virtual_pointer_v1::ZwlrVirtualPointerV1,
};

const NOT_HERE: &str = "This desktop gives apps no way to do this. Skanda can control apps with \
                        Sway and with X11, but not with GNOME or KDE on Wayland.";

/// Sway's own socket, in the protocol of i3.
struct Ipc(UnixStream);

impl Ipc {
    /// Of the process that listens at the Wayland socket, and no other: what
    /// `SWAYSOCK` says can be of another Sway, or of one that has gone.
    fn open(wayland: &Path) -> Result<Self, Fail> {
        let compositor = UnixStream::connect(wayland)
            .map_err(|e| format!("The Wayland desktop cannot be reached: {e}"))?;
        let pid = crate::os::peer(&compositor).ok_or(NOT_HERE)?;
        // SAFETY: always succeeds and touches no memory.
        let uid = unsafe { libc::getuid() };
        let socket = wayland.with_file_name(format!("sway-ipc.{uid}.{pid}.sock"));
        let stream = UnixStream::connect(socket).map_err(|_| NOT_HERE)?;
        let limit = Some(Duration::from_secs(2));
        let set = stream.set_read_timeout(limit);
        set.and(stream.set_write_timeout(limit))
            .map_err(|e| e.to_string())?;
        Ok(Self(stream))
    }

    fn read(&mut self) -> Result<(u32, Value), Fail> {
        let fail = |e: std::io::Error| format!("Sway does not answer: {e}");
        let mut head = [0; 14];
        self.0.read_exact(&mut head).map_err(fail)?;
        let number = |at: usize| u32::from_ne_bytes(head[at..at + 4].try_into().expect("4 bytes"));
        let mut body = vec![0; number(6).min(64 << 20) as usize];
        self.0.read_exact(&mut body).map_err(fail)?;
        let body = serde_json::from_slice(&body).map_err(|e| format!("Sway: {e}"))?;
        Ok((number(10), body))
    }

    fn ask(&mut self, kind: u32, body: &str) -> Result<Value, Fail> {
        let mut message = b"i3-ipc".to_vec();
        message.extend((body.len() as u32).to_ne_bytes());
        message.extend(kind.to_ne_bytes());
        message.extend(body.as_bytes());
        self.0
            .write_all(&message)
            .map_err(|e| format!("Sway does not answer: {e}"))?;
        Ok(self.read()?.1)
    }

    fn command(&mut self, command: &str) -> Result<bool, Fail> {
        Ok(self.ask(0, command)?[0]["success"] == true)
    }

    /// A locked screen takes the keyboard from everything, and then nothing
    /// has it. Otherwise a window or a workspace does.
    fn locked(&mut self) -> Result<bool, Fail> {
        let seats = self.ask(101, "")?;
        let seats = seats.as_array().ok_or("Sway does not name its seats.")?;
        Ok(seats.iter().all(|seat| seat["focus"] == 0))
    }
}

fn rect(of: &Value) -> Rect {
    let side = |name: &str| of[name].as_i64().unwrap_or(0) as i32;
    Rect {
        x: side("x"),
        y: side("y"),
        w: side("width"),
        h: side("height"),
    }
}

/// A window with what is needed to say which one lies on top.
struct Node {
    window: Window,
    floating: bool,
    full: bool,
}

fn nodes(of: &Value, floating: bool, out: &mut Vec<Node>) {
    let inner = of["nodes"].as_array().into_iter().flatten();
    let over = of["floating_nodes"].as_array().into_iter().flatten();
    let leaf = of["pid"].is_u64();
    if leaf {
        let text = |v: &Value| v.as_str().unwrap_or_default().to_owned();
        let app = match &of["app_id"] {
            Value::Null => text(&of["window_properties"]["class"]),
            app => text(app),
        };
        out.push(Node {
            window: Window {
                id: of["id"].as_u64().unwrap_or(0),
                title: text(&of["name"]),
                app,
                pid: of["pid"].as_u64().map(|pid| pid as u32),
                rect: rect(&of["rect"]),
                focused: of["focused"] == true,
                shown: of["visible"] == true,
            },
            floating,
            full: of["fullscreen_mode"].as_u64().unwrap_or(0) > 0,
        });
    }
    inner.for_each(|node| nodes(node, floating, out));
    over.for_each(|node| nodes(node, true, out));
}

fn on_top(all: Vec<Node>, x: i32, y: i32) -> Option<Window> {
    let there = all
        .into_iter()
        .filter(|n| n.window.shown && n.window.rect.has(x, y));
    // Later floating windows lie over earlier ones, and the last maximum wins.
    there.max_by_key(|n| (n.full, n.floating)).map(|n| n.window)
}

/// What the compositor has said.
#[derive(Default)]
struct Heard {
    /// The names of the outputs, in the order they were bound.
    outputs: Vec<(WlOutput, String)>,
    /// Format, width, height and bytes of a row of a picture.
    shape: Option<(wl_shm::Format, i32, i32, i32)>,
    upside_down: bool,
    copied: Option<bool>,
    /// Surfaces of the mark that can be drawn, and how many were closed.
    ready: Vec<ZwlrLayerSurfaceV1>,
    closed: usize,
}

impl Dispatch<WlRegistry, GlobalListContents> for Heard {
    fn event(
        _: &mut Self,
        _: &WlRegistry,
        _: wl_registry::Event,
        _: &GlobalListContents,
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
    }
}

impl Dispatch<WlOutput, ()> for Heard {
    fn event(
        heard: &mut Self,
        output: &WlOutput,
        event: wl_output::Event,
        (): &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        if let wl_output::Event::Name { name } = event {
            heard.outputs.push((output.clone(), name));
        }
    }
}

impl Dispatch<ZwlrScreencopyFrameV1, ()> for Heard {
    fn event(
        heard: &mut Self,
        _: &ZwlrScreencopyFrameV1,
        event: zwlr_screencopy_frame_v1::Event,
        (): &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        use zwlr_screencopy_frame_v1::{Event, Flags};
        match event {
            Event::Buffer {
                format: WEnum::Value(format),
                width,
                height,
                stride,
            } => heard.shape = Some((format, width as i32, height as i32, stride as i32)),
            Event::Flags {
                flags: WEnum::Value(flags),
            } => heard.upside_down = flags.contains(Flags::YInvert),
            Event::Ready { .. } => heard.copied = Some(true),
            Event::Failed => heard.copied = Some(false),
            _ => {}
        }
    }
}

impl Dispatch<ZwlrLayerSurfaceV1, ()> for Heard {
    fn event(
        heard: &mut Self,
        surface: &ZwlrLayerSurfaceV1,
        event: zwlr_layer_surface_v1::Event,
        (): &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        match event {
            zwlr_layer_surface_v1::Event::Configure { serial, .. } => {
                surface.ack_configure(serial);
                if !heard.ready.contains(surface) {
                    heard.ready.push(surface.clone());
                }
            }
            zwlr_layer_surface_v1::Event::Closed => heard.closed += 1,
            _ => {}
        }
    }
}

delegate_noop!(Heard: ignore WlBuffer);
delegate_noop!(Heard: ignore WlShm);
delegate_noop!(Heard: ignore WlSeat);
delegate_noop!(Heard: ignore WlSurface);
delegate_noop!(Heard: WlCompositor);
delegate_noop!(Heard: WlRegion);
delegate_noop!(Heard: WlShmPool);
delegate_noop!(Heard: ZwlrLayerShellV1);
delegate_noop!(Heard: ZwlrScreencopyManagerV1);
delegate_noop!(Heard: ZwlrVirtualPointerManagerV1);
delegate_noop!(Heard: ZwlrVirtualPointerV1);
delegate_noop!(Heard: ZwpVirtualKeyboardManagerV1);
delegate_noop!(Heard: ZwpVirtualKeyboardV1);

/// A connection to the compositor with a pointer and a keyboard of its own.
struct Line {
    globals: GlobalList,
    queue: EventQueue<Heard>,
    heard: Heard,
    pointer: ZwlrVirtualPointerV1,
    keyboard: ZwpVirtualKeyboardV1,
}

fn lost(e: impl std::fmt::Display) -> Fail {
    format!("The desktop ended the connection: {e}")
}

/// A file in memory that the compositor can read and write too.
fn memory(size: usize) -> Result<File, Fail> {
    // SAFETY: the name ends with a zero byte; the call touches nothing else.
    let fd = unsafe { libc::memfd_create(c"skanda".as_ptr(), libc::MFD_CLOEXEC) };
    if fd < 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    // SAFETY: the descriptor was just made, and nobody else has it.
    let file = unsafe { File::from_raw_fd(fd) };
    file.set_len(size as u64).map_err(|e| e.to_string())?;
    Ok(file)
}

impl Line {
    fn open(wayland: &Path) -> Result<Self, Fail> {
        let stream = UnixStream::connect(wayland).map_err(lost)?;
        let connection = Connection::from_socket(stream).map_err(lost)?;
        let (globals, queue) = registry_queue_init::<Heard>(&connection).map_err(lost)?;
        let handle = queue.handle();
        let missing = |_| NOT_HERE;
        // Looked for here, so that a desktop without them is known at once.
        let pointers: ZwlrVirtualPointerManagerV1 =
            globals.bind(&handle, 1..=2, ()).map_err(missing)?;
        let keyboards: ZwpVirtualKeyboardManagerV1 =
            globals.bind(&handle, 1..=1, ()).map_err(missing)?;
        for needed in [
            ZwlrScreencopyManagerV1::interface().name,
            ZwlrLayerShellV1::interface().name,
        ] {
            let there = |all: &[wayland_client::globals::Global]| {
                all.iter().any(|global| global.interface == needed)
            };
            if !globals.contents().with_list(there) {
                return Err(NOT_HERE.into());
            }
        }
        let seat: WlSeat = globals.bind(&handle, 1..=1, ()).map_err(missing)?;
        let pointer = pointers.create_virtual_pointer(Some(&seat), &handle, ());
        let keyboard = keyboards.create_virtual_keyboard(&seat, &handle, ());
        let mut line = Self {
            globals,
            queue,
            heard: Heard::default(),
            pointer,
            keyboard,
        };
        line.layout(&[])?;
        line.settle()?;
        Ok(line)
    }

    fn settle(&mut self) -> Result<(), Fail> {
        let done = self.queue.roundtrip(&mut self.heard);
        done.map(|_| ()).map_err(lost)
    }

    /// The US layout, with these keysyms on F13 and the keys after it. The
    /// compositor puts it together from the files of the system.
    fn layout(&mut self, spare: &[u32]) -> Result<(), Fail> {
        let keys = spare
            .iter()
            .enumerate()
            .map(|(i, sym)| format!("key <FK{}> {{ [ 0x{sym:x} ] }};", 13 + i));
        let text = format!(
            "xkb_keymap {{ xkb_keycodes {{ include \"evdev+aliases(qwerty)\" }}; \
             xkb_types {{ include \"complete\" }}; xkb_compat {{ include \"complete\" }}; \
             xkb_symbols {{ include \"pc+us+inet(evdev)\" {} }}; }};\0",
            keys.collect::<String>()
        );
        let file = memory(text.len())?;
        file.write_all_at(text.as_bytes(), 0)
            .map_err(|e| e.to_string())?;
        // 1 is the text form of XKB, the only one there is.
        self.keyboard.keymap(1, file.as_fd(), text.len() as u32);
        Ok(())
    }

    /// All screens with their names.
    fn outputs(&mut self) -> Result<Vec<(WlOutput, String)>, Fail> {
        if self.heard.outputs.is_empty() {
            let handle = self.queue.handle();
            let found = self.globals.contents().clone_list();
            for global in found {
                if global.interface == WlOutput::interface().name && global.version >= 4 {
                    let registry = self.globals.registry();
                    registry.bind::<WlOutput, _, _>(global.name, 4, &handle, ());
                }
            }
            self.settle()?;
        }
        Ok(self.heard.outputs.clone())
    }

    fn buffer(
        &mut self,
        file: &File,
        (format, w, h, stride): (wl_shm::Format, i32, i32, i32),
    ) -> Result<WlBuffer, Fail> {
        let handle = self.queue.handle();
        let shm: WlShm = self.globals.bind(&handle, 1..=1, ()).map_err(lost)?;
        let pool = shm.create_pool(file.as_fd(), stride * h, &handle, ());
        let buffer = pool.create_buffer(0, w, h, stride, format, &handle, ());
        pool.destroy();
        Ok(buffer)
    }
}

pub struct Sway {
    line: Line,
    ipc: Ipc,
    started: Instant,
    /// What F13 and the keys after it stand for.
    spare: Vec<u32>,
}

/// F13 to F24, which no keyboard has and nothing waits for.
const SPARE: usize = 12;
const F13: u32 = 183;

/// Keys of the US layout by the numbers of Linux, with and without Shift.
const KEYS: [(u32, &str, &str); 4] = [
    (2, "1234567890-=", "!@#$%^&*()_+"),
    (16, "qwertyuiop[]", "QWERTYUIOP{}"),
    (30, "asdfghjkl;'`", "ASDFGHJKL:\"~"),
    (43, "\\zxcvbnm,./", "|ZXCVBNM<>?"),
];

fn us_key(sym: u32) -> Option<(u32, bool)> {
    let plain = |key| Some((key, false));
    match sym {
        0xff0d => return plain(28),
        0xff09 => return plain(15),
        0xff1b => return plain(1),
        0xff08 => return plain(14),
        0xffff => return plain(111),
        0xff63 => return plain(110),
        0xff50 => return plain(102),
        0xff57 => return plain(107),
        0xff55 => return plain(104),
        0xff56 => return plain(109),
        0xff51 => return plain(105),
        0xff52 => return plain(103),
        0xff53 => return plain(106),
        0xff54 => return plain(108),
        0x20 => return plain(57),
        0xffe1 => return plain(42),
        0xffe3 => return plain(29),
        0xffe9 => return plain(56),
        0xffeb => return plain(125),
        0xffbe..=0xffc7 => return plain(59 + sym - 0xffbe),
        0xffc8 | 0xffc9 => return plain(87 + sym - 0xffc8),
        _ => {}
    }
    let c = char::from_u32(sym)?;
    KEYS.iter().find_map(|(first, low, high)| {
        let at = |row: &str| row.chars().position(|k| k == c).map(|i| first + i as u32);
        let low = at(low).map(|key| (key, false));
        low.or_else(|| at(high).map(|key| (key, true)))
    })
}

impl Sway {
    pub fn open(wayland: &Path) -> Result<Self, Fail> {
        Ok(Self {
            ipc: Ipc::open(wayland)?,
            line: Line::open(wayland)?,
            started: Instant::now(),
            spare: Vec::new(),
        })
    }

    fn time(&self) -> u32 {
        self.started.elapsed().as_millis() as u32
    }

    fn all(&mut self) -> Result<Vec<Node>, Fail> {
        let mut out = Vec::new();
        nodes(&self.ipc.ask(4, "")?, false, &mut out);
        Ok(out)
    }
}

impl Desktop for Sway {
    fn screens(&mut self) -> Result<Vec<Screen>, Fail> {
        let all = self.ipc.ask(3, "")?;
        let on = all.as_array().into_iter().flatten();
        let on = on.filter(|o| o["active"] == true);
        Ok(on
            .map(|o| Screen {
                name: o["name"].as_str().unwrap_or_default().to_owned(),
                rect: rect(&o["rect"]),
            })
            .collect())
    }

    fn windows(&mut self) -> Result<Vec<Window>, Fail> {
        Ok(self.all()?.into_iter().map(|n| n.window).collect())
    }

    fn under(&mut self, x: i32, y: i32) -> Result<Option<Window>, Fail> {
        Ok(on_top(self.all()?, x, y))
    }

    fn locked(&mut self) -> Result<bool, Fail> {
        self.ipc.locked()
    }

    fn take(&mut self, part: Rect) -> Result<Image, Fail> {
        let all = self.ipc.ask(3, "")?;
        let all = all.as_array().into_iter().flatten();
        let mut of = all.filter(|o| o["active"] == true && rect(&o["rect"]).has(part.x, part.y));
        let screen = of.next().ok_or("There is no screen there.")?;
        if screen["transform"] != "normal" {
            return Err("This screen is turned, and Skanda cannot take pictures of it yet.".into());
        }
        let whole = rect(&screen["rect"]);
        let outputs = self.line.outputs()?;
        let output = outputs.iter().find(|(_, name)| screen["name"] == **name);
        let (output, _) = output.ok_or("There is no screen there.")?;

        let handle = self.line.queue.handle();
        let copier: ZwlrScreencopyManagerV1 = self
            .line
            .globals
            .bind(&handle, 1..=1, ())
            .map_err(|_| NOT_HERE)?;
        let (x, y) = (part.x - whole.x, part.y - whole.y);
        let frame = copier.capture_output_region(1, output, x, y, part.w, part.h, &handle, ());
        self.line.settle()?;
        let none = "The desktop gave no picture.";
        let shape = self.line.heard.shape.take().ok_or(none)?;
        let (format, w, h, stride) = shape;
        // Where red and blue are in the four bytes of a dot.
        let (red, blue) = match format {
            wl_shm::Format::Xrgb8888 | wl_shm::Format::Argb8888 => (2, 0),
            wl_shm::Format::Xbgr8888 | wl_shm::Format::Abgr8888 => (0, 2),
            _ => return Err("The desktop gives pictures in a form Skanda does not know.".into()),
        };
        let file = memory((stride * h) as usize)?;
        let buffer = self.line.buffer(&file, shape)?;
        frame.copy(&buffer);
        while self.line.heard.copied.is_none() {
            let heard = self.line.queue.blocking_dispatch(&mut self.line.heard);
            heard.map_err(lost)?;
        }
        if self.line.heard.copied.take() != Some(true) {
            return Err(none.into());
        }
        let mut raw = vec![0; (stride * h) as usize];
        file.read_exact_at(&mut raw, 0).map_err(|e| e.to_string())?;
        frame.destroy();
        buffer.destroy();
        let mut rows: Vec<&[u8]> = raw.chunks(stride as usize).collect();
        if self.line.heard.upside_down {
            rows.reverse();
        }
        let dots = rows.iter().flat_map(|row| row[..w as usize * 4].chunks(4));
        let dots = dots.flat_map(|dot| [dot[red], dot[1], dot[blue]]).collect();
        Ok(Image { w, h, dots })
    }

    fn to(&mut self, x: i32, y: i32) -> Result<(), Fail> {
        // The compositor takes a place as a part of all screens together.
        let screens = self.screens()?;
        let left = screens.iter().map(|s| s.rect.x).min().unwrap_or(0);
        let top = screens.iter().map(|s| s.rect.y).min().unwrap_or(0);
        let right = screens.iter().map(|s| s.rect.x + s.rect.w).max();
        let bottom = screens.iter().map(|s| s.rect.y + s.rect.h).max();
        let (w, h) = (right.unwrap_or(1) - left, bottom.unwrap_or(1) - top);
        let (x, y) = ((x - left) as u32, (y - top) as u32);
        let time = self.time();
        self.line
            .pointer
            .motion_absolute(time, x, y, w as u32, h as u32);
        self.line.pointer.frame();
        Ok(())
    }

    fn button(&mut self, button: u8, down: bool) -> Result<(), Fail> {
        // Linux has left, right, middle.
        let code = [0x110, 0x112, 0x111][usize::from(button - 1)];
        let state = if down {
            ButtonState::Pressed
        } else {
            ButtonState::Released
        };
        self.line.pointer.button(self.time(), code, state);
        self.line.pointer.frame();
        Ok(())
    }

    fn wheel(&mut self, right: i32, down: i32) -> Result<(), Fail> {
        let time = self.time();
        let pointer = &self.line.pointer;
        for (axis, step) in [
            (Axis::HorizontalScroll, right),
            (Axis::VerticalScroll, down),
        ] {
            if step != 0 {
                pointer.axis_source(AxisSource::Wheel);
                pointer.axis_discrete(time, axis, f64::from(step) * 15.0, step);
                pointer.frame();
            }
        }
        self.line.settle()
    }

    fn key(&mut self, sym: u32) -> Result<(u32, bool), Fail> {
        if let Some(key) = us_key(sym) {
            return Ok(key);
        }
        let at = match self.spare.iter().position(|s| *s == sym) {
            Some(at) => at,
            None => {
                if self.spare.len() == SPARE {
                    self.spare.clear();
                }
                // X11 programs look up a key after it came, in the newest layout.
                std::thread::sleep(Duration::from_millis(if self.spare.is_empty() {
                    40
                } else {
                    5
                }));
                self.spare.push(sym);
                let spare = self.spare.clone();
                self.line.layout(&spare)?;
                self.line.settle()?;
                self.spare.len() - 1
            }
        };
        Ok((F13 + at as u32, false))
    }

    fn press(&mut self, key: u32, down: bool, mods: u32) -> Result<(), Fail> {
        let time = self.time();
        self.line.keyboard.key(time, key, down.into());
        self.line.keyboard.modifiers(mods, 0, 0, 0);
        Ok(())
    }

    fn settle(&mut self) -> Result<(), Fail> {
        self.line.settle()
    }
}

/// What the stop key does in Sway: nothing but to tell who listens.
const STOP: &str = "nop skanda-stop";

/// The mark over all windows, and a binding in the running Sway for the stop
/// key. No file is changed.
pub struct Guard {
    line: Line,
    ipc: Ipc,
    /// Tells of bindings and of a configuration that was read again.
    news: Ipc,
    bound: bool,
    marks: usize,
    looked: Instant,
}

/// Whether a configuration has its own use for the stop key. Files that it
/// includes are not seen.
fn taken(config: &str) -> bool {
    let words = |line: &str| {
        line.split_whitespace()
            .map(str::to_owned)
            .collect::<Vec<_>>()
    };
    let lines: Vec<Vec<String>> = config.lines().map(words).collect();
    let named = |key: &str| {
        let set = |l: &&Vec<String>| l.len() > 2 && l[0] == "set" && l[1].eq_ignore_ascii_case(key);
        lines.iter().find(set).map_or(key, |l| &l[2]).to_lowercase()
    };
    let parts = |word: &String| {
        let mut parts: Vec<String> = word.split('+').map(named).collect();
        parts.sort();
        parts
    };
    let is = |parts: &[String]| {
        parts.len() == 3
            && parts.iter().any(|p| p == "escape")
            && parts.iter().any(|p| p == "mod1" || p == "alt")
            && parts.iter().any(|p| p == "ctrl" || p == "control")
    };
    let used = lines
        .iter()
        .filter(|l| l.first().is_some_and(|w| !w.starts_with('#')));
    used.flatten().any(|word| is(&parts(word)))
}

impl Guard {
    pub fn open(wayland: &Path) -> Result<Self, Fail> {
        let mut ipc = Ipc::open(wayland)?;
        let mut news = Ipc::open(wayland)?;
        let free = !taken(ipc.ask(9, "")?["config"].as_str().unwrap_or_default());
        let listens = news.ask(2, r#"["binding","workspace"]"#)?["success"] == true;
        let mut guard = Self {
            line: Line::open(wayland)?,
            ipc,
            news,
            bound: false,
            marks: 0,
            looked: Instant::now(),
        };
        if free && listens {
            guard.bind()?;
        }
        guard.show()?;
        Ok(guard)
    }

    fn bind(&mut self) -> Result<(), Fail> {
        let command = format!("mode default bindsym {STOP_KEY} {STOP}");
        self.bound = self.ipc.command(&command)?;
        Ok(())
    }

    /// Draws the mark on every screen. Clicks go through it.
    fn show(&mut self) -> Result<(), Fail> {
        let (w, h, mut dots) = mark(self.bound);
        for dot in dots.chunks_mut(4) {
            let alpha = u32::from(dot[3]);
            let under = |c: u8| (u32::from(c) * alpha / 255) as u8;
            (dot[0], dot[1], dot[2]) = (under(dot[2]), under(dot[1]), under(dot[0]));
        }
        let file = memory(dots.len())?;
        file.write_all_at(&dots, 0).map_err(|e| e.to_string())?;
        let shape = (wl_shm::Format::Argb8888, w as i32, h as i32, w as i32 * 4);

        let handle = self.line.queue.handle();
        let globals = &self.line.globals;
        let compositor: WlCompositor = globals.bind(&handle, 3..=4, ()).map_err(lost)?;
        let layers: ZwlrLayerShellV1 = globals.bind(&handle, 1..=1, ()).map_err(lost)?;
        let nowhere = compositor.create_region(&handle, ());
        let mut surfaces = Vec::new();
        for (output, _) in self.line.outputs()? {
            let surface = compositor.create_surface(&handle, ());
            let layer = layers.get_layer_surface(
                &surface,
                Some(&output),
                Layer::Overlay,
                "skanda-control".into(),
                &handle,
                (),
            );
            layer.set_size(w as u32 / 2, h as u32 / 2);
            layer.set_anchor(Anchor::Top);
            layer.set_margin(10, 0, 0, 0);
            layer.set_exclusive_zone(-1);
            layer.set_keyboard_interactivity(KeyboardInteractivity::None);
            surface.set_input_region(Some(&nowhere));
            surface.set_buffer_scale(2);
            surface.commit();
            surfaces.push((surface, layer));
        }
        self.line.settle()?;
        for (surface, layer) in &surfaces {
            if self.line.heard.ready.contains(layer) {
                let buffer = self.line.buffer(&file, shape)?;
                surface.attach(Some(&buffer), 0, 0);
                surface.damage_buffer(0, 0, w as i32, h as i32);
                surface.commit();
                self.marks += 1;
            }
        }
        self.line.settle()?;
        if self.marks == 0 {
            return Err("The mark cannot be shown on this desktop.".into());
        }
        Ok(())
    }
}

impl super::Guard for Guard {
    fn stop_key(&self) -> bool {
        self.bound
    }

    fn wait(&mut self) -> Result<News, Fail> {
        let mut polled = [
            libc::pollfd {
                fd: self.news.0.as_raw_fd(),
                events: libc::POLLIN,
                revents: 0,
            },
            libc::pollfd {
                fd: self.line.queue.as_fd().as_raw_fd(),
                events: libc::POLLIN,
                revents: 0,
            },
        ];
        // SAFETY: `polled` has two entries, and both descriptors are open.
        unsafe { libc::poll(polled.as_mut_ptr(), 2, 100) };
        if polled[0].revents != 0 {
            let (_, event) = self.news.read()?;
            if event["binding"]["command"] == STOP {
                return Ok(News::Stop);
            }
            // Bindings made in a running Sway are gone then.
            if event["change"] == "reload" && self.bound {
                self.bind()?;
            }
        }
        if polled[1].revents != 0 {
            self.line.settle()?;
            if self.line.heard.closed >= self.marks {
                return Err("The mark is no longer shown.".into());
            }
        }
        if self.looked.elapsed() > Duration::from_secs(1) {
            self.looked = Instant::now();
            if self.ipc.locked()? {
                return Ok(News::Locked);
            }
        }
        Ok(News::None)
    }
}

impl Drop for Guard {
    fn drop(&mut self) {
        if self.bound {
            let command = format!("mode default unbindsym {STOP_KEY}");
            let _ = self.ipc.command(&command);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_window_on_top_is_found() {
        let window = |id: u64, x: i64, full: u8| {
            json!({ "id": id, "pid": 7, "name": "w", "app_id": "a", "visible": true, "focused": false,
                    "fullscreen_mode": full, "nodes": [], "floating_nodes": [],
                    "rect": { "x": x, "y": 0, "width": 100, "height": 100 } })
        };
        let top = |tree: &Value, x| {
            let mut all = Vec::new();
            nodes(tree, false, &mut all);
            on_top(all, x, 50).map(|w| w.id)
        };
        let tree = json!({ "nodes": [window(1, 0, 0)], "floating_nodes": [window(2, 50, 0), window(3, 90, 0)] });
        assert_eq!(top(&tree, 10), Some(1));
        assert_eq!(top(&tree, 60), Some(2));
        assert_eq!(top(&tree, 95), Some(3));
        assert_eq!(top(&tree, 300), None);
        let tree = json!({ "nodes": [window(1, 0, 1)], "floating_nodes": [window(2, 0, 0)] });
        assert_eq!(top(&tree, 10), Some(1));
    }

    #[test]
    fn a_stop_key_that_the_user_has_taken_is_left_alone() {
        assert!(taken("bindsym Ctrl+Alt+Escape exec lock"));
        assert!(taken(
            "set $mod Mod1\nbindsym {\n  --locked $mod+Control+escape exit\n}"
        ));
        assert!(!taken(
            "# bindsym Ctrl+Alt+Escape x\nset $mod Mod4\nbindsym $mod+Ctrl+Escape exit"
        ));
    }

    #[test]
    fn every_printable_key_of_the_us_layout_is_there() {
        for c in ' '..='~' {
            assert!(us_key(c as u32).is_some(), "{c}");
        }
        assert_eq!(us_key(u32::from('@')), Some((3, true)));
        assert_eq!(us_key(u32::from('/')), Some((53, false)));
        assert_eq!(us_key(0xe9), None);
    }
}
