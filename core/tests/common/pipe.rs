//! The window's end of a named pipe, with a time limit on reading.

use super::LIMIT;
use interprocess::local_socket::{GenericFilePath, Stream as Pipe, prelude::*};
use std::io::{self, Read, Write};
use std::path::Path;
use std::sync::Arc;
use std::sync::mpsc::{Receiver, RecvTimeoutError, sync_channel};
use std::time::Instant;

pub struct Stream {
    pipe: Arc<Pipe>,
    chunks: Receiver<io::Result<Vec<u8>>>,
    rest: Vec<u8>,
}

fn open(path: &Path) -> io::Result<Pipe> {
    Pipe::connect(path.as_os_str().to_fs_name::<GenericFilePath>()?)
}

impl Stream {
    pub fn probe(path: &Path) -> bool {
        open(path).is_ok()
    }

    pub fn connect(path: &Path) -> io::Result<Self> {
        // Between two connections the pipe is busy for a moment.
        let until = Instant::now() + LIMIT;
        let pipe = loop {
            match open(path) {
                Ok(pipe) => break Arc::new(pipe),
                Err(e) if Instant::now() > until => return Err(e),
                Err(_) => std::thread::yield_now(),
            }
        };
        // Holds one piece, so that a window that reads nothing stays one.
        let (send, chunks) = sync_channel(1);
        let reading = pipe.clone();
        std::thread::spawn(move || {
            let mut buf = vec![0; 64 << 10];
            loop {
                let got = (&*reading).read(&mut buf).map(|n| buf[..n].to_vec());
                let more = got.as_ref().is_ok_and(|d| !d.is_empty());
                if send.send(got).is_err() || !more {
                    break;
                }
            }
        });
        Ok(Self {
            pipe,
            chunks,
            rest: Vec::new(),
        })
    }
}

impl Read for Stream {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.rest.is_empty() {
            self.rest = match self.chunks.recv_timeout(LIMIT) {
                Ok(chunk) => chunk?,
                Err(RecvTimeoutError::Timeout) => return Err(io::ErrorKind::TimedOut.into()),
                Err(RecvTimeoutError::Disconnected) => return Ok(0),
            };
        }
        let n = self.rest.len().min(buf.len());
        buf[..n].copy_from_slice(&self.rest[..n]);
        self.rest.drain(..n);
        Ok(n)
    }
}

impl Write for Stream {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        (&*self.pipe).write(buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}
