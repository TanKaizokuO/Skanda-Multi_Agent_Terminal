//! Which chats keep the processor busy, with everything they started. Linux only.
//!
//! A program can leave the process tree of its chat: whoever started it ends, or
//! it is put in the background for good. It is then known by what was seen of it
//! before, by the chat's key in its environment, or by the session it shares with
//! a program that is known.

use crate::hub::Hub;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

const EVERY: Duration = Duration::from_secs(5);
/// Less than this part of the whole processor, in percent, is not worth showing.
const HEAVY: f64 = 25.0;
/// Nor is anything shorter than this, such as a small build.
const STEADY: Duration = Duration::from_secs(30);
/// Looks in a row below `HEAVY` that end it.
const CALM: u8 = 2;

/// An open chat: its key, and its shell while that runs.
pub type Root = (String, Option<u32>);

struct Process {
    pid: u32,
    parent: u32,
    session: u32,
    /// Together with the pid, this names one process for good.
    start: u64,
    /// Processor time of it and of the children it has waited for.
    ticks: u64,
}

struct Seen {
    start: u64,
    ticks: u64,
    /// The chat named in its environment, which some programs overwrite later.
    key: Option<String>,
    owner: Option<String>,
}

/// What `/proc/<pid>/stat` says.
fn parse(pid: u32, stat: &str) -> Option<Process> {
    // The name comes first, and can itself hold spaces and brackets.
    let (_, rest) = stat.rsplit_once(')')?;
    let fields: Vec<&str> = rest.split_ascii_whitespace().collect();
    let number = |at: usize| fields.get(at)?.parse::<u64>().ok();
    Some(Process {
        pid,
        parent: number(1)?.try_into().ok()?,
        session: number(3)?.try_into().ok()?,
        start: number(19)?,
        ticks: (11..=14).filter_map(number).sum(),
    })
}

fn processes() -> Vec<Process> {
    let Ok(dir) = std::fs::read_dir("/proc") else {
        return Vec::new();
    };
    dir.filter_map(|entry| {
        let pid = entry.ok()?.file_name().to_str()?.parse().ok()?;
        // Any program can choose its name, also one that is not UTF-8.
        let stat = std::fs::read(format!("/proc/{pid}/stat")).ok()?;
        parse(pid, &String::from_utf8_lossy(&stat))
    })
    .collect()
}

/// The chat that a process was started in, as its environment says.
fn chat_key(pid: u32) -> Option<String> {
    let all = std::fs::read(format!("/proc/{pid}/environ")).ok()?;
    let key = all
        .split(|&c| c == 0)
        .find_map(|e| e.strip_prefix(b"SKANDA_CHAT="))?;
    String::from_utf8(key.to_vec()).ok()
}

/// Follows all processes from one look to the next.
#[derive(Default)]
struct Watch {
    seen: HashMap<u32, Seen>,
    started: bool,
}

impl Watch {
    /// The processor time each chat has used since the look before.
    fn look(
        &mut self,
        table: &[Process],
        roots: &[Root],
        own: u32,
        key_of: impl Fn(u32) -> Option<String>,
    ) -> HashMap<String, u64> {
        let open: HashSet<&str> = roots.iter().map(|(key, _)| key.as_str()).collect();
        let is_open = |key: &Option<String>| key.clone().filter(|k| open.contains(k.as_str()));
        let mut before = std::mem::take(&mut self.seen);
        let mut known: HashMap<u32, String> = HashMap::new();
        let mut now = HashMap::with_capacity(table.len());
        for p in table {
            let old = before.remove(&p.pid).filter(|s| s.start == p.start);
            // On the first look nobody can say when the time was used.
            let was = old
                .as_ref()
                .map_or(if self.started { 0 } else { p.ticks }, |s| s.ticks);
            let (key, owner) = old.map_or_else(|| (key_of(p.pid), None), |s| (s.key, s.owner));
            if let Some(chat) = is_open(&owner).or_else(|| is_open(&key)) {
                known.insert(p.pid, chat);
            }
            let seen = Seen {
                start: p.start,
                ticks: p.ticks,
                key,
                owner,
            };
            now.insert(p.pid, (seen, was));
        }
        for (key, pid) in roots {
            if let Some(pid) = pid {
                known.insert(*pid, key.clone());
            }
        }
        let parents: HashMap<u32, u32> = table.iter().map(|p| (p.pid, p.parent)).collect();
        let owner = |known: &HashMap<u32, String>, mut pid: u32| {
            // The table is not read in one moment, so it could hold a circle.
            for _ in 0..table.len() {
                if pid == own {
                    return None;
                }
                if let Some(chat) = known.get(&pid) {
                    return Some(chat.clone());
                }
                pid = *parents.get(&pid)?;
            }
            None
        };
        // Every shell has a session of its own, so no two chats share one.
        let sessions: HashMap<u32, String> = table
            .iter()
            .filter_map(|p| Some((p.session, owner(&known, p.pid)?)))
            .collect();
        for p in table {
            if let Some(chat) = sessions.get(&p.session) {
                known.entry(p.pid).or_insert_with(|| chat.clone());
            }
        }

        let mut used: HashMap<String, i64> = HashMap::new();
        for p in table {
            let Some((mut seen, was)) = now.remove(&p.pid) else {
                continue;
            };
            if let Some(chat) = owner(&known, p.pid) {
                *used.entry(chat.clone()).or_default() += p.ticks as i64 - was as i64;
                seen.owner = Some(chat);
            }
            self.seen.insert(p.pid, seen);
        }
        // The time of a child that ended went to its parent, all of it.
        for gone in before.into_values() {
            if let Some(chat) = gone.owner {
                *used.entry(chat).or_default() -= gone.ticks as i64;
            }
        }
        self.started = true;
        used.into_iter()
            .map(|(chat, ticks)| (chat, ticks.max(0) as u64))
            .collect()
    }
}

