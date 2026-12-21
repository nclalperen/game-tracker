//! Chat with an Ollama the user installed themselves (https://ollama.com).
//! The app neither ships nor downloads a model, and "not installed" is a normal state.

use serde::Serialize;
use serde_json::{json, Value};
use std::{cmp::Reverse, collections::HashMap, time::Duration};

use crate::error::CommandError;

pub const OLLAMA_URL: &str = "http://127.0.0.1:11434";
/// Used when it is installed; otherwise the chat model that was changed last.
const PREFERRED_MODEL: &str = "llama3.1";
/// The first answer also loads the model, which takes minutes on a slow disk.
const CHAT_TIMEOUT: Duration = Duration::from_secs(300);
const STATUS_TIMEOUT: Duration = Duration::from_secs(3);
const MAX_LISTED_GAMES: usize = 200;

#[derive(Debug, Default, PartialEq, Serialize)]
pub struct OllamaStatus {
  pub running: bool,
  /// Installed models that can chat.
  pub models: Vec<String>,
  /// The one `chat` uses, or none if there is nothing to use.
  pub model: Option<String>,
}

fn client(timeout: Duration) -> Result<reqwest::Client, CommandError> {
  // A system-wide proxy must not get to see requests to this computer.
  reqwest::Client::builder().no_proxy().timeout(timeout).build().map_err(|e| e.to_string().into())
}

pub async fn status(base: &str) -> OllamaStatus {
  match installed_models(base).await {
    Some(tags) => {
      let models = chat_models(&tags);
      OllamaStatus { running: true, model: pick_model(&models), models }
    }
    None => OllamaStatus::default(),
  }
}

async fn installed_models(base: &str) -> Option<Value> {
  let response = client(STATUS_TIMEOUT).ok()?.get(format!("{base}/api/tags")).send().await.ok()?;
  response.error_for_status().ok()?.json().await.ok()
}

/// Ollama lists the most recently changed model first. Embedding models cannot chat.
fn chat_models(tags: &Value) -> Vec<String> {
  let entries = tags["models"].as_array().map(Vec::as_slice).unwrap_or_default();
  entries
    .iter()
    .filter(|entry| !entry["details"]["family"].as_str().unwrap_or_default().contains("bert"))
    .filter_map(|entry| entry["name"].as_str())
    .filter(|name| !name.contains("embed"))
    .map(str::to_string)
    .collect()
}

fn pick_model(models: &[String]) -> Option<String> {
  let preferred = models.iter().find(|name| name.split(':').next() == Some(PREFERRED_MODEL));
  preferred.or(models.first()).cloned()
}

/// Answers one message. `library` describes the user's games, for questions that do not
/// carry their own list of candidates.
pub async fn chat(base: &str, message: &str, library: Option<&str>) -> Result<String, CommandError> {
  let status = status(base).await;
  if !status.running {
    return Err(CommandError::coded(
      "ollama_not_running",
      "Ollama is not running. Install it from ollama.com and start it to use the AI features.",
    ));
  }
  let Some(model) = status.model else {
    return Err(CommandError::coded(
      "ollama_no_model",
      "Ollama has no chat model yet. Run \"ollama pull llama3.1\" once, then try again.",
    ));
  };

  let (messages, wants_json) = build_messages(message, library);
  let mut body = json!({
    "model": model,
    "messages": messages,
    "stream": false,
    "options": { "temperature": 0, "num_ctx": context_size(&messages) },
  });
  if wants_json {
    body["format"] = json!("json");
  }

  let response = client(CHAT_TIMEOUT)?.post(format!("{base}/api/chat")).json(&body).send().await;
  let response = response.map_err(|e| format!("Ollama did not answer: {e}"))?;
  let http_status = response.status();
  let reply: Value = response.json().await.map_err(|e| format!("Ollama sent an unreadable answer: {e}"))?;
  if let Some(error) = reply["error"].as_str() {
    return Err(format!("Ollama: {error}").into());
  }
  match reply["message"]["content"].as_str() {
    Some(text) => Ok(text.trim().to_string()),
    None => Err(format!("Ollama sent no answer (HTTP {http_status})").into()),
  }
}

/// The suggestions page sends one JSON object with its instructions, an example and the
/// candidates, and needs JSON back. Everything else is a question in plain words.
fn build_messages(message: &str, library: Option<&str>) -> (Vec<Value>, bool) {
  let turn = |role: &str, content: &str| json!({ "role": role, "content": content });

  if let Ok(Value::Object(mut request)) = serde_json::from_str(message) {
    if let Some(Value::String(system)) = request.remove("system") {
      let mut turns = vec![turn("system", &system)];
      let examples = request.remove("fewshot").unwrap_or_default();
      for example in examples.as_array().into_iter().flatten() {
        if let (Some(user), Some(model)) = (example["user"].as_str(), example["model"].as_str()) {
          turns.extend([turn("user", user), turn("assistant", model)]);
        }
      }
      turns.push(turn("user", &Value::Object(request).to_string()));
      return (turns, true);
    }
  }

  let system = match library {
    Some(games) => format!(
      "You are the assistant in a game library app. These are the user's games. \
       Only name games and prices from this list.\n{games}"
    ),
    None => "You are the assistant in a game library app. You cannot see the user's games. \
             If a question needs them, say so and do not make any up."
      .to_string(),
  };
  (vec![turn("system", &system), turn("user", message)], false)
}

