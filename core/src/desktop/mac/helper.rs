//! `core --mark`: a small app without a place in the Dock. Its first thread
//! runs the loop of AppKit, and everything here but the reading of questions
//! happens on that thread.

use super::super::mac_plain::{self as plain, Ask, Layout, Said, TRY};
use super::super::mark_file;
use super::{entries, places};
use block2::RcBlock;
use dispatch2::DispatchQueue;
use objc2::rc::Retained;
use objc2::{AnyThread, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSApplication, NSApplicationActivationPolicy, NSBackingStoreType, NSColor, NSImage,
    NSImageView, NSPanel, NSScreen, NSScreenSaverWindowLevel, NSWindow, NSWindowCollectionBehavior,
    NSWindowStyleMask, NSWorkspace,
};
use objc2_core_foundation::{CFData, CFString};
use objc2_core_graphics::{CGDisplayBounds, CGMainDisplayID};
use objc2_foundation::{
    NSActivityOptions, NSData, NSPoint, NSProcessInfo, NSRect, NSSize, NSString, NSTimer,
};
use std::cell::RefCell;
use std::ffi::c_void;
use std::io::{BufRead, Write};
use std::process::ExitCode;
use std::ptr::{NonNull, null, null_mut};

/// The parts of the Carbon framework that Apple still offers and no crate has,
/// as its headers declare them.
mod carbon {
    use super::{CFString, c_void};

    #[repr(C)]
    pub struct EventTypeSpec {
        pub class: u32,
        pub kind: u32,
    }

    #[repr(C)]
    pub struct EventHotKeyID {
        pub signature: u32,
        pub id: u32,
    }

    pub type Handler = extern "C" fn(*mut c_void, *mut c_void, *mut c_void) -> i32;

    #[link(name = "Carbon", kind = "framework")]
    unsafe extern "C" {
        // `CarbonEvents.h` and `CarbonEventsCore.h`.
        pub fn GetApplicationEventTarget() -> *mut c_void;
        pub fn InstallEventHandler(
            target: *mut c_void,
            handler: Handler,
            count: usize,
            list: *const EventTypeSpec,
            data: *mut c_void,
            out: *mut *mut c_void,
        ) -> i32;
        pub fn RegisterEventHotKey(
            code: u32,
            modifiers: u32,
            id: EventHotKeyID,
            target: *mut c_void,
            options: u32,
            out: *mut *mut c_void,
        ) -> i32;
        // `TextInputSources.h`.
        pub static kTISPropertyUnicodeKeyLayoutData: &'static CFString;
        pub fn TISCopyCurrentKeyboardLayoutInputSource() -> *mut c_void;
        pub fn TISGetInputSourceProperty(source: *mut c_void, key: &CFString) -> *mut c_void;
        // `Events.h` and `UnicodeUtilities.h`.
        pub fn LMGetKbdType() -> u8;
        pub fn UCKeyTranslate(
            layout: *const c_void,
            code: u16,
            action: u16,
            modifiers: u32,
            keyboard: u32,
            options: u32,
            dead: *mut u32,
            room: usize,
            length: *mut usize,
            text: *mut u16,
        ) -> i32;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        pub fn CFRelease(of: *const c_void);
    }
}

/// Tells the core. Without the core this has no reason to go on.
fn say(said: &Said) {
    let text = serde_json::to_string(said).unwrap_or_default();
    let mut out = std::io::stdout().lock();
    if writeln!(out, "{text}").and_then(|()| out.flush()).is_err() {
        std::process::exit(0);
    }
}

pub fn run() -> ExitCode {
    if let Err(why) = plain::tried(std::env::var_os(TRY).as_deref()) {
        eprintln!("core: {why}");
        return ExitCode::from(2);
    }
    let Some(main) = MainThreadMarker::new() else {
        return ExitCode::FAILURE;
    };
    let app = NSApplication::sharedApplication(main);
    // A program without a bundle may show no window before this. It is not
    // brought to the front, so the keyboard stays where it is.
    if !app.setActivationPolicy(NSApplicationActivationPolicy::Accessory) {
        say(&Said::Broken(
            "macOS does not let the mark be shown.".into(),
        ));
        return ExitCode::FAILURE;
    }
    // Or macOS slows down the timer of a program that nobody uses.
    let _awake = NSProcessInfo::processInfo().beginActivityWithOptions_reason(
        NSActivityOptions::UserInitiatedAllowingIdleSystemSleep,
        &NSString::from_str("The mark of Skanda is shown"),
    );
    let stop_key = take_stop_key();
    let Some(image) = image(stop_key) else {
        say(&Said::Broken("The mark could not be drawn.".into()));
        return ExitCode::FAILURE;
    };
    let marks = RefCell::new(Marks {
        stop_key,
        image,
        panels: Vec::new(),
        ready: false,
    });
    let look = RcBlock::new(move |_: NonNull<NSTimer>| marks.borrow_mut().look(main));
    // SAFETY: the timer runs the block only on the loop of this thread, so what
    // the block holds never leaves it.
    let _timer =
        unsafe { NSTimer::scheduledTimerWithTimeInterval_repeats_block(0.25, true, &look) };
    std::thread::spawn(listen);
    app.run();
    ExitCode::SUCCESS
}