/// Decides when the load of one chat is worth showing.
#[derive(Default)]
struct Steady {
    heavy: Duration,
    calm: u8,
    shown: Option<u8>,
}

impl Steady {
    /// Takes the percentage of the last `span`, and gives the one to show.
    fn take(&mut self, percent: f64, span: Duration) -> Option<u8> {
        if percent >= HEAVY {
            self.calm = 0;
            self.heavy += span;
            if self.heavy >= STEADY {
                // Steps of 5, or the number would never stand still.
                self.shown = Some(((percent / 5.0).round() * 5.0).min(100.0) as u8);
            }
        } else {
            self.calm = self.calm.saturating_add(1);
            if self.calm >= CALM {
                *self = Self::default();
            }
        }
        self.shown
    }
}

/// Processor time that the whole computer has in a second.
fn ticks_per_second() -> f64 {
    // SAFETY: sysconf only takes a number.
    let ask = |name| unsafe { libc::sysconf(name) }.max(1) as f64;
    ask(libc::_SC_CLK_TCK) * ask(libc::_SC_NPROCESSORS_ONLN)
}

/// Tells the hub about heavy chats for as long as the core runs.
pub fn watch(hub: Arc<Hub>) {
    thread::spawn(move || {
        let mut watch = Watch::default();
        let mut steady: HashMap<String, Steady> = HashMap::new();
        let mut last = Instant::now();
        loop {
            thread::sleep(EVERY);
            let roots = hub.roots();
            if roots.is_empty() {
                (watch, steady) = Default::default();
                continue;
            }
            let first = !watch.started;
            let used = watch.look(&processes(), &roots, std::process::id(), chat_key);
            let span = last.elapsed();
            last = Instant::now();
            if first {
                continue;
            }
            let all = ticks_per_second() * span.as_secs_f64();
            steady.retain(|key, _| roots.iter().any(|(k, _)| k == key));
            let mut loads = HashMap::new();
            for (key, _) in roots {
                let percent = used.get(&key).map_or(0.0, |&t| t as f64 * 100.0 / all);
                if let Some(load) = steady.entry(key.clone()).or_default().take(percent, span) {
                    loads.insert(key, load);
                }
            }
            hub.set_loads(&loads);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const CORE: u32 = 10;

    fn process(pid: u32, parent: u32, session: u32, ticks: u64) -> Process {
        Process {
            pid,
            parent,
            session,
            start: u64::from(pid),
            ticks,
        }
    }

    fn roots() -> Vec<Root> {
        vec![("a".into(), Some(20)), ("b".into(), Some(30))]
    }

    fn nothing(_: u32) -> Option<String> {
        None
    }

    fn used(of: &HashMap<String, u64>, chat: &str) -> u64 {
        of.get(chat).copied().unwrap_or(0)
    }

    #[test]
    fn stat_with_an_odd_name() {
        let line = "7 (a) b (c) S 3 7 5 0 -1 0 1 2 3 4 100 20 3 1 20 0 9 0 777 1 2";
        let p = parse(7, line).unwrap();
        assert_eq!((p.parent, p.session, p.start, p.ticks), (3, 5, 777, 124));
        assert!(parse(7, "7 (cut) S 3").is_none());
    }

    #[test]
    fn time_goes_to_the_chat_above() {
        let mut w = Watch::default();
        let table = |x: u64| {
            [
                process(CORE, 1, CORE, 900 + 50 * x),
                process(20, CORE, 20, 5),
                process(21, 20, 20, 1000 + 7 * x),
                process(30, CORE, 30, 5 + x),
                process(40, 1, 40, 80 * x),
            ]
        };
        let first = w.look(&table(0), &roots(), CORE, nothing);
        assert_eq!((used(&first, "a"), used(&first, "b")), (0, 0));
        let next = w.look(&table(1), &roots(), CORE, nothing);
        assert_eq!((used(&next, "a"), used(&next, "b")), (7, 1));
        assert_eq!(next.len(), 2, "the core and strangers belong to nobody");
    }

    #[test]
    fn a_program_without_its_parent_keeps_its_chat() {
        let shells = || [process(20, CORE, 20, 0), process(30, CORE, 30, 0)];
        let with = |more: Vec<Process>| shells().into_iter().chain(more).collect::<Vec<_>>();
        let mut w = Watch::default();
        w.look(&with(vec![]), &roots(), CORE, nothing);
        // Seen below its chat first, then alone.
        w.look(
            &with(vec![process(50, 20, 50, 10)]),
            &roots(),
            CORE,
            nothing,
        );
        let left = w.look(&with(vec![process(50, 1, 50, 60)]), &roots(), CORE, nothing);
        assert_eq!(used(&left, "a"), 50);
        // Never seen below it: by its environment, and by the session of one that is
        // known. This is how a browser is found that has overwritten its own.
        let key = |pid| (pid == 60).then(|| "b".to_owned());
        let table = with(vec![
            process(60, 1, 59, 1),
            process(61, 1, 59, 40),
            process(62, 61, 62, 2),
        ]);
        let found = w.look(&table, &roots(), CORE, key);
        assert_eq!(used(&found, "b"), 43);
    }

    #[test]
    fn a_core_inside_a_chat_counts_as_that_chat() {
        let inner = |pid| (pid == 71).then(|| "a chat of the inner core".to_owned());
        let mut w = Watch::default();
        let table = |t| {
            [
                process(20, CORE, 20, 0),
                process(70, 20, 20, 0),
                process(71, 70, 71, t),
            ]
        };
        w.look(&table(0), &roots(), CORE, inner);
        assert_eq!(used(&w.look(&table(9), &roots(), CORE, inner), "a"), 9);
    }

    #[test]
    fn time_of_ended_children_is_counted_once() {
        let mut w = Watch::default();
        let shell = |ticks| process(20, CORE, 20, ticks);
        w.look(&[shell(0)], &roots(), CORE, nothing);
        let one = w.look(
            &[shell(0), process(21, 20, 20, 100)],
            &roots(),
            CORE,
            nothing,
        );
        assert_eq!(used(&one, "a"), 100);
        // It ran on for 30 and ended, and one that nobody saw took 20.
        let two = w.look(&[shell(150)], &roots(), CORE, nothing);
        assert_eq!(used(&two, "a"), 50);
        // One whose parent did not wait for it takes its time along.
        w.look(
            &[shell(150), process(22, 1, 20, 500)],
            &roots(),
            CORE,
            nothing,
        );
        assert_eq!(
            used(&w.look(&[shell(151)], &roots(), CORE, nothing), "a"),
            0
        );
    }

    #[test]
    fn a_pid_used_again_is_another_process() {
        let mut w = Watch::default();
        w.look(&[process(20, CORE, 20, 0)], &roots(), CORE, nothing);
        let old = process(50, 20, 50, 10);
        w.look(&[process(20, CORE, 20, 0), old], &roots(), CORE, nothing);
        let stranger = Process {
            start: 999,
            ..process(50, 1, 50, 70)
        };
        let table = [process(20, CORE, 20, 0), stranger];
        assert_eq!(used(&w.look(&table, &roots(), CORE, nothing), "a"), 0);
    }

    #[test]
    fn only_a_steady_load_is_shown() {
        let five = Duration::from_secs(5);
        let mut s = Steady::default();
        for _ in 0..5 {
            assert_eq!(s.take(78.0, five), None);
        }
        assert_eq!(s.take(78.0, five), Some(80));
        assert_eq!(s.take(3.0, five), Some(80), "one quiet look is not the end");
        assert_eq!(s.take(26.0, five), Some(25));
        assert_eq!(s.take(170.0, five), Some(100));
        s.take(24.0, five);
        assert_eq!(s.take(24.0, five), None);
        assert_eq!(s.take(90.0, five), None, "and it starts anew");
    }

    #[test]
    fn a_real_program_is_found_by_its_environment() {
        let mut busy = std::process::Command::new("sh")
            .args(["-c", "while :; do :; done"])
            .env("SKANDA_CHAT", "real")
            .spawn()
            .unwrap();
        let roots = [("real".to_owned(), None)];
        let mut w = Watch::default();
        let until = Instant::now() + Duration::from_secs(20);
        let mut ticks = 0;
        while ticks == 0 && Instant::now() < until {
            ticks = used(&w.look(&processes(), &roots, 0, chat_key), "real");
            thread::sleep(Duration::from_millis(50));
        }
        busy.kill().unwrap();
        busy.wait().unwrap();
        assert!(ticks > 0);
    }
}
