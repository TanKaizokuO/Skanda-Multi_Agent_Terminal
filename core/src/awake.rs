//! Keeps the computer from sleeping, if the user wants that. The core does it,
//! because it is still there when no window is.
//!
//! Each system has its own holder, and none outlives a core that is killed: on
//! Linux and macOS the holder waits for a child that reads a pipe of the core,
//! and on Windows the request belongs to a thread.

use crate::agent::Status;
use crate::hub::Hub;
use serde_json::{Value, json};
use std::sync::Weak;
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::thread;
use std::time::Duration;

/// How often a lock that is held is looked at, in case it was refused.
const LOOK: Duration = Duration::from_secs(1);

/// The choice in Settings.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Mode {
    #[default]
    Never,
    Working,
    Always,
}

impl Mode {
    pub fn name(self) -> &'static str {
        match self {
            Self::Never => "never",
            Self::Working => "working",
            Self::Always => "always",
        }
    }

    pub fn named(name: &str) -> Option<Self> {
        [Self::Never, Self::Working, Self::Always]
            .into_iter()
            .find(|mode| mode.name() == name)
    }

    /// Whether to hold, with these agents. One that waits for an answer does
    /// not count, so that a forgotten question does not drain a battery.
    fn holds(self, mut agents: impl Iterator<Item = Status>) -> bool {
        match self {
            Self::Never => false,
            Self::Working => agents.any(|status| status == Status::Working),
            Self::Always => true,
        }
    }
}

/// Whether to hold, and for which choice.
type Order = (bool, u64);

/// The choice, and the thread that holds the lock for it.
#[derive(Default)]
pub struct Awake {
    mode: Mode,
    /// Why the computer could not be kept awake. Nothing tries again until
    /// the choice is made anew.
    problem: Option<String>,
    /// Counts the choices, so that a failure that comes late is not taken for
    /// one of the choice made since.
    choice: u64,
    /// What the holder was last told.
    told: bool,
    /// Started when first needed.
    holder: Option<Sender<Order>>,
}

impl Awake {
    pub fn new(mode: Mode) -> Self {
        Self {
            mode,
            ..Self::default()
        }
    }

    /// `awake` of PROTOCOL.md.
    pub fn view(&self) -> Value {
        json!({ "mode": self.mode.name(), "problem": self.problem })
    }

    pub fn choose(&mut self, hub: &Weak<Hub>, mode: Mode) {
        self.mode = mode;
        self.choice += 1;
        self.problem = None;
        // Let go first, so that a holder that failed is tried again.
        self.tell(hub, false);
    }

    /// Whether that is news.
    pub fn failed(&mut self, choice: u64, problem: String) -> bool {
        if choice != self.choice {
            return false;
        }
        eprintln!("core: the computer can go to sleep: {problem}");
        self.problem = Some(problem);
        true
    }

    /// Takes or releases the lock, as the choice and the agents ask for.
    pub fn follow(&mut self, hub: &Weak<Hub>, agents: impl Iterator<Item = Status>) {
        let hold = self.problem.is_none() && self.mode.holds(agents);
        self.tell(hub, hold);
    }

    fn tell(&mut self, hub: &Weak<Hub>, hold: bool) {
        if hold != self.told {
            self.told = hold;
            let holder = self.holder.get_or_insert_with(|| holder(hub.clone()));
            let _ = holder.send((hold, self.choice));
        }
    }
}

/// A thread of its own: starting and ending a program must not hold up the
/// hub, and Windows ties the request to the thread that made it.
fn holder(hub: Weak<Hub>) -> Sender<Order> {
    let (send, orders) = mpsc::channel();
    thread::spawn(move || {
        let mut held: Option<Lock> = None;
        let mut choice = 0;
        loop {
            let order = match &held {
                Some(_) => orders.recv_timeout(LOOK),
                None => orders.recv().map_err(|_| RecvTimeoutError::Disconnected),
            };
            let order = order.map(|(hold, of)| {
                choice = of;
                hold
            });
            let problem = match order {
                Ok(true) if held.is_none() => Lock::take().map(|lock| held = Some(lock)).err(),
                Ok(true) => None,
                Ok(false) => {
                    held = None;
                    None
                }
                Err(RecvTimeoutError::Timeout) => {
                    let problem = held.as_mut().and_then(Lock::lost);
                    if problem.is_some() {
                        held = None;
                    }
                    problem
                }
                Err(RecvTimeoutError::Disconnected) => return,
            };
            if let (Some(problem), Some(hub)) = (problem, hub.upgrade()) {
                hub.awake_failed(choice, problem);
            }
        }
    });
    send
}

