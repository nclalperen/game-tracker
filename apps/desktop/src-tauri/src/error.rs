use serde::Serialize;

/// What a failed command hands to the web page: a plain message, or one with a code
/// for situations the page answers with its own screen instead of an error text.
#[derive(Debug, PartialEq, Serialize)]
#[serde(untagged)]
pub enum CommandError {
  Coded { code: &'static str, message: String },
  Text(String),
}

impl CommandError {
  pub fn coded(code: &'static str, message: &str) -> Self {
    CommandError::Coded { code, message: message.into() }
  }
}

impl From<String> for CommandError {
  fn from(message: String) -> Self {
    CommandError::Text(message)
  }
}
