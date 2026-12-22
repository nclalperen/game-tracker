use std::{
  ffi::OsStr,
  fs::{self, File, OpenOptions},
  io::{self, Write},
  path::Path,
  process,
  time::{SystemTime, UNIX_EPOCH},
};

const DAMAGED: &str = "The backup did not save correctly. Try again, or pick another folder.";

/// Asks where to save a backup, writes it and checks it. Returns the file's name, or
/// nothing if the user closes the save window. The page never names a path itself.
#[tauri::command]
pub async fn save_backup_cmd(
  window: tauri::WebviewWindow,
  suggested_name: String,
  contents: String,
) -> Result<Option<String>, String> {
  #[cfg(windows)]
  let owner = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
  #[cfg(not(windows))]
  let owner = {
    let _ = window;
    0
  };
  // The save window waits for the user, so it must stay off the app's own thread.
  tauri::async_runtime::spawn_blocking(move || {
    let Some(target) = dialog::ask(owner, &suggested_name)? else {
      return Ok(None);
    };
    save(&target, contents.as_bytes(), |file, bytes| file.write_all(bytes))?;
    Ok(target.file_name().map(|name| name.to_string_lossy().into_owned()))
  })
  .await
  .map_err(|e| e.to_string())?
}

/// Writes next to the target and moves the file into place only once it reads back
/// right. A failure leaves no half file, and an older backup of that name stays whole.
fn save(target: &Path, contents: &[u8], write: impl FnOnce(&mut File, &[u8]) -> io::Result<()>) -> Result<(), String> {
  let unique = SystemTime::now().duration_since(UNIX_EPOCH).map(|t| t.as_nanos()).unwrap_or_default();
  let temporary = target.with_file_name(OsStr::new(&format!("game-tracker-{}-{unique}.tmp", process::id())));
  let mut file = OpenOptions::new().write(true).create_new(true).open(&temporary).map_err(|e| sentence(&e))?;

  let written = write(&mut file, contents).and_then(|()| file.sync_all());
  drop(file);
  let result = match written.and_then(|()| fs::read(&temporary)) {
    Ok(saved) if saved == contents => fs::rename(&temporary, target).map_err(|e| sentence(&e)),
    Ok(_) => Err(DAMAGED.into()),
    Err(error) => Err(sentence(&error)),
  };
  if result.is_err() {
    let _ = fs::remove_file(&temporary);
  }
  result
}

fn sentence(error: &io::Error) -> String {
  match (error.kind(), error.raw_os_error()) {
    (io::ErrorKind::PermissionDenied, _) => {
      "The backup was not saved, because Windows doesn't allow writing there. Pick another folder.".into()
    }
    // ERROR_HANDLE_DISK_FULL and ERROR_DISK_FULL
    (_, Some(39 | 112)) => "The backup was not saved, because the disk is full. Free some space, or pick another disk.".into(),
    // ERROR_SHARING_VIOLATION and ERROR_LOCK_VIOLATION
    (_, Some(32 | 33)) => "The backup was not saved, because another program is using that file. Pick another name.".into(),
    (_, Some(code)) => format!("The backup could not be saved there (Windows error {code}). Try again, or pick another folder."),
    _ => "The backup could not be saved there. Try again, or pick another folder.".into(),
  }
}

