//! Frames and errors of PROTOCOL.md. No I/O here.

use serde_json::{Value, json};

/// Largest allowed value of the length field.
pub const MAX_FRAME: usize = 8 << 20;

#[derive(Debug, PartialEq)]
pub enum Frame {
    Json(Value),
    Input { chat: u32, data: Vec<u8> },
}

#[derive(Debug, PartialEq, Eq)]
pub enum FrameError {
    TooLarge,
    Malformed,
}

/// Takes bytes in any pieces and gives back whole frames.
#[derive(Default)]
pub struct Decoder {
    buf: Vec<u8>,
    start: usize,
}

impl Decoder {
    pub fn push(&mut self, bytes: &[u8]) {
        self.buf.drain(..self.start);
        self.start = 0;
        self.buf.extend_from_slice(bytes);
    }

    pub fn next(&mut self) -> Result<Option<Frame>, FrameError> {
        let rest = &self.buf[self.start..];
        let Some((head, body)) = rest.split_first_chunk::<4>() else {
            return Ok(None);
        };
        let len = u32::from_le_bytes(*head) as usize;
        if len > MAX_FRAME {
            return Err(FrameError::TooLarge);
        }
        if len == 0 {
            return Err(FrameError::Malformed);
        }
        let Some(body) = body.get(..len) else {
            return Ok(None);
        };
        let frame = match (body[0], &body[1..]) {
            (0, text) => {
                Frame::Json(serde_json::from_slice(text).map_err(|_| FrameError::Malformed)?)
            }
            (2, rest) => {
                let (chat, data) = rest.split_first_chunk::<4>().ok_or(FrameError::Malformed)?;
                Frame::Input {
                    chat: u32::from_le_bytes(*chat),
                    data: data.to_vec(),
                }
            }
            _ => return Err(FrameError::Malformed),
        };
        self.start += 4 + len;
        Ok(Some(frame))
    }
}

fn frame(kind: u8, parts: &[&[u8]]) -> Vec<u8> {
    let len = 1 + parts.iter().map(|p| p.len()).sum::<usize>();
    let mut out = Vec::with_capacity(4 + len);
    out.extend_from_slice(&(len as u32).to_le_bytes());
    out.push(kind);
    for part in parts {
        out.extend_from_slice(part);
    }
    out
}

pub fn json_frame(value: &Value) -> Vec<u8> {
    frame(0, &[value.to_string().as_bytes()])
}

pub fn output_frame(chat: u32, data: &[u8]) -> Vec<u8> {
    frame(1, &[&chat.to_le_bytes(), data])
}

pub fn event(name: &str, data: Value) -> Value {
    json!({ "event": name, "data": data })
}

#[derive(Debug)]
pub struct Error {
    pub code: &'static str,
    pub message: String,
}

impl Error {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new("invalid_params", message)
    }
}

impl From<rusqlite::Error> for Error {
    fn from(e: rusqlite::Error) -> Self {
        Self::new("internal", format!("database: {e}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raw(len: u32, body: &[u8]) -> Vec<u8> {
        [&len.to_le_bytes()[..], body].concat()
    }

    fn first(bytes: &[u8]) -> Result<Option<Frame>, FrameError> {
        let mut d = Decoder::default();
        d.push(bytes);
        d.next()
    }

    #[test]
    fn frames_arrive_in_any_pieces() {
        let mut bytes = json_frame(&json!({"id": 1}));
        bytes.extend(raw(8, &[2, 7, 0, 0, 0, b'l', b's', b'\r']));
        let mut d = Decoder::default();
        let mut got = Vec::new();
        for byte in bytes {
            d.push(&[byte]);
            while let Some(f) = d.next().unwrap() {
                got.push(f);
            }
        }
        let input = Frame::Input {
            chat: 7,
            data: b"ls\r".to_vec(),
        };
        assert_eq!(got, [Frame::Json(json!({"id": 1})), input]);
    }

    #[test]
    fn partial_frames_wait() {
        assert_eq!(first(&[1, 0]), Ok(None));
        assert_eq!(first(&raw(10, &[0, b'{'])), Ok(None));
    }

    #[test]
    fn oversized_frames_fail_from_the_header() {
        assert_eq!(
            first(&raw(MAX_FRAME as u32 + 1, &[])),
            Err(FrameError::TooLarge)
        );
        assert_eq!(first(&raw(u32::MAX, &[])), Err(FrameError::TooLarge));
        assert_eq!(first(&raw(MAX_FRAME as u32, &[0])), Ok(None));
    }

    #[test]
    fn malformed_frames_fail() {
        for bytes in [
            raw(0, &[]),
            raw(1, &[9]),
            raw(1, &[1]),
            raw(3, &[0, b'{', b'x']),
            raw(4, &[2, 1, 0, 0]),
        ] {
            assert_eq!(first(&bytes), Err(FrameError::Malformed), "{bytes:?}");
        }
    }

    #[test]
    fn output_layout() {
        assert_eq!(
            output_frame(258, b"ab"),
            [7, 0, 0, 0, 1, 2, 1, 0, 0, b'a', b'b']
        );
    }
}
