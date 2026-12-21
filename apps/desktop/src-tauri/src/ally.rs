//! The folder that holds the user's exported library, which the AI answers from.

use std::{env, fs, io::Write, path::{Path, PathBuf}};

fn ally_data_dir() -> PathBuf {
  if let Ok(p) = env::var("ALLY_DATA_DIR") {
    if !p.is_empty() {
      return PathBuf::from(p);
    }
  }
  dirs::data_dir().unwrap_or_else(|| PathBuf::from("."))
    .join("GameTracker")
    .join("ally-data")
}

pub fn ally_data_dir_path() -> PathBuf {
  ally_data_dir()
}

/// Accepts one plain file or folder name. These values come from the web view, and
/// `Path::join` would otherwise let an absolute path or `..` reach any file of the user.
fn checked_name(name: &str) -> Result<&str, String> {
  let allowed = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | ' ');
  let plain = !name.is_empty()
    && name.len() <= 100
    && name.chars().all(allowed)
    && !name.starts_with(['.', '-', ' '])
    && !name.ends_with(['.', ' ']);
  if plain { Ok(name) } else { Err(format!("invalid name: {name:?}")) }
}

pub fn ally_write_file(label: &str, filename: &str, contents: &str) -> Result<usize, String> {
  write_file_in(&ally_data_dir(), label, filename, contents)
}

fn write_file_in(root: &Path, label: &str, filename: &str, contents: &str) -> Result<usize, String> {
  let (dir, filename) = (root.join(checked_name(label)?), checked_name(filename)?);
  fs::create_dir_all(&dir)
    .map_err(|e| format!("failed to create ally data dir {} :: {}", dir.display(), e))?;
  let path = dir.join(filename);
  let mut f = fs::File::create(&path)
    .map_err(|e| format!("failed to create ally file {} :: {}", path.display(), e))?;
  f
    .write_all(contents.as_bytes())
    .map_err(|e| format!("failed to write ally file {} :: {}", path.display(), e))?;
  Ok(contents.len())
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn writes_only_inside_the_data_folder() {
    let root = env::temp_dir().join(format!("gametracker-ally-{}", std::process::id()));
    assert_eq!(write_file_in(&root, "my_library", "library.json", "{}"), Ok(2));
    assert_eq!(fs::read_to_string(root.join("my_library").join("library.json")).unwrap(), "{}");

    let outside = root.with_extension("escaped");
    let absolute = outside.to_string_lossy().to_string();
    for bad in ["..", "../x", r"..\x", "a/b", r"a\b", "", ".env", "-rf", "x:stream", "C:x", "x.", &absolute] {
      assert!(write_file_in(&root, bad, "a.json", "x").is_err(), "label {bad:?}");
      assert!(write_file_in(&root, "my_library", bad, "x").is_err(), "file {bad:?}");
    }
    assert!(!outside.exists());
    fs::remove_dir_all(&root).unwrap();
  }
}
