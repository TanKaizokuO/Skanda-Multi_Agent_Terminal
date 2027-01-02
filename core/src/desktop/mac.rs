//! macOS: pointer and keyboard through Quartz events, pictures through
//! ScreenCaptureKit, and the windows from the list of the window server. All of
//! them may be used from any thread of a program without a window.
//!
//! AppKit, the keyboard layouts and the stop key may not: they want the first
//! thread of a process, and that thread in the loop of an app. The core has
//! neither, so for as long as there is control it runs itself once more as
//! `core --mark` (`mac/helper.rs`). That process shows the mark, has the stop
//! key and answers what only AppKit knows. Mark and key go when it ends, and it
//! ends with the core.
//!
//! Nothing here runs before the gate of `mac_plain::tried` is open.

use super::mac_plain::{self as plain, Ask, Entry, Layout, Press, Said, Session};
use super::{Desktop, Fail, Image, News, Rect, Screen, Window};
use block2::RcBlock;
use objc2::rc::Retained;
use objc2::{AnyThread, available};
use objc2_core_foundation::{
    CFArray, CFBoolean, CFDictionary, CFNumber, CFRetained, CFString, CFType, CGPoint, CGRect,
    CGSize,
};
use objc2_core_graphics as cg;
use objc2_foundation::{NSArray, NSError};
use objc2_screen_capture_kit::{
    SCCaptureResolutionType, SCContentFilter, SCDisplay, SCScreenshotManager, SCShareableContent,
    SCStreamConfiguration,
};
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::sync::{Mutex, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

pub mod helper;

/// How long the mark may take to appear. Calls wait for it for 5 seconds.
const START: Duration = Duration::from_secs(4);
/// How long the mark may go unseen, as while the user changes the desktop.
const UNSEEN: Duration = Duration::from_secs(3);
const ANSWER: Duration = Duration::from_secs(2);
const PICTURE: Duration = Duration::from_secs(8);

const NO_LIST: &str = "macOS does not say which windows there are.";
const NO_PICTURE: &str = "macOS gave no picture of the screen.";
const NO_EVENT: &str = "macOS did not take this.";
const NO_MARK: &str = "The mark on the screen has gone.";

/// The gate, and whether this macOS can do it at all.
fn allowed() -> Result<(), Fail> {
    plain::tried(std::env::var_os(plain::TRY).as_deref())?;
    // Pictures of single moments (`SCScreenshotManager`) came with it.
    if !available!(macos = 14.0) {
        return Err("Skanda needs macOS 14 or newer for this.".into());
    }
    if cg::CGSessionCopyCurrentDictionary().is_none() {
        return Err("Skanda was started without a desktop.".into());
    }
    Ok(())
}

type Words = CFDictionary<CFString, CFType>;

fn number(of: &Words, key: &CFString) -> Option<i64> {
    of.get(key)?.downcast_ref::<CFNumber>()?.as_i64()
}

fn text(of: &Words, key: &CFString) -> String {
    let found = of.get(key);
    let found = found.as_ref().and_then(|v| v.downcast_ref::<CFString>());
    found.map(ToString::to_string).unwrap_or_default()
}

fn points(r: CGRect) -> Rect {
    plain::rect(r.origin.x, r.origin.y, r.size.width, r.size.height)
}

fn entry(of: &Words) -> Option<Entry> {
    // SAFETY: constants of CoreGraphics that are there from the start.
    let (id, pid, layer, alpha, bounds, app, title) = unsafe {
        (
            cg::kCGWindowNumber,
            cg::kCGWindowOwnerPID,
            cg::kCGWindowLayer,
            cg::kCGWindowAlpha,
            cg::kCGWindowBounds,
            cg::kCGWindowOwnerName,
            cg::kCGWindowName,
        )
    };
    let place = of.get(bounds)?;
    let mut rect = CGRect::ZERO;
    // SAFETY: the function checks what is in the dictionary, and `rect` lives.
    let read =
        unsafe { cg::CGRectMakeWithDictionaryRepresentation(place.downcast_ref(), &raw mut rect) };
    let alpha = of.get(alpha)?.downcast_ref::<CFNumber>()?.as_f64()?;
    Some(Entry {
        id: number(of, id)?.try_into().ok()?,
        pid: number(of, pid)?.try_into().ok()?,
        layer: number(of, layer)?.try_into().ok()?,
        clear: alpha <= 0.0,
        app: text(of, app),
        title: text(of, title),
        rect: read.then(|| points(rect))?,
    })
}

/// The windows on the screens from front to back, or all there are.
fn entries(shown: bool) -> Result<Vec<Entry>, Fail> {
    let which = if shown {
        cg::CGWindowListOption::OptionOnScreenOnly
    } else {
        cg::CGWindowListOption::OptionAll
    };
    let list = cg::CGWindowListCopyWindowInfo(which, cg::kCGNullWindowID).ok_or(NO_LIST)?;
    // SAFETY: documented to be an array of dictionaries, whose keys are strings.
    let list = unsafe { CFRetained::cast_unchecked::<CFArray<Words>>(list) };
    Ok(list.iter().filter_map(|one| entry(&one)).collect())
}

/// The screens that show something, the main one first.
fn displays() -> Result<Vec<(u32, Rect)>, Fail> {
    let mut ids = [0u32; 32];
    let mut count = 0;
    // SAFETY: room for as many as is said, and a live counter.
    let result = unsafe { cg::CGGetActiveDisplayList(32, ids.as_mut_ptr(), &raw mut count) };
    if result != cg::CGError::Success || count == 0 {
        return Err("There is no screen.".into());
    }
    let mut all: Vec<(u32, Rect)> = Vec::new();
    for &id in &ids[..(count as usize).min(ids.len())] {
        let rect = points(cg::CGDisplayBounds(id));
        // Screens that show the same lie in the same place.
        if !all.iter().any(|(_, other)| *other == rect) {
            all.push((id, rect));
        }
    }
    Ok(all)
}

fn places() -> Result<Vec<Rect>, Fail> {
    Ok(displays()?.into_iter().map(|(_, rect)| rect).collect())
}

fn session() -> Option<Session> {
    let words = cg::CGSessionCopyCurrentDictionary()?;
    // SAFETY: documented to have strings as keys.
    let words = unsafe { CFRetained::cast_unchecked::<Words>(words) };
    let says = |key: &'static str| {
        let value = words.get(&CFString::from_static_str(key))?;
        let yes = value.downcast_ref::<CFBoolean>().map(CFBoolean::as_bool);
        let count = || Some(value.downcast_ref::<CFNumber>()?.as_i64()? != 0);
        // A word of another kind says nothing that can be relied on.
        Some(yes.or_else(count))
    };
    Some(Session {
        // `kCGSessionOnConsoleKey`.
        on_console: says("kCGSSessionOnConsoleKey").flatten(),
        // Apple does not document this one, and has nothing else that tells.
        locked: says("CGSSessionScreenIsLocked").map(|yes| yes.unwrap_or(true)),
    })
}

