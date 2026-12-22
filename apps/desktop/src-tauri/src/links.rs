/// Opens a web page in the default browser. Only takes web addresses, because
/// Windows would run a program or open a file if it were given one.
#[tauri::command]
pub async fn open_link_cmd(url: String) -> Result<(), String> {
  let url = web_address(&url)?;
  tauri::async_runtime::spawn_blocking(move || open(&url)).await.map_err(|e| e.to_string())?
}

fn web_address(url: &str) -> Result<String, String> {
  let parsed = reqwest::Url::parse(url).map_err(|e| format!("Not a web address: {e}"))?;
  match parsed.scheme() {
    "http" | "https" => Ok(parsed.into()),
    other => Err(format!("Links of the kind \"{other}\" are not opened.")),
  }
}

#[cfg(windows)]
fn open(url: &str) -> Result<(), String> {
  use windows::{
    core::{w, HSTRING, PCWSTR},
    Win32::{
      Foundation::HWND,
      UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
    },
  };
  let address = HSTRING::from(url);
  // SAFETY: every string ends in a zero and outlives the call.
  let result = unsafe {
    ShellExecuteW(HWND::default(), w!("open"), &address, PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL)
  };
  // Windows reports success with any value above 32.
  if result.0 as isize > 32 {
    Ok(())
  } else {
    Err(format!("Windows could not open the browser (code {}).", result.0 as isize))
  }
}

#[cfg(not(windows))]
fn open(_url: &str) -> Result<(), String> {
  Err("Opening links only works on Windows.".into())
}

#[cfg(test)]
mod tests {
  use super::web_address;

  #[test]
  fn only_web_addresses_are_opened() {
    assert_eq!(web_address("https://rawg.io/apidocs").as_deref(), Ok("https://rawg.io/apidocs"));
    for bad in ["file:///C:/Windows/System32/calc.exe", r"C:\Windows\System32\calc.exe", "steam://run/620", "javascript:alert(1)", "calc.exe", ""] {
      assert!(web_address(bad).is_err(), "{bad:?} was accepted");
    }
  }
}