#[cfg(unix)]
use unix::Lock;

#[cfg(unix)]
mod unix {
    use std::io::ErrorKind;
    use std::process::{Child, Command, Stdio};

    const PROGRAM: &str = if cfg!(target_os = "macos") {
        "caffeinate"
    } else {
        "systemd-inhibit"
    };

    const OPTIONS: &[&str] = if cfg!(target_os = "macos") {
        &["-i"]
    } else {
        &[
            "--what=idle:sleep",
            "--who=Skanda",
            "--why=Agents are at work",
            "--mode=block",
        ]
    };

    /// The holder, which lasts as long as the `cat` it runs. That reads from
    /// the core, so it ends when the core lets go of it, or is killed.
    pub struct Lock(Child);

    impl Lock {
        pub fn take() -> Result<Self, String> {
            // Tests name a stand-in, so that they leave the system alone.
            let program = std::env::var_os("CORE_AWAKE").unwrap_or_else(|| PROGRAM.into());
            Command::new(program)
                .args(OPTIONS)
                .arg("cat")
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .spawn()
                .map(Self)
                .map_err(|e| match e.kind() {
                    ErrorKind::NotFound => format!("{PROGRAM} was not found"),
                    _ => format!("{PROGRAM}: {e}"),
                })
        }

        /// Why it is no longer held, if it is not.
        pub fn lost(&mut self) -> Option<String> {
            let running = matches!(self.0.try_wait(), Ok(None));
            (!running).then(|| format!("{PROGRAM} stopped"))
        }
    }

    impl Drop for Lock {
        fn drop(&mut self) {
            drop(self.0.stdin.take());
            let _ = self.0.wait();
        }
    }
}

#[cfg(windows)]
use windows::Lock;

#[cfg(windows)]
mod windows {
    use windows_sys::Win32::System::Power::{
        ES_CONTINUOUS, ES_SYSTEM_REQUIRED, SetThreadExecutionState,
    };

    /// A request of the holder's thread, which also ends with it.
    pub struct Lock;

    impl Lock {
        pub fn take() -> Result<Self, String> {
            // SAFETY: takes flags only.
            let before = unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) };
            if before == 0 {
                Err("Windows refused".into())
            } else {
                Ok(Self)
            }
        }

        pub fn lost(&mut self) -> Option<String> {
            None
        }
    }

    impl Drop for Lock {
        fn drop(&mut self) {
            // SAFETY: takes flags only.
            unsafe { SetThreadExecutionState(ES_CONTINUOUS) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_late_failure_does_not_count_against_a_new_choice() {
        let mut awake = Awake::new(Mode::Always);
        awake.choose(&Weak::new(), Mode::Always);
        assert!(!awake.failed(0, "of the choice before".into()));
        assert_eq!(awake.view()["problem"], Value::Null);
        assert!(awake.failed(1, "of this one".into()));
        assert_eq!(awake.view()["problem"], "of this one");
    }

    #[test]
    fn holds_only_for_agents_that_work() {
        let holds = |mode: Mode, agents: &[Status]| mode.holds(agents.iter().copied());
        let waiting = [Status::Idle, Status::NeedsYou, Status::Finished];
        assert!(!holds(Mode::Working, &[]));
        assert!(!holds(Mode::Working, &waiting));
        assert!(holds(Mode::Working, &[Status::NeedsYou, Status::Working]));
        assert!(!holds(Mode::Never, &[Status::Working]));
        assert!(holds(Mode::Always, &[]));
        for mode in [Mode::Never, Mode::Working, Mode::Always] {
            assert_eq!(Mode::named(mode.name()), Some(mode));
        }
        assert_eq!(Mode::named("sometimes"), None);
    }
}