fn locked() -> Result<bool, Fail> {
    Ok(plain::locked(session(), &entries(true)?, &places()?))
}

pub struct Mac {
    source: CFRetained<cg::CGEventSource>,
    /// Where the pointer was sent, and how often a button went down there.
    at: CGPoint,
    clicks: i64,
    layout: Option<Layout>,
}

impl Mac {
    pub fn open() -> Result<Self, Fail> {
        allowed()?;
        // Both only look. Neither asks the user.
        let events = cg::CGPreflightPostEventAccess();
        let pictures = cg::CGPreflightScreenCaptureAccess();
        if let Some(why) = plain::missing(events, pictures) {
            return Err(why);
        }
        // With a state of its own, so that keys the user holds do not mix in.
        let source = cg::CGEventSource::new(cg::CGEventSourceStateID::Private).ok_or(NO_EVENT)?;
        // The user's own keys and mouse, and with them the stop key, always work.
        cg::CGEventSource::set_local_events_suppression_interval(Some(&source), 0.0);
        let all = cg::CGEventFilterMask::PermitLocalMouseEvents
            | cg::CGEventFilterMask::PermitLocalKeyboardEvents
            | cg::CGEventFilterMask::PermitSystemDefinedEvents;
        for state in [
            cg::CGEventSuppressionState::EventSuppressionStateSuppressionInterval,
            cg::CGEventSuppressionState::EventSuppressionStateRemoteMouseDrag,
        ] {
            cg::CGEventSource::set_local_events_filter_during_suppression_state(
                Some(&source),
                all,
                state,
            );
        }
        Ok(Self {
            source,
            at: CGPoint::ZERO,
            clicks: 0,
            layout: None,
        })
    }

