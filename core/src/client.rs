//! One connected window: a bounded queue out, and a thread for each direction.

use crate::hub::Hub;
use crate::os::Conn;
use crate::proto::{Decoder, Frame, json_frame};
use serde_json::json;
use std::collections::{BTreeSet, VecDeque};
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::Duration;

/// Terminal output and talks waiting for one window, beyond which a stream of a chat is
/// dropped and replayed later.
const OUTPUT_LIMIT: usize = 8 << 20;
/// Responses and events waiting, beyond which the window is given up on.
const CONTROL_LIMIT: usize = 16 << 20;

/// What can be left out for a slow window and sent again as a whole, by chat.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Stream {
    Terminal(u32),
    Talk(u32),
}

#[derive(Default)]
struct Queue {
    /// Whole frames; those of a stream name it.
    items: VecDeque<(Option<Stream>, Arc<Vec<u8>>)>,
    output: usize,
    control: usize,
    lagging: BTreeSet<Stream>,
    sending: bool,
    closed: bool,
}

impl Queue {
    fn drop_stream(&mut self, stream: Stream) {
        let output = &mut self.output;
        self.items.retain(|(of, frame)| {
            let keep = *of != Some(stream);
            if !keep {
                *output -= frame.len();
            }
            keep
        });
    }
}

#[derive(Debug, PartialEq)]
enum Next {
    Frame(Arc<Vec<u8>>),
    /// The queue ran empty and these streams need a fresh replay.
    Resync(Vec<Stream>),
    Closed,
}

pub struct Client {
    pub id: u64,
    /// The process at the other end.
    pub peer: Option<u32>,
    pub greeted: AtomicBool,
    /// It wants only answers, no events.
    pub quiet: AtomicBool,
    queue: Mutex<Queue>,
    changed: Condvar,
    close: Box<dyn Fn() + Send + Sync>,
}

impl Client {
    pub fn new(id: u64, peer: Option<u32>, close: Box<dyn Fn() + Send + Sync>) -> Self {
        Self {
            id,
            peer,
            greeted: AtomicBool::new(false),
            quiet: AtomicBool::new(false),
            queue: Mutex::default(),
            changed: Condvar::new(),
            close,
        }
    }

    fn lock(&self) -> MutexGuard<'_, Queue> {
        self.queue.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn push_control(&self, frame: Vec<u8>) {
        let mut q = self.lock();
        q.control += frame.len();
        if q.control > CONTROL_LIMIT {
            drop(q);
            return self.shut();
        }
        q.items.push_back((None, Arc::new(frame)));
        self.changed.notify_all();
    }

    pub fn push_output(&self, stream: Stream, frame: Arc<Vec<u8>>) {
        let mut q = self.lock();
        if q.lagging.contains(&stream) {
            return;
        }
        if q.output + frame.len() > OUTPUT_LIMIT {
            q.drop_stream(stream);
            q.lagging.insert(stream);
        } else {
            q.output += frame.len();
            q.items.push_back((Some(stream), frame));
        }
        self.changed.notify_all();
    }

    /// Replaces whatever is queued for the stream.
    pub fn push_replay(&self, stream: Stream, frame: Vec<u8>) {
        let mut q = self.lock();
        q.lagging.remove(&stream);
        q.drop_stream(stream);
        q.output += frame.len();
        q.items.push_back((Some(stream), Arc::new(frame)));
        self.changed.notify_all();
    }

    pub fn discard(&self, stream: Stream) {
        let mut q = self.lock();
        q.lagging.remove(&stream);
        q.drop_stream(stream);
    }

    fn next(&self) -> Next {
        let mut q = self.lock();
        q.sending = false;
        self.changed.notify_all();
        loop {
            if q.closed {
                return Next::Closed;
            }
            if let Some((stream, frame)) = q.items.pop_front() {
                match stream {
                    Some(_) => q.output -= frame.len(),
                    None => q.control -= frame.len(),
                }
                q.sending = true;
                return Next::Frame(frame);
            }
            if !q.lagging.is_empty() {
                return Next::Resync(std::mem::take(&mut q.lagging).into_iter().collect());
            }
            q = self.changed.wait(q).unwrap_or_else(PoisonError::into_inner);
        }
    }

