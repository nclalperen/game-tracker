//! Playtimes from HowLongToBeat, for as long as the site wants to answer.
//! A lookup is one plain request that says it comes from this app. The site refuses many
//! automated lookups. That is its choice, so there is no second way in.

use reqwest::redirect;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{collections::HashMap, fs, path::Path, time::Duration};
use tauri::async_runtime::Mutex;

use crate::commands::{cache_path, is_expired, normalize_key, now_unix, USER_AGENT};
use crate::error::CommandError;

const SEARCH_URL: &str = "https://howlongtobeat.com/api/search";
const CACHE_FILE: &str = "hltb_cache.json";
const FOUND_TTL_SECS: i64 = 30 * 24 * 60 * 60;
const NOT_FOUND_TTL_SECS: i64 = 24 * 60 * 60;
const TIMEOUT: Duration = Duration::from_secs(15);

/// True once the site has refused, so the rest of this run leaves it alone. Holding the lock
/// during a request lets games that are looked up at the same time learn from the first one.
static REFUSED: Mutex<bool> = Mutex::const_new(false);

#[derive(Debug, PartialEq, Serialize)]
pub struct HltbMeta {
  main_median_hours: Option<f32>,
  source: &'static str,
}

#[derive(Serialize, Deserialize)]
struct CacheEntry {
  value: Option<f32>,
  ts: i64,
}

#[tauri::command]
pub async fn hltb_search(title: String) -> Result<HltbMeta, CommandError> {
  search(SEARCH_URL, &cache_path(CACHE_FILE), &REFUSED, title.trim()).await
}

#[tauri::command]
pub fn hltb_clear_cache() -> Result<(), String> {
  let path = cache_path(CACHE_FILE);
  if path.exists() {
    fs::remove_file(path).map_err(|e| e.to_string())?;
  }
  Ok(())
}

async fn search(url: &str, cache_file: &Path, refused: &Mutex<bool>, title: &str) -> Result<HltbMeta, CommandError> {
  if title.is_empty() {
    return Ok(HltbMeta { main_median_hours: None, source: "hltb" });
  }

  let key = normalize_key(title);
  let saved = read_cache(cache_file).remove(&key);
  if let Some(CacheEntry { value, ts }) = saved {
    let ttl = if value.is_some() { FOUND_TTL_SECS } else { NOT_FOUND_TTL_SECS };
    if !is_expired(ts, ttl) {
      return Ok(HltbMeta { main_median_hours: value, source: "hltb-cache" });
    }
  }

  let mut refused = refused.lock().await;
  if !*refused {
    match ask(url, title).await? {
      Some(reply) => {
        let hours = reply.data.first().and_then(|game| game.gameplay_main);
        let mut cache = read_cache(cache_file);
        cache.insert(key, CacheEntry { value: hours, ts: now_unix() });
        write_cache(cache_file, &cache);
        return Ok(HltbMeta { main_median_hours: hours, source: "hltb" });
      }
      None => *refused = true,
    }
  }

  // An old playtime is still a good one when there is no way to get a newer one.
  match saved.and_then(|entry| entry.value) {
    Some(hours) => Ok(HltbMeta { main_median_hours: Some(hours), source: "hltb-cache" }),
    None => Err(CommandError::source_refused("hltb", "HowLongToBeat does not answer lookups from apps.")),
  }
}

#[derive(Deserialize)]
struct Reply {
  data: Vec<Game>,
}

#[derive(Deserialize)]
struct Game {
  #[serde(rename = "gameplayMain")]
  gameplay_main: Option<f32>,
}

/// None means no: a refusal, a redirect elsewhere, or a page where the data should be.
/// An error is a fault that can pass, such as no connection or a broken server.
async fn ask(url: &str, title: &str) -> Result<Option<Reply>, CommandError> {
  let query = json!({
    "searchType": 1,
    "searchTerms": title.split_whitespace().collect::<Vec<_>>(),
    "searchPage": 1,
    "size": 5,
    "searchOptions": {
      "games": {
        "userId": 0,
        "platform": "",
        "sortCategory": "popular",
        "rangeCategory": "main",
        "rangeTime": "0",
        "gameplay": "",
        "modifier": ""
      },
      "users": { "sortCategory": "postcount" },
      "filter": { "sort": 0 }
    }
  });
  let fault = |e: reqwest::Error| format!("HowLongToBeat did not answer: {e}");
  let client = reqwest::Client::builder()
    .user_agent(USER_AGENT)
    .timeout(TIMEOUT)
    .redirect(redirect::Policy::none())
    .build()
    .map_err(fault)?;
  let response = client.post(url).json(&query).send().await.map_err(fault)?;
  let status = response.status();
  if status.is_server_error() {
    return Err(format!("HowLongToBeat has a problem right now (HTTP {status})").into());
  }
  if !status.is_success() {
    return Ok(None);
  }
  let text = response.text().await.map_err(fault)?;
  Ok(serde_json::from_str(&text).ok())
}