    fn post(&self, event: Option<CFRetained<cg::CGEvent>>, flags: u64) -> Result<(), Fail> {
        let event = event.ok_or(NO_EVENT)?;
        cg::CGEvent::set_flags(Some(&event), cg::CGEventFlags(flags));
        cg::CGEvent::post(cg::CGEventTapLocation::HIDEventTap, Some(&event));
        Ok(())
    }
}

impl Desktop for Mac {
    fn screens(&mut self) -> Result<Vec<Screen>, Fail> {
        let all = displays()?.into_iter();
        Ok(all
            .map(|(id, rect)| Screen {
                name: format!("screen-{id}"),
                rect,
            })
            .collect())
    }

    fn windows(&mut self) -> Result<Vec<Window>, Fail> {
        Ok(plain::windows(&entries(true)?, &entries(false)?, front()?))
    }

    fn under(&mut self, x: i32, y: i32) -> Result<Option<Window>, Fail> {
        let Said::Under(id) = ask(&Ask::Under(x, y))? else {
            return Err(NO_MARK.into());
        };
        // Even the bare desktop is a window. Without one it is not known whose
        // it would be, and it could be Skanda's.
        let found = plain::hit(id, &entries(true)?, front()?);
        Ok(Some(
            found.ok_or("macOS does not say which window is there.")?,
        ))
    }

    fn locked(&mut self) -> Result<bool, Fail> {
        locked()
    }

    fn take(&mut self, part: Rect) -> Result<Image, Fail> {
        let screens = displays()?.into_iter();
        let mut of = screens.filter(|(_, screen)| screen.meet(&part) == Some(part));
        let (id, screen) = of.next().ok_or("That is no place on one screen.")?;
        let (send, answer) = channel();
        // macOS answers on threads of its own. All it gives is used there, and
        // only the finished dots come back.
        let heard = RcBlock::new(move |content: *mut SCShareableContent, _: *mut NSError| {
            // SAFETY: null, or an object that lives while this runs.
            let content = unsafe { content.as_ref() };
            if let Err(why) = content
                .ok_or(NO_PICTURE.into())
                .and_then(|content| capture(content, id, screen, part, send.clone()))
            {
                let _ = send.send(Err(why));
            }
        });
        // SAFETY: the block may run on any thread, as it holds only plain values
        // and a `Sender`. macOS keeps a copy of it for as long as it needs one.
        unsafe {
            SCShareableContent::getShareableContentExcludingDesktopWindows_onScreenWindowsOnly_completionHandler(
                false, true, &heard,
            );
        }
        answer.recv_timeout(PICTURE).map_err(|_| NO_PICTURE)?
    }

    fn to(&mut self, x: i32, y: i32) -> Result<(), Fail> {
        let (x, y) = plain::middle(x, y);
        self.at = CGPoint { x, y };
        self.clicks = 0;
        let (kind, button) = (cg::CGEventType::MouseMoved, cg::CGMouseButton::Left);
        let event = cg::CGEvent::new_mouse_event(Some(&self.source), kind, self.at, button);
        self.post(event, 0)
    }

