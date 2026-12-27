//! Speed and size. Run in release mode, see README.md.
//! Linux only: memory, threads and processor time are read from `/proc`.
#![cfg(target_os = "linux")]
mod common;

use common::*;
use std::io::Read;
use std::time::{Duration, Instant};

const BASH: &str = "/usr/bin/bash";

/// Round trips of single keys through `cat`, `pause` apart.
fn keys(w: &mut Window, chat: u64, count: usize, pause: Duration) {
    let mut times = Vec::with_capacity(count);
    for _ in 0..count {
        std::thread::sleep(pause);
        w.output.clear();
        let at = Instant::now();
        w.input(chat, "k");
        while !w.output.contains_key(&chat) {
            assert!(w.step());
        }
        times.push(at.elapsed());
    }
    times.sort();
    println!(
        "key to echo, {count} keys {pause:?} apart: median {:?}, p99 {:?}, max {:?}",
        times[count / 2],
        times[count * 99 / 100],
        times[count - 1]
    );
}

#[test]
#[ignore = "measurement"]
fn latency() {
    let dir = Dir::new();
    let _core = Core::start(&dir, BASH);
    let mut w = Window::new(&dir);
    let chat = w.chat(&dir.home());
    w.input(chat, "stty raw -echo; echo raw-$((1+1)); cat\n");
    w.saw(chat, "raw-2");
    keys(&mut w, chat, 2000, Duration::ZERO);
    keys(&mut w, chat, 1000, Duration::from_millis(10));
}

/// Time until the marker after 200 MB of lines has arrived, with the bytes
/// received and the number of times the stream was dropped and replayed.
#[test]
#[ignore = "measurement"]
fn throughput() {
    let dir = Dir::new();
    let _core = Core::start(&dir, BASH);
    let mut w = Window::new(&dir);
    let chat = w.chat(&dir.home());
    w.input(chat, "echo up-$((1+1))\r");
    w.saw(chat, "up-2");
    let line = "x".repeat(79);
    let at = Instant::now();
    w.input(
        chat,
        &format!("yes {line} | head -c 200000000; echo END-$((1+1))\r"),
    );
    let (mut pending, mut buf) = (Vec::new(), vec![0; 256 << 10]);
    let (mut bytes, mut frames, mut replays) = (0usize, 0usize, 0);
    let mut tail = Vec::new();
    'all: loop {
        let n = w.stream.read(&mut buf).expect("output");
        assert!(n > 0);
        pending.extend_from_slice(&buf[..n]);
        let mut used = 0;
        while let Some(head) = pending[used..].first_chunk::<4>() {
            let len = u32::from_le_bytes(*head) as usize;
            let Some(body) = pending.get(used + 4..used + 4 + len) else {
                break;
            };
            used += 4 + len;
            if body[0] != 1 {
                continue;
            }
            let data = &body[5..];
            bytes += data.len();
            frames += 1;
            replays += usize::from(data.starts_with(b"\x1bc"));
            tail.drain(..tail.len().saturating_sub(16));
            tail.extend_from_slice(&data[data.len().saturating_sub(400)..]);
            if contains(&tail, "END-2") {
                break 'all;
            }
        }
        pending.drain(..used);
    }
    let took = at.elapsed();
    println!(
        "200 MB of lines: {took:?} ({:.0} MB/s), {bytes} bytes delivered in {frames} frames, {replays} replays",
        200.0 / took.as_secs_f64()
    );
}

fn status(pid: u32, field: &str) -> String {
    let text = std::fs::read_to_string(format!("/proc/{pid}/status")).unwrap();
    let line = text.lines().find(|l| l.starts_with(field)).unwrap();
    line.split_once(':').unwrap().1.trim().to_owned()
}

/// Processor time used so far, in ticks of 10 ms, over all threads.
fn ticks(pid: u32) -> u64 {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).unwrap();
    let fields: Vec<&str> = stat.rsplit_once(") ").unwrap().1.split(' ').collect();
    fields[11].parse::<u64>().unwrap() + fields[12].parse::<u64>().unwrap()
}

fn idle(shell: &str) {
    let dir = Dir::new();
    let core = Core::start(&dir, shell);
    let pid = core.0.id();
    let mut w = Window::new(&dir);
    println!("{shell}: no shells, RSS {}", status(pid, "VmRSS"));
    let chats: Vec<u64> = (0..10).map(|_| w.chat(&dir.home())).collect();
    for (n, &chat) in chats.iter().enumerate() {
        w.input(chat, &format!("echo up{n}-$((1+1))\r"));
        w.saw(chat, &format!("up{n}-2"));
    }
    std::thread::sleep(Duration::from_secs(1));
    println!(
        "{shell}: 10 idle shells, RSS {}, {} threads",
        status(pid, "VmRSS"),
        status(pid, "Threads")
    );
    let before = ticks(pid);
    std::thread::sleep(Duration::from_secs(20));
    println!(
        "{shell}: idle CPU over 20 s: {} ms",
        (ticks(pid) - before) * 10
    );
    for &chat in &chats {
        w.output.clear();
        w.input(
            chat,
            "head -c 6000000 /dev/zero | tr '\\0' x; echo full-$((1+1))\r",
        );
        while !w
            .output
            .get(&chat)
            .is_some_and(|o| contains(&o[o.len().saturating_sub(4096)..], "full-2"))
        {
            assert!(w.step());
        }
        w.output.clear();
    }
    println!(
        "{shell}: 10 full replay buffers, RSS {}",
        status(pid, "VmRSS")
    );
}

#[test]
#[ignore = "measurement"]
fn idle_memory_and_cpu() {
    idle(BASH);
}

/// Shells without integration have their folder looked up.
#[test]
#[ignore = "measurement"]
fn idle_memory_and_cpu_plain_sh() {
    idle("/bin/sh");
}
