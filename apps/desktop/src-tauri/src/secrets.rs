//! The user's API keys. Saved ones live in the Windows Credential Manager, which encrypts
//! them for the signed-in Windows account; environment variables still work as a fallback.

use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, env};

use crate::error::CommandError;

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
  Rawg,
  Steam,
  Opencritic,
}

impl Provider {
  const ALL: [Provider; 3] = [Provider::Rawg, Provider::Steam, Provider::Opencritic];

  pub fn name(self) -> &'static str {
    match self {
      Provider::Rawg => "rawg",
      Provider::Steam => "steam",
      Provider::Opencritic => "opencritic",
    }
  }

  fn env_var(self) -> &'static str {
    match self {
      // Not VITE_RAWG_KEY: Vite copies variables with that prefix into the built page.
      Provider::Rawg => "RAWG_API_KEY",
      Provider::Steam => "STEAM_WEB_API_KEY",
      Provider::Opencritic => "OPENCRITIC_API_KEY",
    }
  }
}

/// What the settings page may know about a key: never the key itself.
#[derive(Debug, PartialEq, Serialize)]
pub struct KeyStatus {
  set: bool,
  hint: Option<String>,
  source: Option<&'static str>,
}

#[cfg(windows)]
mod store {
  use super::Provider;
  use keyring::{Entry, Error};

  // The name shown in the Credential Manager. Changing it loses every saved key.
  const SERVICE: &str = "Game Tracker";

  fn entry(provider: Provider) -> Result<Entry, String> {
    Entry::new(SERVICE, provider.name()).map_err(|e| e.to_string())
  }

  pub fn read(provider: Provider) -> Result<Option<String>, String> {
    match entry(provider)?.get_password() {
      Ok(key) => Ok(Some(key)),
      Err(Error::NoEntry) => Ok(None),
      Err(e) => Err(format!("The Windows Credential Manager could not be read: {e}")),
    }
  }

  pub fn write(provider: Provider, key: &str) -> Result<(), String> {
    entry(provider)?.set_password(key).map_err(|e| format!("The key could not be saved: {e}"))
  }

  pub fn clear(provider: Provider) -> Result<(), String> {
    match entry(provider)?.delete_credential() {
      Ok(()) | Err(Error::NoEntry) => Ok(()),
      Err(e) => Err(format!("The key could not be removed: {e}")),
    }
  }
}

#[cfg(not(windows))]
mod store {
  use super::Provider;

  pub fn read(_: Provider) -> Result<Option<String>, String> {
    Ok(None)
  }

  pub fn write(provider: Provider, _: &str) -> Result<(), String> {
    Err(format!("Saving keys only works on Windows. Set {} instead.", provider.env_var()))
  }

  pub fn clear(_: Provider) -> Result<(), String> {
    Ok(())
  }
}

/// A saved key wins over an environment variable.
fn choose(saved: Option<String>, from_env: Option<String>) -> Option<(String, &'static str)> {
  let usable = |key: Option<String>| key.map(|k| k.trim().to_string()).filter(|k| !k.is_empty());
  usable(saved).map(|key| (key, "store")).or(usable(from_env).map(|key| (key, "env")))
}

fn find(provider: Provider) -> Result<Option<(String, &'static str)>, String> {
  Ok(choose(store::read(provider)?, env::var(provider.env_var()).ok()))
}

/// The key, or the coded error that tells the page to ask for it.
pub fn require(provider: Provider) -> Result<String, CommandError> {
  match find(provider)? {
    Some((key, _)) => Ok(key),
    None => Err(CommandError::missing_key(provider)),
  }
}