    fn button(&mut self, button: u8, down: bool) -> Result<(), Fail> {
        use cg::{CGEventType as Kind, CGMouseButton as Button};
        let (button, press, release) = match button {
            1 => (Button::Left, Kind::LeftMouseDown, Kind::LeftMouseUp),
            3 => (Button::Right, Kind::RightMouseDown, Kind::RightMouseUp),
            _ => (Button::Center, Kind::OtherMouseDown, Kind::OtherMouseUp),
        };
        let kind = if down { press } else { release };
        self.clicks += i64::from(down);
        let event = cg::CGEvent::new_mouse_event(Some(&self.source), kind, self.at, button);
        // Without the count two clicks are never a double click.
        let count = cg::CGEventField::MouseEventClickState;
        cg::CGEvent::set_integer_value_field(event.as_deref(), count, self.clicks);
        self.post(event, 0)
    }

    fn wheel(&mut self, right: i32, down: i32) -> Result<(), Fail> {
        // macOS counts up and left. Three lines are a step in most programs.
        let (up, left) = (-3 * down, -3 * right);
        let lines = cg::CGScrollEventUnit::Line;
        let source = Some(&*self.source);
        let event = cg::CGEvent::new_scroll_wheel_event2(source, lines, 2, up, left, 0);
        cg::CGEvent::set_location(event.as_deref(), self.at);
        self.post(event, 0)
    }

    fn key(&mut self, sym: u32) -> Result<(u32, bool), Fail> {
        if self.layout.is_none() {
            let Said::Layout(layout) = ask(&Ask::Layout)? else {
                return Err(NO_MARK.into());
            };
            self.layout = Some(layout);
        }
        plain::key(sym, self.layout.as_ref().unwrap_or(&Layout::default()))
    }

    fn press(&mut self, key: u32, down: bool, mods: u32) -> Result<(), Fail> {
        let press = plain::press(key, down, mods)?;
        let code = match press {
            Press::Key(code) => code,
            Press::Text(_) => 0,
        };
        let event = cg::CGEvent::new_keyboard_event(Some(&self.source), code, down);
        if let Press::Text(c) = press {
            let mut units = [0u16; 2];
            let units = c.encode_utf16(&mut units);
            // SAFETY: the pointer is to as many units as is said; they are copied.
            unsafe {
                cg::CGEvent::keyboard_set_unicode_string(
                    event.as_deref(),
                    units.len() as _,
                    units.as_ptr(),
                );
            }
            return self.post(event, plain::flags(0, mods));
        }
        self.post(event, plain::flags(code, mods))
    }

    fn settle(&mut self) -> Result<(), Fail> {
        // Nothing says when an event has arrived, only that they stay in order.
        thread::sleep(Duration::from_millis(1));
        Ok(())
    }
}

type Taken = Result<Image, Fail>;

/// The second half of a picture, on a thread of macOS.
fn capture(
    content: &SCShareableContent,
    id: u32,
    screen: Rect,
    part: Rect,
    send: Sender<Taken>,
) -> Result<(), Fail> {
    // SAFETY: plain calls with the types that the framework declares. The block
    // holds only numbers and a `Sender`, so that it may run on any thread.
    unsafe {
        let displays: Retained<NSArray<SCDisplay>> = content.displays();
        let display = displays.iter().find(|d| d.displayID() == id);
        let display = display.ok_or("There is no screen there.")?;
        let filter = SCContentFilter::initWithDisplay_excludingWindows(
            SCContentFilter::alloc(),
            &display,
            &NSArray::new(),
        );
        let size = plain::dots(&part, f64::from(filter.pointPixelScale()));
        let look = SCStreamConfiguration::new();
        // Counted in points from the corner of this screen.
        look.setSourceRect(CGRect {
            origin: CGPoint {
                x: f64::from(part.x - screen.x),
                y: f64::from(part.y - screen.y),
            },
            size: CGSize {
                width: part.w.into(),
                height: part.h.into(),
            },
        });
        look.setWidth(size.0);
        look.setHeight(size.1);
        look.setShowsCursor(true);
        look.setCaptureResolution(SCCaptureResolutionType::Best);
        let taken = RcBlock::new(move |image: *mut cg::CGImage, _: *mut NSError| {
            // Null, or an object that lives while this runs.
            let image = image.as_ref().ok_or(NO_PICTURE.into());
            let _ = send.send(image.and_then(|image| read(image, size)));
        });
        SCScreenshotManager::captureImageWithFilter_configuration_completionHandler(
            &filter,
            &look,
            Some(&taken),
        );
    }
    Ok(())
}

