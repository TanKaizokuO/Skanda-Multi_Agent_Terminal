//! A green window for `tests/desktop.rs` on macOS. It writes what it gets and
//! how it is as lines of JSON. It is no part of Skanda.

#[cfg(not(target_os = "macos"))]
fn main() {}

#[cfg(target_os = "macos")]
fn main() {
    mac::run();
}

#[cfg(target_os = "macos")]
mod mac {
    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::{MainThreadMarker, MainThreadOnly};
    use objc2_app_kit::*;
    use objc2_foundation::{NSPoint, NSRect, NSSize, NSString, NSTimer};
    use serde_json::{Value, json};
    use std::cell::RefCell;
    use std::io::Write;
    use std::ptr::NonNull;

    fn say(what: &Value) {
        println!("{what}");
    }

    /// From the corner at the bottom, where AppKit counts from, to the one at the top.
    fn from_top(y: f64, main: MainThreadMarker) -> f64 {
        NSScreen::screens(main).objectAtIndex(0).frame().size.height - y
    }

    fn heard(event: &NSEvent, main: MainThreadMarker) {
        let kind = event.r#type();
        if kind == NSEventType::KeyDown {
            let key = event.charactersIgnoringModifiers().unwrap_or_default();
            let flags = event.modifierFlags().0 & 0x00fe_0000;
            say(&json!({"key": {"key": key.to_string(), "flags": flags}}));
        } else if kind == NSEventType::ScrollWheel {
            say(&json!({"wheel": {"x": event.scrollingDeltaX(), "y": event.scrollingDeltaY()}}));
        } else if let Some(window) = event.window(main) {
            let at = window.convertPointToScreen(event.locationInWindow());
            say(&json!({"down": {
                "button": event.buttonNumber(), "count": event.clickCount(),
                "x": at.x, "y": from_top(at.y, main),
            }}));
        }
    }

    /// Becomes a window that asks the user, as that of Skanda is.
    fn offer(socket: &str) -> std::os::unix::net::UnixStream {
        let mut stream = std::os::unix::net::UnixStream::connect(socket).unwrap();
        for request in [
            json!({"id": 1, "method": "hello", "params": {"protocol": 1, "events": false}}),
            json!({"id": 2, "method": "tools.offer", "params": {"groups": []}}),
        ] {
            let body = request.to_string();
            let length = (body.len() as u32 + 1).to_le_bytes();
            stream.write_all(&length).unwrap();
            stream.write_all(&[0]).unwrap();
            stream.write_all(body.as_bytes()).unwrap();
        }
        stream
    }

    pub fn run() {
        let words: Vec<String> = std::env::args().collect();
        let has = |word: &str| words.iter().position(|w| w == word);
        let (secure, mut full) = (has("--secure").is_some(), has("--full").is_some());
        let _asks = has("--offer").map(|i| offer(&words[i + 1]));

        let main = MainThreadMarker::new().unwrap();
        let app = NSApplication::sharedApplication(main);
        app.setActivationPolicy(NSApplicationActivationPolicy::Regular);
        let free = NSScreen::screens(main).objectAtIndex(0).visibleFrame();
        let size = NSSize {
            width: 600.0,
            height: 400.0,
        };
        let at = NSRect {
            origin: NSPoint {
                x: (free.origin.x + (free.size.width - size.width) / 2.0).round(),
                y: free.origin.y + free.size.height - size.height - 30.0,
            },
            size,
        };
        // SAFETY: a window that is kept here, and never closed.
        let window = unsafe {
            NSWindow::initWithContentRect_styleMask_backing_defer(
                NSWindow::alloc(main),
                at,
                NSWindowStyleMask::Titled | NSWindowStyleMask::Resizable,
                NSBackingStoreType::Buffered,
                false,
            )
        };
        window.setTitle(&NSString::from_str("Target"));
        window.setCollectionBehavior(NSWindowCollectionBehavior::FullScreenPrimary);
        let ground = NSColor::colorWithSRGBRed_green_blue_alpha(0.0, 0.8, 0.0, 1.0);
        let inner = NSRect {
            origin: NSPoint { x: 0.0, y: 0.0 },
            size,
        };
        let (view, field): (Retained<NSView>, _) = if secure {
            let field = NSSecureTextField::initWithFrame(NSSecureTextField::alloc(main), inner);
            (
                field.clone().into_super().into_super().into_super(),
                Ok(field),
            )
        } else {
            let text = NSTextView::initWithFrame(NSTextView::alloc(main), inner);
            text.setBackgroundColor(&ground);
            (text.clone().into_super().into_super(), Err(text))
        };
        window.setContentView(Some(&view));
        window.makeKeyAndOrderFront(None);
        window.makeFirstResponder(Some(&view));
        #[allow(deprecated)]
        app.activateIgnoringOtherApps(true);

        let hear = RcBlock::new(move |event: NonNull<NSEvent>| {
            // SAFETY: an event that lives while this runs, on the first thread.
            heard(unsafe { event.as_ref() }, main);
            event.as_ptr()
        });
        let kinds = NSEventMask::KeyDown
            | NSEventMask::ScrollWheel
            | NSEventMask::LeftMouseDown
            | NSEventMask::RightMouseDown
            | NSEventMask::OtherMouseDown;
        // SAFETY: the block gives back the event that it got.
        let _monitor =
            unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(kinds, &hear) };

        let last = RefCell::new(Value::Null);
        let full = RefCell::new(std::mem::take(&mut full));
        let look = RcBlock::new(move |_: NonNull<NSTimer>| {
            let rect = window.frame();
            let text = match &field {
                Ok(field) => field.stringValue(),
                Err(text) => text.string(),
            };
            let front = window.isKeyWindow();
            let now = json!({"state": {
                "id": window.windowNumber(),
                "front": front,
                "full": window.styleMask().contains(NSWindowStyleMask::FullScreen),
                "rect": [rect.origin.x as i64, from_top(rect.origin.y + rect.size.height, main) as i64,
                         rect.size.width as i64, rect.size.height as i64],
                "text": text.to_string(),
            }});
            if *last.borrow() != now {
                say(&now);
                *last.borrow_mut() = now;
            }
            if front && full.replace(false) {
                window.toggleFullScreen(None);
            }
        });
        // SAFETY: the timer runs on this thread, which the block never leaves.
        let _timer =
            unsafe { NSTimer::scheduledTimerWithTimeInterval_repeats_block(0.02, true, &look) };
        app.run();
    }
}