fn read_cache(path: &Path) -> HashMap<String, CacheEntry> {
  fs::read(path).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

fn write_cache(path: &Path, cache: &HashMap<String, CacheEntry>) {
  if let Ok(json) = serde_json::to_vec_pretty(cache) {
    let _ = fs::write(path, json);
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::test_server::serve;
  use serde_json::Value;
  use std::path::PathBuf;
  use tauri::async_runtime::block_on;

  /// A cache file of its own for each test, holding the given answers.
  fn cache_file(name: &str, entries: Value) -> PathBuf {
    let path = std::env::temp_dir().join(format!("gt-hltb-{}-{name}.json", std::process::id()));
    fs::write(&path, entries.to_string()).unwrap();
    path
  }

  fn found(hours: f32, source: &'static str) -> Result<HltbMeta, CommandError> {
    Ok(HltbMeta { main_median_hours: Some(hours), source })
  }

  fn code(result: Result<HltbMeta, CommandError>) -> Value {
    serde_json::to_value(result.unwrap_err()).unwrap()["code"].clone()
  }

  #[test]
  fn a_refusal_ends_the_lookups_for_this_run() {
    for (status, answer) in [
      ("403 Forbidden", json!({})),
      ("404 Not Found", json!({})),
      ("429 Too Many Requests", json!({})),
      ("302 Found", json!({})),
      ("200 OK", json!("<html>Are you a robot?</html>")),
    ] {
      let hour_ago = now_unix() - 3600;
      let cache = cache_file(&status[..3], json!({
        "hades": { "value": 21.5, "ts": hour_ago },
        "celeste": { "value": 8.0, "ts": 0 },
        "nothing": { "value": null, "ts": hour_ago },
      }));
      // The server would answer the second request properly, if there were one.
      let (base, requests) = serve(vec![(status, answer), ("200 OK", json!({ "data": [{ "gameplayMain": 1.0 }] }))]);
      let refused = Mutex::new(false);
      let look_up = |title: &str| block_on(search(&base, &cache, &refused, title));

      let error = serde_json::to_value(look_up("Portal").unwrap_err()).unwrap();
      assert_eq!((&error["code"], &error["provider"]), (&json!("source_refused"), &json!("hltb")), "{status}");
      assert_eq!(code(look_up("Portal")), "source_refused");
      assert_eq!(code(look_up("Doom")), "source_refused");
      assert_eq!(requests.try_iter().count(), 1, "{status}");

      assert_eq!(look_up("Hades"), found(21.5, "hltb-cache"));
      assert_eq!(look_up("Celeste"), found(8.0, "hltb-cache"), "an old answer is better than none");
      assert_eq!(look_up("Nothing"), Ok(HltbMeta { main_median_hours: None, source: "hltb-cache" }));
      assert_eq!(requests.try_iter().count(), 0, "{status}");
      fs::remove_file(cache).unwrap();
    }
  }

  #[test]
  fn games_looked_up_together_share_one_refusal() {
    let cache = cache_file("together", json!({}));
    let (base, requests) = serve(vec![("403 Forbidden", json!({})), ("403 Forbidden", json!({}))]);
    let refused = Mutex::new(false);
    std::thread::scope(|threads| {
      for title in ["Portal", "Doom", "Hades"] {
        let (base, cache, refused) = (&base, &cache, &refused);
        threads.spawn(move || assert_eq!(code(block_on(search(base, cache, refused, title))), "source_refused"));
      }
    });
    assert_eq!(requests.try_iter().count(), 1);
    fs::remove_file(cache).unwrap();
  }

  #[test]
  fn an_answer_is_saved_and_the_request_is_plain() {
    let cache = cache_file("answer", json!({}));
    let (base, requests) = serve(vec![
      ("200 OK", json!({ "data": [{ "gameplayMain": 3.5 }, { "gameplayMain": 9 }] })),
      ("200 OK", json!({ "data": [] })),
    ]);
    let refused = Mutex::new(false);
    let look_up = |title: &str| block_on(search(&base, &cache, &refused, title));

    assert_eq!(look_up("Portal"), found(3.5, "hltb"));
    assert_eq!(look_up("PORTAL\u{2122}"), found(3.5, "hltb-cache"));
    assert_eq!(look_up("Unknown Game"), Ok(HltbMeta { main_median_hours: None, source: "hltb" }));
    assert_eq!(look_up("Unknown Game"), Ok(HltbMeta { main_median_hours: None, source: "hltb-cache" }));

    let request = requests.recv().unwrap();
    assert_eq!(request.body["searchTerms"], json!(["Portal"]));
    let head = request.head.to_lowercase();
    assert!(head.contains("user-agent: gametracker/"), "{head}");
    for pretence in ["mozilla", "origin:", "referer:", "cookie:", "token"] {
      assert!(!head.contains(pretence), "{head}");
    }
    assert_eq!(requests.try_iter().count(), 1);
    fs::remove_file(cache).unwrap();
  }

  #[test]
  fn a_passing_fault_does_not_end_the_lookups() {
    let cache = cache_file("fault", json!({}));
    let refused = Mutex::new(false);
    let nobody = block_on(search("http://127.0.0.1:1", &cache, &refused, "Portal"));
    assert!(matches!(nobody, Err(CommandError::Text(_))));
    let (base, _) = serve(vec![("503 Service Unavailable", json!({})), ("200 OK", json!({ "data": [{ "gameplayMain": 3.5 }] }))]);
    let broken = block_on(search(&base, &cache, &refused, "Portal"));
    assert!(matches!(broken, Err(CommandError::Text(_))));
    assert_eq!(block_on(search(&base, &cache, &refused, "Portal")), found(3.5, "hltb"));
    fs::remove_file(cache).unwrap();
  }
}