#[cfg(windows)]
mod dialog {
  use std::path::PathBuf;
  use windows::{
    core::{w, Result, HSTRING},
    Win32::{
      Foundation::{ERROR_CANCELLED, HWND},
      System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
        COINIT_DISABLE_OLE1DDE,
      },
      UI::Shell::{
        Common::COMDLG_FILTERSPEC, FileSaveDialog, IFileSaveDialog, FOS_FORCEFILESYSTEM, FOS_NOTESTFILECREATE,
        SIGDN_FILESYSPATH,
      },
    },
  };

  /// Shows the Windows save window over the app and waits for it.
  pub fn ask(owner: isize, suggested_name: &str) -> std::result::Result<Option<PathBuf>, String> {
    // SAFETY: a successful start of COM is ended on the same thread, after `show` has let go of its objects.
    let shown = unsafe {
      CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE).ok().and_then(|()| {
        let shown = show(HWND(owner), suggested_name);
        CoUninitialize();
        shown
      })
    };
    match shown {
      Ok(path) => Ok(Some(path)),
      Err(error) if error.code() == ERROR_CANCELLED.to_hresult() => Ok(None),
      Err(error) => Err(format!("The save window could not be opened (Windows error {:#010x}). Try again.", error.code().0)),
    }
  }

  unsafe fn show(owner: HWND, suggested_name: &str) -> Result<PathBuf> {
    let dialog: IFileSaveDialog = CoCreateInstance(&FileSaveDialog, None, CLSCTX_INPROC_SERVER)?;
    dialog.SetTitle(w!("Save a backup"))?;
    dialog.SetFileTypes(&[COMDLG_FILTERSPEC { pszName: w!("Game Tracker backup"), pszSpec: w!("*.json") }])?;
    dialog.SetDefaultExtension(w!("json"))?;
    dialog.SetFileName(&HSTRING::from(suggested_name))?;
    // Without the test file, a folder that can't be written to gets the app's own sentence.
    dialog.SetOptions(dialog.GetOptions()? | FOS_FORCEFILESYSTEM | FOS_NOTESTFILECREATE)?;
    dialog.Show(owner)?;
    let name = dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
    let path = PathBuf::from(HSTRING::from_wide(name.as_wide())?.to_os_string());
    CoTaskMemFree(Some(name.0 as *const _));
    Ok(path)
  }
}

#[cfg(not(windows))]
mod dialog {
  pub fn ask(_owner: isize, _suggested_name: &str) -> Result<Option<std::path::PathBuf>, String> {
    Err("Saving a backup from the desktop app only works on Windows.".into())
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::path::PathBuf;

  fn folder(name: &str) -> PathBuf {
    let folder = std::env::temp_dir().join(format!("game-tracker-backup-{name}-{}", process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).unwrap();
    folder
  }

  fn names(folder: &Path) -> Vec<String> {
    fs::read_dir(folder).unwrap().map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect()
  }

  #[test]
  fn saves_a_new_file_and_replaces_an_old_one() {
    let folder = folder("works");
    let target = folder.join("Yedek çğış.json");
    for contents in ["{\"a longer\":\"first backup\"}", "{\"oyun\":\"Çizgi\"}"] {
      save(&target, contents.as_bytes(), |file, bytes| file.write_all(bytes)).unwrap();
      assert_eq!(fs::read_to_string(&target).unwrap(), contents);
      assert_eq!(names(&folder), ["Yedek çğış.json"]);
    }
    fs::remove_dir_all(folder).unwrap();
  }

  #[test]
  fn a_full_disk_leaves_no_half_file_and_keeps_the_old_backup() {
    let folder = folder("full");
    let full = |file: &mut File, bytes: &[u8]| {
      file.write_all(&bytes[..bytes.len() / 2])?;
      Err(io::Error::from_raw_os_error(112))
    };
    let error = save(&folder.join("new.json"), b"new backup", full).unwrap_err();
    assert_eq!(error, "The backup was not saved, because the disk is full. Free some space, or pick another disk.");
    assert!(names(&folder).is_empty());

    let old = folder.join("old.json");
    fs::write(&old, "old backup").unwrap();
    save(&old, b"new backup", full).unwrap_err();
    assert_eq!(fs::read_to_string(&old).unwrap(), "old backup");
    assert_eq!(names(&folder), ["old.json"]);
    fs::remove_dir_all(folder).unwrap();
  }

  #[test]
  fn a_file_that_reads_back_wrong_is_not_kept() {
    let folder = folder("short");
    let error = save(&folder.join("a.json"), b"backup", |file, bytes| file.write_all(&bytes[1..])).unwrap_err();
    assert_eq!(error, DAMAGED);
    assert!(names(&folder).is_empty());
    fs::remove_dir_all(folder).unwrap();
  }

  #[test]
  fn a_target_that_cannot_be_replaced_leaves_no_temporary_file() {
    let folder = folder("blocked");
    fs::create_dir(folder.join("taken.json")).unwrap();
    save(&folder.join("taken.json"), b"backup", |file, bytes| file.write_all(bytes)).unwrap_err();
    assert_eq!(names(&folder), ["taken.json"]);
    fs::remove_dir_all(folder).unwrap();
  }

  #[test]
  fn a_folder_without_write_rights_gets_a_plain_sentence() {
    let error = sentence(&io::Error::from(io::ErrorKind::PermissionDenied));
    assert_eq!(error, "The backup was not saved, because Windows doesn't allow writing there. Pick another folder.");
  }
}