/// Ollama silently cuts off what does not fit, and its default is too small for a game list.
fn context_size(messages: &[Value]) -> usize {
  let chars: usize = messages.iter().filter_map(|m| m["content"].as_str()).map(|c| c.chars().count()).sum();
  // About three characters per token, plus room for the answer.
  (chars / 3 + 1024).next_multiple_of(4096).min(32768)
}

/// Turns the exported `library.json` and `prices.json` into one short line per game,
/// the most relevant first.
pub fn describe_library(library: &Value, prices: &Value) -> Option<String> {
  let list = |key: &str| library[key].as_array().map(Vec::as_slice).unwrap_or_default();
  let mut items: HashMap<&str, &Value> = HashMap::new();
  for item in list("libraryItems") {
    if let Some(id) = item["identityId"].as_str() {
      items.entry(id).or_insert(item);
    }
  }

  let mut games: Vec<(&Value, &Value)> = list("identities")
    .iter()
    .map(|game| (game, *items.get(game["identityId"].as_str().unwrap_or_default()).unwrap_or(&&Value::Null)))
    .collect();
  games.sort_by_key(|(game, item)| {
    let last_played = item["lastPlayedAtISO"].as_str().unwrap_or_default();
    Reverse((item["status"] == "playing", game["installed"] == true, last_played))
  });

  let lines: Vec<String> = games.iter().take(MAX_LISTED_GAMES).filter_map(|(g, i)| describe_game(g, i, prices)).collect();
  if lines.is_empty() { None } else { Some(lines.join("\n")) }
}