/// Reads what the core asks, and ends this process with the core.
fn listen() {
    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
        let Ok(what) = serde_json::from_str::<Ask>(&line) else {
            break;
        };
        DispatchQueue::main().exec_async(move || {
            if let Some(main) = MainThreadMarker::new() {
                say(&answer(&what, main));
            }
        });
    }
    std::process::exit(0);
}

fn answer(what: &Ask, main: MainThreadMarker) -> Said {
    match *what {
        Ask::Front => {
            let front = NSWorkspace::sharedWorkspace().frontmostApplication();
            let pid = front.map(|app| app.processIdentifier());
            Said::Front(pid.and_then(|pid| pid.try_into().ok()))
        }
        Ask::Under(x, y) => {
            let height = CGDisplayBounds(CGMainDisplayID()).size.height;
            let (x, y) = plain::upward(plain::middle(x, y), height);
            let at = NSPoint { x, y };
            let id = NSWindow::windowNumberAtPoint_belowWindowWithWindowNumber(at, 0, main);
            Said::Under(id.try_into().unwrap_or(0))
        }
        Ask::Layout => Said::Layout(layout()),
    }
}

extern "C" fn stop(_: *mut c_void, _: *mut c_void, _: *mut c_void) -> i32 {
    say(&Said::Stop);
    0
}

/// Ctrl+Option+Escape in front of any app. It needs no permission, and the app
/// in front never sees the key. `false` if another program has it for itself.
fn take_stop_key() -> bool {
    const KEYBOARD: u32 = u32::from_be_bytes(*b"keyb");
    const HOT_KEY_PRESSED: u32 = 5;
    const ESCAPE: u32 = 0x35;
    const CONTROL_AND_OPTION: u32 = 0x1000 | 0x0800;
    /// Nobody else gets the key meanwhile, or this fails.
    const EXCLUSIVE: u32 = 1;
    let kind = carbon::EventTypeSpec {
        class: KEYBOARD,
        kind: HOT_KEY_PRESSED,
    };
    let id = carbon::EventHotKeyID {
        signature: u32::from_be_bytes(*b"skan"),
        id: 1,
    };
    let mut key = null_mut();
    // SAFETY: on the first thread, as the headers ask. `kind` and `key` live
    // through the calls, and `stop` is there for as long as the process. Key and
    // handler are never given back: they go with the process.
    unsafe {
        let target = carbon::GetApplicationEventTarget();
        carbon::InstallEventHandler(target, stop, 1, &raw const kind, null_mut(), null_mut()) == 0
            && carbon::RegisterEventHotKey(
                ESCAPE,
                CONTROL_AND_OPTION,
                id,
                target,
                EXCLUSIVE,
                &raw mut key,
            ) == 0
            && !key.is_null()
    }
}

/// What each key gives in the layout in use. Keys that wait for a second one,
/// as for an accent, are left out.
fn layout() -> Layout {
    let mut found = Layout::default();
    // SAFETY: on the first thread, as the header asks. The data belongs to the
    // source, which is given back after its last use.
    unsafe {
        let source = carbon::TISCopyCurrentKeyboardLayoutInputSource();
        if source.is_null() {
            return found;
        }
        let key = carbon::kTISPropertyUnicodeKeyLayoutData;
        let data = carbon::TISGetInputSourceProperty(source, key).cast::<CFData>();
        let data = data.as_ref().map_or(null(), CFData::byte_ptr);
        if !data.is_null() {
            for shift in [false, true] {
                for code in plain::character_keys() {
                    let c = translate(data.cast(), code, shift);
                    found.0.extend(c.map(|c| (code, shift, c)));
                }
            }
        }
        carbon::CFRelease(source);
    }
    found
}

