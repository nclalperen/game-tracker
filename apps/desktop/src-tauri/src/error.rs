use serde::Serialize;

use crate::{secrets::Provider, steam::SteamError};

/// What a failed command hands to the web page: a plain message, or one with a code
/// for situations the page answers with its own screen instead of an error text.
#[derive(Debug, PartialEq, Serialize)]
#[serde(untagged)]
pub enum CommandError {
  Coded {
    code: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    provider: Option<&'static str>,
    message: String,
  },
  Text(String),
}

impl CommandError {
  pub fn coded(code: &'static str, message: &str) -> Self {
    CommandError::Coded { code, provider: None, message: message.into() }
  }

  /// The provider does not want to answer this app. Asking again is pointless.
  pub fn source_refused(provider: &'static str, message: &str) -> Self {
    CommandError::Coded { code: "source_refused", provider: Some(provider), message: message.into() }
  }

  pub fn missing_key(provider: Provider) -> Self {
    let (provider, label) = match provider {
      Provider::Rawg => (provider.name(), "RAWG"),
      Provider::Steam => (provider.name(), "Steam"),
      Provider::Opencritic => (provider.name(), "OpenCritic"),
    };
    let message = format!("Add your {label} key in Settings first.");
    CommandError::Coded { code: "missing_key", provider: Some(provider), message }
  }
}

impl From<String> for CommandError {
  fn from(message: String) -> Self {
    CommandError::Text(message)
  }
}

impl From<&str> for CommandError {
  fn from(message: &str) -> Self {
    CommandError::Text(message.into())
  }
}

impl From<SteamError> for CommandError {
  fn from(error: SteamError) -> Self {
    match error {
      SteamError::MissingApiKey => CommandError::missing_key(Provider::Steam),
      other => CommandError::Text(other.to_string()),
    }
  }
}