    /// Waits until everything queued has been written.
    pub fn flush(&self, timeout: Duration) {
        let q = self.lock();
        let _ = self.changed.wait_timeout_while(q, timeout, |q| {
            !q.closed && (q.sending || !q.items.is_empty())
        });
    }

    fn shut(&self) {
        let mut q = self.lock();
        q.closed = true;
        q.items.clear();
        self.changed.notify_all();
        drop(q);
        (self.close)();
    }
}

fn write_loop(hub: &Hub, client: &Client, mut to: Box<dyn Write + Send>) {
    loop {
        match client.next() {
            Next::Frame(frame) => {
                if to.write_all(&frame).is_err() {
                    break;
                }
            }
            Next::Resync(streams) => hub.resync(client, &streams),
            Next::Closed => break,
        }
    }
    client.shut();
}

/// Reads until the window goes away or sends something that is not a frame.
fn read_loop(hub: &Arc<Hub>, client: &Arc<Client>, mut from: Box<dyn Read + Send>) {
    let mut decoder = Decoder::default();
    let mut buf = vec![0; 64 << 10];
    loop {
        match from.read(&mut buf) {
            Ok(0) | Err(_) => return,
            Ok(n) => decoder.push(&buf[..n]),
        }
        loop {
            match decoder.next() {
                Ok(None) => break,
                Ok(Some(Frame::Json(request))) => {
                    if !hub.request(client, &request) {
                        return;
                    }
                }
                Ok(Some(Frame::Input { chat, data })) => {
                    if client.greeted.load(Ordering::Relaxed) {
                        hub.input(chat, data);
                    }
                }
                Err(_) => return,
            }
        }
    }
}

pub fn serve(hub: &Arc<Hub>, conn: Conn) {
    let client = hub.add_client(conn.peer, conn.close);
    let (writing_hub, writing) = (hub.clone(), client.clone());
    let write = conn.write;
    thread::spawn(move || write_loop(&writing_hub, &writing, write));
    let hub = hub.clone();
    let read = conn.read;
    thread::spawn(move || {
        read_loop(&hub, &client, read);
        hub.remove_client(client.id);
        client.shut();
    });
}

/// Sends one request without parameters to a running core. `true` once it is done.
pub fn ask(socket: &std::path::Path, method: &str) -> bool {
    let Ok(core) = crate::os::connect(socket) else {
        return false;
    };
    let mut core = core;
    let hello = json!({ "id": 0, "method": "hello", "params": { "protocol": 1, "events": false } });
    let request = json!({ "id": 1, "method": method, "params": {} });
    for message in [hello, request] {
        if core.write_all(&json_frame(&message)).is_err() {
            return false;
        }
    }
    while let Some(answer) = crate::agent::read_message(&mut core) {
        if answer["id"] == 1 {
            return answer.get("result").is_some();
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overflow_drops_one_stream_and_asks_for_a_replay() {
        let client = Client::new(1, None, Box::new(|| {}));
        client.push_control(vec![1]);
        client.push_output(Stream::Talk(1), Arc::new(vec![2; 10]));
        for _ in 0..OUTPUT_LIMIT / (1 << 20) + 2 {
            client.push_output(Stream::Terminal(1), Arc::new(vec![0; 1 << 20]));
        }
        assert_eq!(client.next(), Next::Frame(Arc::new(vec![1])));
        assert_eq!(client.next(), Next::Frame(Arc::new(vec![2; 10])));
        assert_eq!(client.next(), Next::Resync(vec![Stream::Terminal(1)]));
        assert_eq!(client.lock().output, 0);
    }
}
