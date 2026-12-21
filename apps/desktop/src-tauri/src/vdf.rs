//! Minimal reader for Valve's text KeyValues format (`.vdf` / `.acf`).
//!
//! `vdf-serde` refuses to deserialize into a generic value, so it could never read
//! Steam's own files here. This reader covers what those files use: quoted or bare
//! tokens, nested blocks, `//` comments, escape sequences and `[$PLATFORM]` conditions.

use std::{iter::Peekable, str::Chars};

/// Steam nests three or four levels; the limit keeps a corrupt file from overflowing the stack.
const MAX_DEPTH: usize = 64;

#[derive(Debug, Clone, PartialEq)]
pub enum Value {
  Text(String),
  Block(Block),
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Block(Vec<(String, Value)>);

impl Value {
  pub fn as_block(&self) -> Option<&Block> {
    match self {
      Value::Block(block) => Some(block),
      Value::Text(_) => None,
    }
  }

  pub fn as_text(&self) -> Option<&str> {
    match self {
      Value::Text(text) => Some(text),
      Value::Block(_) => None,
    }
  }
}

impl Block {
  /// Keys are compared without case, as Steam does.
  pub fn get(&self, key: &str) -> Option<&Value> {
    self.0.iter().find(|(name, _)| name.eq_ignore_ascii_case(key)).map(|(_, value)| value)
  }

  pub fn block(&self, key: &str) -> Option<&Block> {
    self.get(key).and_then(Value::as_block)
  }

  pub fn text(&self, key: &str) -> Option<&str> {
    self.get(key).and_then(Value::as_text)
  }

  pub fn iter(&self) -> impl Iterator<Item = (&str, &Value)> {
    self.0.iter().map(|(name, value)| (name.as_str(), value))
  }
}

#[derive(Debug, PartialEq)]
enum Token {
  Text(String),
  Open,
  Close,
}

struct Lexer<'a> {
  chars: Peekable<Chars<'a>>,
}

impl Lexer<'_> {
  fn next(&mut self) -> Result<Option<Token>, String> {
    loop {
      match self.chars.peek().copied() {
        None => return Ok(None),
        Some(c) if c.is_whitespace() => {
          self.chars.next();
        }
        Some('/') => {
          self.chars.next();
          if self.chars.next_if_eq(&'/').is_none() {
            return Err("unexpected '/'".into());
          }
          while self.chars.next_if(|c| *c != '\n').is_some() {}
        }
        Some('[') => {
          while let Some(c) = self.chars.next() {
            if c == ']' {
              break;
            }
          }
        }
        Some('{') => {
          self.chars.next();
          return Ok(Some(Token::Open));
        }
        Some('}') => {
          self.chars.next();
          return Ok(Some(Token::Close));
        }
        Some('"') => {
          self.chars.next();
          return self.quoted().map(|text| Some(Token::Text(text)));
        }
        Some(_) => {
          let mut text = String::new();
          while let Some(c) = self.chars.next_if(|c| !c.is_whitespace() && !matches!(c, '{' | '}' | '"')) {
            text.push(c);
          }
          return Ok(Some(Token::Text(text)));
        }
      }
    }
  }

  fn quoted(&mut self) -> Result<String, String> {
    let mut text = String::new();
    while let Some(c) = self.chars.next() {
      match c {
        '"' => return Ok(text),
        '\\' => match self.chars.next() {
          Some('n') => text.push('\n'),
          Some('t') => text.push('\t'),
          Some(escaped @ ('\\' | '"')) => text.push(escaped),
          // Not an escape Steam writes: keep both characters, so an unescaped path survives.
          Some(other) => {
            text.push('\\');
            text.push(other);
          }
          None => break,
        },
        _ => text.push(c),
      }
    }
    Err("unterminated string".into())
  }
}

pub fn parse(input: &str) -> Result<Block, String> {
  let input = input.trim_start_matches('\u{FEFF}');
  let mut lexer = Lexer { chars: input.chars().peekable() };
  parse_block(&mut lexer, 0)
}

fn parse_block(lexer: &mut Lexer, depth: usize) -> Result<Block, String> {
  if depth > MAX_DEPTH {
    return Err("nested too deeply".into());
  }
  let mut entries = Vec::new();
  loop {
    let key = match lexer.next()? {
      Some(Token::Text(key)) => key,
      Some(Token::Close) if depth > 0 => return Ok(Block(entries)),
      None if depth == 0 => return Ok(Block(entries)),
      None => return Err("missing '}'".into()),
      Some(Token::Close) => return Err("unexpected '}'".into()),
      Some(Token::Open) => return Err("block without a name".into()),
    };
    let value = match lexer.next()? {
      Some(Token::Text(text)) => Value::Text(text),
      Some(Token::Open) => Value::Block(parse_block(lexer, depth + 1)?),
      Some(Token::Close) | None => return Err(format!("no value for '{key}'")),
    };
    entries.push((key, value));
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn reads_nested_blocks_and_ignores_key_case() {
    let doc = parse("\"AppState\"\n{\n\t\"appid\"\t\t\"620\"\n\t\"UserConfig\"\n\t{\n\t\t\"language\"\t\"english\"\n\t}\n}\n").unwrap();
    let state = doc.block("appstate").unwrap();
    assert_eq!(state.text("AppID"), Some("620"));
    assert_eq!(state.block("UserConfig").unwrap().text("language"), Some("english"));
    assert_eq!(state.text("missing"), None);
  }

  #[test]
  fn unescapes_windows_paths_and_quotes() {
    let doc = parse(r#""path" "D:\\Games\\Steam Library" "name" "The \"Best\" Game""#).unwrap();
    assert_eq!(doc.text("path"), Some(r"D:\Games\Steam Library"));
    assert_eq!(doc.text("name"), Some(r#"The "Best" Game"#));
  }

  #[test]
  fn keeps_unknown_escapes_as_written() {
    assert_eq!(parse(r#""path" "D:\Games""#).unwrap().text("path"), Some(r"D:\Games"));
  }

  #[test]
  fn skips_bom_comments_and_conditions_and_reads_bare_tokens() {
    let doc = parse("\u{FEFF}// header\nroot { key value [$WIN32] // trailing\n other 2 }").unwrap();
    let root = doc.block("root").unwrap();
    assert_eq!(root.text("key"), Some("value"));
    assert_eq!(root.text("other"), Some("2"));
  }

  #[test]
  fn rejects_broken_files_without_panicking() {
    for bad in ["\"a\" {", "\"a\"", "}", "{ }", "\"a\" \"b", "\"a\" }", "\"a\" \"\\", "/x"] {
      assert!(parse(bad).is_err(), "accepted {bad:?}");
    }
    assert!(parse(&"a {".repeat(100_000)).is_err());
    assert_eq!(parse("").unwrap(), Block::default());
  }
}
