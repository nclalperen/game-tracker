//! Notices when a game is in front and tells the page once it no longer is.
//! Off until the user turns it on. Window titles are never read: they can show
//! documents, chats and web pages.

use std::{
  sync::Mutex,
  thread,
  time::{Duration, Instant},
};

use chrono::{DateTime, SecondsFormat, Utc};
use serde::Serialize;
use tauri::Emitter;

const POLL_INTERVAL: Duration = Duration::from_secs(1);
const MIN_DURATION: Duration = Duration::from_secs(5);

/// The program in front, reduced to what is needed to recognise a game.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Program {
  /// File name of the program, such as `Hades2.exe`.
  exe: String,
  /// Its folder under `steamapps\common`, if Steam installed it.
  folder: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
  #[serde(flatten)]
  program: Program,
  #[serde(rename = "startedAtISO")]
  started_at_iso: String,
  #[serde(rename = "endedAtISO")]
  ended_at_iso: String,
  duration_ms: u64,
}

/// Splits a Windows path by hand, so that it behaves the same in tests on any system.
#[cfg_attr(not(windows), allow(dead_code))]
fn program_from_path(path: &str) -> Option<Program> {
  let parts: Vec<&str> = path.split(['\\', '/']).collect();
  let (exe, folders) = parts.split_last().filter(|(exe, _)| !exe.is_empty())?;
  let folder = folders
    .windows(3)
    .find(|w| w[0].eq_ignore_ascii_case("steamapps") && w[1].eq_ignore_ascii_case("common"))
    .map(|w| w[2].to_string());
  Some(Program { exe: exe.to_string(), folder })
}

/// Follows which program is in front. Kept free of clocks and threads so it can be tested.
#[derive(Default)]
struct Tracker {
  current: Option<(Program, Instant, DateTime<Utc>)>,
}

impl Tracker {
  /// Returns the session that just ended, if it was long enough to count.
  fn observe(&mut self, seen: Option<Program>, now: Instant, clock: DateTime<Utc>) -> Option<Session> {
    if self.current.as_ref().map(|(program, ..)| program) == seen.as_ref() {
      return None;
    }
    let ended = std::mem::replace(&mut self.current, seen.map(|program| (program, now, clock)));
    let (program, since, started) = ended?;
    let duration = now.duration_since(since);
    let iso = |time: DateTime<Utc>| time.to_rfc3339_opts(SecondsFormat::Millis, true);
    (duration >= MIN_DURATION).then(|| Session {
      program,
      started_at_iso: iso(started),
      ended_at_iso: iso(clock),
      duration_ms: duration.as_millis() as u64,
    })
  }
}

struct Switch {
  on: bool,
  running: bool,
}

static SWITCH: Mutex<Switch> = Mutex::new(Switch { on: false, running: false });

fn switch() -> std::sync::MutexGuard<'static, Switch> {
  SWITCH.lock().unwrap_or_else(|e| e.into_inner())
}

pub const SUPPORTED: bool = cfg!(windows);

pub fn set_enabled(app: tauri::AppHandle, enable: bool) -> Result<(), String> {
  if enable && !SUPPORTED {
    return Err("Session tracking only works on Windows.".into());
  }
  let mut switch = switch();
  switch.on = enable;
  if enable && !switch.running {
    switch.running = true;
    thread::spawn(move || watch(app));
  }
  Ok(())
}

/// Runs only while tracking is on; nothing is looked at otherwise.
fn watch(app: tauri::AppHandle) {
  let mut tracker = Tracker::default();
  loop {
    {
      // One lock for both flags, so turning it off and on again quickly cannot end with
      // the switch on and nothing running.
      let mut switch = switch();
      if !switch.on {
        switch.running = false;
        return;
      }
    }
    if let Some(session) = tracker.observe(program_in_front(), Instant::now(), Utc::now()) {
      let _ = app.emit("session_ended", session);
    }
    thread::sleep(POLL_INTERVAL);
  }
}

#[cfg(not(windows))]
fn program_in_front() -> Option<Program> {
  None
}

#[cfg(windows)]
fn program_in_front() -> Option<Program> {
  use windows::{
    core::PWSTR,
    Win32::{
      Foundation::CloseHandle,
      System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
      },
      UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId},
    },
  };

  let mut path = [0u16; 1024];
  let mut length = path.len() as u32;
  // SAFETY: the buffer outlives the call that fills it, `length` holds its size, and the
  // process handle is closed on the only way out after it was opened.
  unsafe {
    let mut pid = 0;
    GetWindowThreadProcessId(GetForegroundWindow(), Some(&mut pid));
    if pid == 0 || pid == std::process::id() {
      return None;
    }
    let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
    let read = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, PWSTR(path.as_mut_ptr()), &mut length);
    let _ = CloseHandle(process);
    read.ok()?;
  }
  program_from_path(&String::from_utf16_lossy(&path[..length as usize]))
}

#[cfg(test)]
mod tests {
  use super::*;

  fn program(name: &str) -> Option<Program> {
    program_from_path(&format!(r"C:\Program Files (x86)\Steam\steamapps\common\{name}\{name}.exe"))
  }

  #[test]
  fn reads_the_steam_folder_from_the_path() {
    let deep = program_from_path(r"D:\SteamLibrary\SteamApps\common\Hades II\Ship\Hades2.exe").unwrap();
    assert_eq!(deep, Program { exe: "Hades2.exe".into(), folder: Some("Hades II".into()) });
    let other = program_from_path(r"C:\Windows\explorer.exe").unwrap();
    assert_eq!(other, Program { exe: "explorer.exe".into(), folder: None });
    assert_eq!(program_from_path(r"C:\steamapps\common\tool.exe").unwrap().folder, None);
    assert_eq!(program_from_path(""), None);
  }

  #[test]
  fn reports_a_session_once_another_program_is_in_front() {
    let (mut tracker, start, clock) = (Tracker::default(), Instant::now(), DateTime::from_timestamp(0, 0).unwrap());
    let mut at = |secs: u64, seen| {
      tracker.observe(seen, start + Duration::from_secs(secs), clock + Duration::from_secs(secs))
    };
    assert_eq!(at(0, program("Hades")), None);
    assert_eq!(at(60, program("Hades")), None);
    let ended = at(90, program("Celeste")).unwrap();
    assert_eq!(
      serde_json::to_value(ended).unwrap(),
      serde_json::json!({
        "exe": "Hades.exe", "folder": "Hades", "durationMs": 90_000,
        "startedAtISO": "1970-01-01T00:00:00.000Z", "endedAtISO": "1970-01-01T00:01:30.000Z",
      })
    );
    assert_eq!(at(93, None), None, "three seconds are too short to count");
    assert_eq!(at(200, None), None);
  }

  #[test]
  fn is_off_until_someone_turns_it_on() {
    assert!(!switch().on && !switch().running);
  }
}