/// Draws a picture into memory in a form that is known.
fn read(image: &cg::CGImage, (w, h): (usize, usize)) -> Taken {
    // One of another size would put every click in the wrong place.
    let (got_w, got_h) = (
        cg::CGImage::width(Some(image)),
        cg::CGImage::height(Some(image)),
    );
    if (got_w, got_h) != (w, h) {
        return Err(format!(
            "macOS gave a picture of {got_w} by {got_h} dots in place of {w} by {h}."
        ));
    }
    let mut dots = vec![0u8; w * h * 4];
    // SAFETY: a constant of CoreGraphics that is there from the start.
    let colours = cg::CGColorSpace::with_name(Some(unsafe { cg::kCGColorSpaceSRGB }));
    // Red, green, blue and one that is not used.
    let form = cg::CGImageAlphaInfo::NoneSkipLast.0 | cg::CGImageByteOrderInfo::Order32Big.0;
    // SAFETY: `dots` has room for `h` rows of `w * 4` bytes, and outlives the
    // context, which goes before it is read.
    let paper = unsafe {
        cg::CGBitmapContextCreate(
            dots.as_mut_ptr().cast(),
            w,
            h,
            8,
            w * 4,
            colours.as_deref(),
            form,
        )
    };
    let paper = paper.ok_or(NO_PICTURE)?;
    let all = CGRect {
        origin: CGPoint::ZERO,
        size: CGSize {
            width: w as f64,
            height: h as f64,
        },
    };
    cg::CGContext::draw_image(Some(&paper), all, Some(image));
    drop(paper);
    Ok(Image {
        w: w as i32,
        h: h as i32,
        dots: dots
            .chunks_exact(4)
            .flat_map(|d| [d[0], d[1], d[2]])
            .collect(),
    })
}

/// The way to the process of the mark, while there is one.
struct Line {
    to: ChildStdin,
    answers: Receiver<Said>,
}

static LINE: Mutex<Option<Line>> = Mutex::new(None);

/// Asks the process of the mark. Once it has failed to answer nothing is asked
/// again, as a late answer would be taken for that of the next question.
fn ask(what: &Ask) -> Result<Said, Fail> {
    let mut line = LINE.lock().unwrap_or_else(PoisonError::into_inner);
    let on = line.as_mut().ok_or(NO_MARK)?;
    let sent = serde_json::to_string(what).is_ok_and(|text| writeln!(on.to, "{text}").is_ok());
    let said = on.answers.recv_timeout(ANSWER).ok().filter(|_| sent);
    if said.is_none() {
        *line = None;
    }
    said.ok_or_else(|| NO_MARK.into())
}

/// The process that gets the keys.
fn front() -> Result<Option<u32>, Fail> {
    match ask(&Ask::Front)? {
        Said::Front(front) => Ok(front),
        _ => Err(NO_MARK.into()),
    }
}

/// The process of the mark, seen from the core.
pub struct Guard {
    child: Child,
    news: Receiver<Said>,
    stop_key: bool,
    seen: Instant,
    looked: Instant,
}

impl Guard {
    pub fn open() -> Result<Self, Fail> {
        allowed()?;
        let program = std::env::current_exe().map_err(|e| e.to_string())?;
        let child = Command::new(program)
            .arg("--mark")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn();
        let mut child = child.map_err(|e| format!("The mark could not be started: {e}"))?;
        let (to, from) = (child.stdin.take(), child.stdout.take());
        let (say, news) = channel();
        // From here on it ends with this, however that goes.
        let mut guard = Self {
            child,
            news,
            stop_key: false,
            seen: Instant::now(),
            looked: Instant::now(),
        };
        let (to, from) = to.zip(from).ok_or(NO_MARK)?;
        let (answer, answers) = channel();
        thread::spawn(move || {
            for line in BufReader::new(from).lines().map_while(Result::ok) {
                let Ok(said) = serde_json::from_str(&line) else {
                    return;
                };
                let way = match said {
                    Said::Front(_) | Said::Under(_) | Said::Layout(_) => &answer,
                    _ => &say,
                };
                if way.send(said).is_err() {
                    return;
                }
            }
        });
        match guard.news.recv_timeout(START) {
            Ok(Said::Ready(stop_key)) => guard.stop_key = stop_key,
            Ok(Said::Broken(why)) => return Err(why),
            _ => return Err("The mark could not be shown on every screen.".into()),
        }
        guard.seen = Instant::now();
        *LINE.lock().unwrap_or_else(PoisonError::into_inner) = Some(Line { to, answers });
        Ok(guard)
    }
}