/// # Safety
/// `layout` has to be the layout data of an input source that still lives.
unsafe fn translate(layout: *const c_void, code: u16, shift: bool) -> Option<char> {
    const SHIFT: u32 = 0x0200 >> 8;
    const DOWN: u16 = 0;
    let (mut dead, mut length, mut text) = (0u32, 0usize, [0u16; 4]);
    // SAFETY: what is written to lives through the call and has the room that
    // is said; `layout` is as the caller promises.
    let result = unsafe {
        carbon::UCKeyTranslate(
            layout,
            code,
            DOWN,
            if shift { SHIFT } else { 0 },
            carbon::LMGetKbdType().into(),
            0,
            &raw mut dead,
            text.len(),
            &raw mut length,
            text.as_mut_ptr(),
        )
    };
    if result != 0 || dead != 0 {
        return None;
    }
    let mut all = char::decode_utf16(text.iter().copied().take(length));
    match (all.next(), all.next()) {
        (Some(Ok(c)), None) if !c.is_control() => Some(c),
        _ => None,
    }
}

fn image(stop_key: bool) -> Option<Retained<NSImage>> {
    let file = NSData::with_bytes(mark_file(stop_key));
    let image = NSImage::initWithData(NSImage::alloc(), &file)?;
    // It is drawn at twice its size, for Retina screens.
    let drawn = image.representations().firstObject()?;
    image.setSize(NSSize {
        width: drawn.pixelsWide() as f64 / 2.0,
        height: drawn.pixelsHigh() as f64 / 2.0,
    });
    Some(image)
}

/// A mark for each screen.
struct Marks {
    stop_key: bool,
    image: Retained<NSImage>,
    /// With the place it was made for.
    panels: Vec<(NSRect, Retained<NSPanel>)>,
    ready: bool,
}

impl Marks {
    /// Keeps the marks in place, and tells the core of them only while the
    /// window server has one on every screen.
    fn look(&mut self, main: MainThreadMarker) {
        self.place(main);
        let own = std::process::id();
        let seen = entries(true).and_then(|shown| Ok(plain::marked(&shown, own, &places()?)));
        match seen {
            Ok(true) if self.ready => say(&Said::Seen),
            Ok(true) => {
                self.ready = true;
                say(&Said::Ready(self.stop_key));
            }
            // The core ends it when this goes on.
            Ok(false) => {}
            Err(why) => say(&Said::Broken(why)),
        }
    }

    fn place(&mut self, main: MainThreadMarker) {
        let size = self.image.size();
        let wanted: Vec<NSRect> = NSScreen::screens(main)
            .iter()
            .map(|screen| below_the_top(&screen, size))
            .collect();
        if !self.panels.iter().map(|(at, _)| at).eq(&wanted) {
            for (_, old) in self.panels.drain(..) {
                old.close();
            }
            let new = wanted
                .into_iter()
                .map(|at| (at, panel(at, &self.image, main)));
            self.panels.extend(new);
        }
        for (_, panel) in &self.panels {
            // To the front of its level, and without the keyboard.
            panel.orderFrontRegardless();
        }
    }
}

/// At the top in the middle, below the menu bar and the camera.
fn below_the_top(screen: &NSScreen, size: NSSize) -> NSRect {
    let (all, free) = (screen.frame(), screen.visibleFrame());
    let camera = all.origin.y + all.size.height - screen.safeAreaInsets().top;
    let top = (free.origin.y + free.size.height).min(camera);
    NSRect {
        origin: NSPoint {
            x: (all.origin.x + (all.size.width - size.width) / 2.0).round(),
            y: (top - 10.0 - size.height).round(),
        },
        size,
    }
}

fn panel(at: NSRect, image: &NSImage, main: MainThreadMarker) -> Retained<NSPanel> {
    let panel = NSPanel::initWithContentRect_styleMask_backing_defer(
        NSPanel::alloc(main),
        at,
        // A window without a border never gets the keyboard.
        NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel,
        NSBackingStoreType::Buffered,
        false,
    );
    // SAFETY: it is held here, and must not be let go a second time.
    unsafe { panel.setReleasedWhenClosed(false) };
    panel.setLevel(NSScreenSaverWindowLevel);
    panel.setCollectionBehavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::FullScreenAuxiliary
            | NSWindowCollectionBehavior::Stationary
            | NSWindowCollectionBehavior::IgnoresCycle,
    );
    // Clicks go to what lies below.
    panel.setIgnoresMouseEvents(true);
    panel.setHidesOnDeactivate(false);
    panel.setOpaque(false);
    panel.setBackgroundColor(Some(&NSColor::clearColor()));
    panel.setHasShadow(false);
    panel.setContentView(Some(&NSImageView::imageViewWithImage(image, main)));
    panel
}