fn describe_game(game: &Value, item: &Value, prices: &Value) -> Option<String> {
  let mut facts: Vec<String> = Vec::new();
  if let Some(status) = item["status"].as_str() {
    facts.push(status.to_string());
  }
  if game["installed"] == true {
    facts.push("installed".into());
  }
  if let Some(minutes) = item["playtimeForeverMin"].as_f64().filter(|m| *m > 0.0) {
    facts.push(format!("{:.1} h played", minutes / 60.0));
  }
  if let Some(day) = item["lastPlayedAtISO"].as_str().and_then(|iso| iso.get(..10)) {
    facts.push(format!("last played {day}"));
  }
  if let Some(hours) = game["ttbMainH"].as_f64() {
    facts.push(format!("main story {hours:.0} h"));
  }
  if let Some(score) = game["criticScore"].as_f64() {
    facts.push(format!("critic score {score:.0}"));
  }
  let offer = &prices["byApp"][game["appid"].to_string()];
  if let (Some(price), Some(currency)) = (offer["price"].as_f64(), offer["currency"].as_str()) {
    let discount = offer["discountPercent"].as_f64().filter(|d| *d > 0.0);
    facts.push(format!("{price:.2} {currency}{}", discount.map(|d| format!(" (-{d:.0}%)")).unwrap_or_default()));
  }
  let title = game["title"].as_str()?;
  Some(if facts.is_empty() { format!("- {title}") } else { format!("- {title}: {}", facts.join(", ")) })
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::{io::{Read, Write}, net::TcpListener, sync::mpsc, thread};
  use tauri::async_runtime::block_on;

  /// A stand-in for Ollama that gives the listed answers in turn and reports the requests.
  fn fake_ollama(answers: Vec<(&'static str, Value)>) -> (String, mpsc::Receiver<(String, Value)>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let (seen, requests) = mpsc::channel();
    thread::spawn(move || {
      for (status, answer) in answers {
        let (mut stream, _) = listener.accept().unwrap();
        let (mut raw, mut chunk) = (Vec::new(), [0u8; 4096]);
        let (head, body) = loop {
          let n = stream.read(&mut chunk).unwrap();
          raw.extend_from_slice(&chunk[..n]);
          let text = String::from_utf8_lossy(&raw).into_owned();
          let Some((head, body)) = text.split_once("\r\n\r\n") else { continue };
          let length = head.lines().find_map(|l| l.to_lowercase().strip_prefix("content-length: ")?.parse().ok()).unwrap_or(0);
          if body.len() >= length { break (head.to_string(), body.to_string()) }
        };
        let path = head.split(' ').nth(1).unwrap_or_default().to_string();
        let answer = answer.to_string();
        write!(stream, "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{answer}", answer.len()).unwrap();
        let _ = seen.send((path, serde_json::from_str(&body).unwrap_or_default()));
      }
    });
    (base, requests)
  }

  fn tags() -> Value {
    json!({ "models": [
      { "name": "nomic-embed-text:latest", "details": { "family": "nomic-bert" } },
      { "name": "qwen3-embedding:0.6b", "details": { "family": "qwen3" } },
      { "name": "gemma3:4b", "details": { "family": "gemma3" } },
      { "name": "llama3.1:8b", "details": { "family": "llama" } },
    ]})
  }

  #[test]
  fn a_missing_ollama_is_a_state_with_a_code() {
    let nobody = "http://127.0.0.1:1";
    assert_eq!(block_on(status(nobody)), OllamaStatus::default());
    let error = serde_json::to_value(block_on(chat(nobody, "hi", None)).unwrap_err()).unwrap();
    assert_eq!(error["code"], "ollama_not_running");
    assert!(error["message"].as_str().unwrap().contains("ollama.com"));
  }

  #[test]
  fn picks_a_model_that_can_chat() {
    let models = chat_models(&tags());
    assert_eq!(models, ["gemma3:4b", "llama3.1:8b"]);
    assert_eq!(pick_model(&models).as_deref(), Some("llama3.1:8b"));
    assert_eq!(pick_model(&models[..1]).as_deref(), Some("gemma3:4b"));

    let (base, _) = fake_ollama(vec![("200 OK", json!({ "models": [] }))]);
    let error = serde_json::to_value(block_on(chat(&base, "hi", None)).unwrap_err()).unwrap();
    assert_eq!(error["code"], "ollama_no_model");
  }

  #[test]
  fn sends_suggestions_as_separate_turns_and_asks_for_json() {
    let answer = json!({ "message": { "role": "assistant", "content": " {\"results\":[]} \n" } });
    let (base, requests) = fake_ollama(vec![("200 OK", tags()), ("200 OK", answer)]);
    let request = json!({
      "system": "Return JSON", "fewshot": [{ "user": "example", "model": "{}" }],
      "query": "What next?", "candidates": [{ "id": "id-1", "title": "Hades" }],
    });
    assert_eq!(block_on(chat(&base, &request.to_string(), None)), Ok("{\"results\":[]}".into()));

    assert_eq!(requests.recv().unwrap().0, "/api/tags");
    let (path, body) = requests.recv().unwrap();
    assert_eq!(path, "/api/chat");
    assert_eq!((&body["model"], &body["stream"], &body["format"]), (&json!("llama3.1:8b"), &json!(false), &json!("json")));
    let roles: Vec<_> = body["messages"].as_array().unwrap().iter().map(|m| m["role"].as_str().unwrap()).collect();
    assert_eq!(roles, ["system", "user", "assistant", "user"]);
    let asked: Value = serde_json::from_str(body["messages"][3]["content"].as_str().unwrap()).unwrap();
    assert_eq!((&asked["query"], &asked["candidates"][0]["title"]), (&json!("What next?"), &json!("Hades")));
  }

  #[test]
  fn plain_questions_get_the_library_and_plain_text() {
    let (turns, wants_json) = build_messages("Plan my evening", Some("- Hades: playing"));
    assert!(!wants_json);
    assert!(turns[0]["content"].as_str().unwrap().contains("- Hades: playing"));
    assert_eq!(turns[1]["content"], "Plan my evening");
    assert!(build_messages("hi", None).0[0]["content"].as_str().unwrap().contains("cannot see"));
  }

  #[test]
  fn passes_on_what_ollama_complains_about() {
    let refusal = json!({ "error": "model requires more system memory" });
    let (base, _) = fake_ollama(vec![("200 OK", tags()), ("500 Internal Server Error", refusal)]);
    assert_eq!(
      block_on(chat(&base, "hi", None)),
      Err(CommandError::Text("Ollama: model requires more system memory".into()))
    );
  }

  #[test]
  fn describes_games_with_the_relevant_ones_first() {
    let library = json!({
      "identities": [
        { "identityId": "a", "title": "Old Game", "installed": false },
        { "identityId": "b", "title": "Hades", "appid": 1145360, "installed": true, "ttbMainH": 22.0, "criticScore": 93 },
      ],
      "libraryItems": [
        { "identityId": "b", "status": "playing", "playtimeForeverMin": 90, "lastPlayedAtISO": "2025-01-02T10:00:00.000Z" },
      ],
    });
    let prices = json!({ "byApp": { "1145360": { "price": 6.25, "currency": "USD", "discountPercent": 75 } } });
    assert_eq!(
      describe_library(&library, &prices).unwrap(),
      "- Hades: playing, installed, 1.5 h played, last played 2025-01-02, main story 22 h, critic score 93, 6.25 USD (-75%)\n- Old Game"
    );
    assert_eq!(describe_library(&Value::Null, &Value::Null), None);
  }

  #[test]
  fn makes_room_for_long_lists() {
    let of = |chars: usize| context_size(&[json!({ "content": "x".repeat(chars) })]);
    assert_eq!((of(10), of(12_000), of(1_000_000)), (4096, 8192, 32768));
  }
}