impl Drop for Guard {
    fn drop(&mut self) {
        *LINE.lock().unwrap_or_else(PoisonError::into_inner) = None;
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl super::Guard for Guard {
    fn stop_key(&self) -> bool {
        self.stop_key
    }

    fn wait(&mut self) -> Result<News, Fail> {
        match self.news.recv_timeout(Duration::from_millis(50)) {
            Ok(Said::Stop) => return Ok(News::Stop),
            Ok(Said::Broken(why)) => return Err(why),
            Ok(_) => self.seen = Instant::now(),
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return Err(NO_MARK.into()),
        }
        if self.seen.elapsed() > UNSEEN {
            return Err(NO_MARK.into());
        }
        if self.looked.elapsed() > Duration::from_secs(1) {
            self.looked = Instant::now();
            if locked()? {
                return Ok(News::Locked);
            }
        }
        Ok(News::None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use objc2::ClassType;

    /// Classes are looked up when they are used first, and a missing one would
    /// only be noticed then.
    #[test]
    fn the_classes_for_pictures_are_there() {
        let _ = (SCShareableContent::class(), SCContentFilter::class());
        let _ = (SCStreamConfiguration::class(), SCDisplay::class());
        if available!(macos = 14.0) {
            let _ = SCScreenshotManager::class();
        }
    }

    #[test]
    fn a_picture_keeps_its_colours_and_its_top() {
        // Blue, green, red: red and green above, blue and white below. macOS
        // draws nothing where the fourth is 0, though it says it skips it.
        let mut dots = [
            0u8, 0, 255, 255, 0, 255, 0, 255, //
            255, 0, 0, 255, 255, 255, 255, 255,
        ];
        // SAFETY: a constant, and room for 2 rows of 8 bytes that outlives both.
        let image = unsafe {
            let colours = cg::CGColorSpace::with_name(Some(cg::kCGColorSpaceSRGB));
            let form =
                cg::CGImageAlphaInfo::NoneSkipFirst.0 | cg::CGImageByteOrderInfo::Order32Little.0;
            let into = dots.as_mut_ptr().cast();
            let paper = cg::CGBitmapContextCreate(into, 2, 2, 8, 8, colours.as_deref(), form);
            cg::CGBitmapContextCreateImage(paper.as_deref()).unwrap()
        };
        let got = read(&image, (2, 2)).unwrap();
        let want = [255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255];
        assert_eq!((got.w, got.h, got.dots), (2, 2, want.to_vec()));
        assert!(read(&image, (4, 4)).is_err());
    }

    /// Events are only made here, and never sent.
    #[test]
    fn a_modifier_makes_the_event_of_a_modifier() {
        let kind = |code| {
            let event = cg::CGEvent::new_keyboard_event(None, code, true);
            cg::CGEvent::r#type(event.as_deref())
        };
        assert_eq!(kind(0x38), cg::CGEventType::FlagsChanged);
        assert_eq!(kind(0x00), cg::CGEventType::KeyDown);
    }

    #[test]
    #[ignore = "looks at this desktop, which has to be open"]
    fn this_desktop_can_be_read() {
        let (screens, shown) = (displays().unwrap(), entries(true).unwrap());
        eprintln!("screens: {screens:?}");
        for e in &shown {
            eprintln!("{} {:?} at layer {}, {:?}", e.id, e.app, e.layer, e.rect);
        }
        assert!(!shown.is_empty());
        assert_eq!(session().unwrap().on_console, Some(true));
        assert!(!locked().unwrap());
    }
}