fn describe(found: Option<(String, &'static str)>) -> KeyStatus {
  let hint = found.as_ref().and_then(|(key, _)| {
    // Four characters say little about a real key, but too much about a short one.
    let start = key.char_indices().rev().nth(3).map(|(i, _)| i)?;
    (key.chars().count() >= 16).then(|| key[start..].to_string())
  });
  KeyStatus { set: found.is_some(), hint, source: found.map(|(_, source)| source) }
}

/// Keys go into request headers and addresses, so anything but plain characters is a
/// copy-and-paste mistake.
fn checked(value: &str) -> Result<&str, String> {
  let key = value.trim();
  if key.is_empty() {
    return Err("The key is empty.".into());
  }
  if key.len() > 512 || !key.chars().all(|c| c.is_ascii_graphic()) {
    return Err("This does not look like an API key.".into());
  }
  Ok(key)
}

#[tauri::command]
pub fn secrets_status() -> Result<BTreeMap<&'static str, KeyStatus>, String> {
  Provider::ALL.into_iter().map(|p| Ok((p.name(), describe(find(p)?)))).collect()
}

#[tauri::command]
pub fn secrets_set(name: Provider, value: String) -> Result<(), String> {
  store::write(name, checked(&value)?)
}

#[tauri::command]
pub fn secrets_clear(name: Provider) -> Result<(), String> {
  store::clear(name)
}

/// Only for RAWG, which the page calls itself. The other keys never leave this side.
#[tauri::command]
pub fn secrets_read(name: Provider) -> Result<String, CommandError> {
  if name != Provider::Rawg {
    return Err(format!("The {} key cannot be read back.", name.name()).into());
  }
  require(name)
}

#[cfg(test)]
mod tests {
  use super::*;
  use serde_json::json;

  const KEY: &str = "0123456789abcdef";

  #[test]
  fn a_saved_key_wins_over_the_environment() {
    let (saved, from_env) = (Some(KEY.to_string()), Some("env-key".to_string()));
    assert_eq!(choose(saved.clone(), from_env.clone()), Some((KEY.into(), "store")));
    assert_eq!(choose(Some("  ".into()), from_env), Some(("env-key".into(), "env")));
    assert_eq!(choose(None, Some(String::new())), None);
  }

  #[test]
  fn the_status_shows_four_characters_at_most() {
    let status = |found| serde_json::to_value(describe(found)).unwrap();
    assert_eq!(status(Some((KEY.into(), "store"))), json!({ "set": true, "hint": "cdef", "source": "store" }));
    assert_eq!(status(Some(("short".into(), "env"))), json!({ "set": true, "hint": null, "source": "env" }));
    assert_eq!(status(None), json!({ "set": false, "hint": null, "source": null }));
  }

  #[test]
  fn rejects_what_cannot_be_a_key() {
    assert_eq!(checked(" abc123 \n"), Ok("abc123"));
    for bad in ["", "  ", "two words", "line\nbreak", "schlüssel", &"x".repeat(513)] {
      assert!(checked(bad).is_err(), "{bad:?}");
    }
  }

  #[test]
  fn only_the_rawg_key_can_be_read_back() {
    for name in [Provider::Steam, Provider::Opencritic] {
      assert!(matches!(secrets_read(name), Err(CommandError::Text(_))));
    }
    let names: Vec<Provider> = serde_json::from_value(json!(["rawg", "steam", "opencritic"])).unwrap();
    assert_eq!(names, Provider::ALL);
  }

  #[test]
  fn a_missing_key_has_a_code_and_a_provider() {
    let error = serde_json::to_value(CommandError::missing_key(Provider::Steam)).unwrap();
    assert_eq!((&error["code"], &error["provider"]), (&json!("missing_key"), &json!("steam")));
  }

  /// Uses the real Credential Manager under a name of its own.
  #[cfg(windows)]
  #[test]
  fn the_credential_manager_keeps_and_forgets_a_key() {
    let entry = keyring::Entry::new("Game Tracker test", "roundtrip").unwrap();
    entry.set_password(KEY).unwrap();
    assert_eq!(entry.get_password().unwrap(), KEY);
    entry.delete_credential().unwrap();
    assert!(matches!(entry.get_password(), Err(keyring::Error::NoEntry)));
  }
}
