use regex::Regex;
use reqwest::{header, StatusCode};
use once_cell::sync::Lazy;
use deunicode::deunicode;

use strsim::jaro_winkler;

use serde::{de::DeserializeOwned, Deserialize, Serialize};

use serde_json::{json, Map, Value};
use zip::write::FileOptions;
use zip::CompressionMethod;
use zip::ZipWriter;
use std::{

  collections::HashMap,

  fs,
  io::Write,
  path::{Path, PathBuf},

  sync::{Mutex, OnceLock},

  thread,

  time::{Duration, SystemTime, UNIX_EPOCH},

};

use crate::steam;
use crate::steam::{
  AchievementSchema, AppDetails, AppIdName, InstallInfo, NewsItem, OwnedGame, PlayerAchievements,

  Price as SteamStorePrice, RecentGame, SteamProfile, WishlistRow,

};

use crate::error::CommandError;
use crate::ollama::{self, OllamaStatus, OLLAMA_URL};
use crate::sessions;
use tauri::Manager;
use chrono::Utc;

#[derive(Deserialize)]
pub struct DiagnosticsPayload {
  logs: Vec<Value>,
  digests: Vec<Value>,
  settings: Vec<Value>,
  versions: Option<Value>,
  console: Vec<String>,
}

#[tauri::command]
pub async fn pack_diagnostics_cmd(app: tauri::AppHandle, payload: DiagnosticsPayload) -> Result<String, String> {
  run_blocking(move || {
    let cache_dir = app
      .path()
      .app_cache_dir()
      .map_err(|e| format!("Unable to resolve cache directory: {}", e))?;
    fs::create_dir_all(&cache_dir)
      .map_err(|e| format!("Unable to create cache directory {} :: {}", cache_dir.display(), e))?;

    let timestamp = Utc::now().format("%Y%m%d-%H%M%S").to_string();
    let filename = format!("gametracker-diagnostics-{}.zip", timestamp);
    let archive_path = cache_dir.join(&filename);
    let file = fs::File::create(&archive_path)
      .map_err(|e| format!("Unable to create diagnostics archive {} :: {}", archive_path.display(), e))?;

    let mut writer = ZipWriter::new(file);
    let options = FileOptions::default().compression_method(CompressionMethod::Deflated);

    let logs_json = serde_json::to_vec_pretty(&payload.logs).map_err(|e| format!("Serialize logs failed: {}", e))?;
    writer
      .start_file("logs.json", options)
      .map_err(|e| format!("Write logs.json failed: {}", e))?;
    writer
      .write_all(&logs_json)
      .map_err(|e| format!("Write logs.json failed: {}", e))?;

    let digests_json =
      serde_json::to_vec_pretty(&payload.digests).map_err(|e| format!("Serialize digests failed: {}", e))?;
    writer
      .start_file("digests.json", options)
      .map_err(|e| format!("Write digests.json failed: {}", e))?;
    writer
      .write_all(&digests_json)
      .map_err(|e| format!("Write digests.json failed: {}", e))?;

    let settings_json =
      serde_json::to_vec_pretty(&payload.settings).map_err(|e| format!("Serialize settings failed: {}", e))?;
    writer
      .start_file("settings.json", options)
      .map_err(|e| format!("Write settings.json failed: {}", e))?;
    writer
      .write_all(&settings_json)
      .map_err(|e| format!("Write settings.json failed: {}", e))?;

    let mut versions_map: Map<String, Value> = Map::new();
    if let Some(Value::Object(obj)) = payload.versions {
      for (key, value) in obj {
        versions_map.insert(key, value);
      }
    }
    let package = app.package_info();
    versions_map.insert("appName".into(), json!(package.name.clone()));
    versions_map.insert("appVersion".into(), json!(package.version.to_string()));
    versions_map.insert("platform".into(), json!(std::env::consts::OS));
    versions_map.insert("arch".into(), json!(std::env::consts::ARCH));
    match crate::ally::ally_version(&app) {
      Ok(value) => {
        versions_map.insert("allyVersion".into(), json!(value));
      }
      Err(err) => {
        versions_map.insert("allyVersionError".into(), json!(err));
      }
    }
    let versions_json =
      serde_json::to_vec_pretty(&Value::Object(versions_map)).map_err(|e| format!("Serialize versions failed: {}", e))?;
    writer
      .start_file("versions.json", options)
      .map_err(|e| format!("Write versions.json failed: {}", e))?;
    writer
      .write_all(&versions_json)
      .map_err(|e| format!("Write versions.json failed: {}", e))?;

    let mut console_lines = payload.console;
    if console_lines.len() > 50 {
      console_lines = console_lines.split_off(console_lines.len().saturating_sub(50));
    }
    let console_payload = console_lines.join("\n");
    writer
      .start_file("console.log", options)
      .map_err(|e| format!("Write console.log failed: {}", e))?;
    writer
      .write_all(console_payload.as_bytes())
      .map_err(|e| format!("Write console.log failed: {}", e))?;

    writer
      .finish()
      .map_err(|e| format!("Finalize diagnostics archive failed: {}", e))?;

    Ok(archive_path.to_string_lossy().to_string())
  })
  .await
}

#[tauri::command]
pub async fn ally_version_cmd(app: tauri::AppHandle) -> Result<String, String> {
  run_blocking(move || {
    crate::ally::ally_version(&app)
  })
  .await
}

#[tauri::command]
pub fn ally_get_data_dir(_app: tauri::AppHandle) -> Result<String, String> {
  Ok(crate::ally::ally_data_dir_path().to_string_lossy().to_string())
}

#[tauri::command]
pub fn ally_write_export(
  _app: tauri::AppHandle,
  label: String,
  filename: String,
  contents: String,
) -> Result<usize, String> {
  crate::ally::ally_write_file(&label, &filename, &contents)
}

#[tauri::command]
pub async fn ally_embed_cmd(app: tauri::AppHandle, label: String) -> Result<String, String> {
  run_blocking(move || {
    crate::ally::ally_embed(&app, &label)
  })
  .await
}

#[tauri::command]
pub async fn ally_start_rag_cmd(app: tauri::AppHandle, label: String) -> Result<String, String> {
  run_blocking(move || {
    crate::ally::ally_start_rag(&app, &label)
  })
  .await
}

/// Reads what `ally_write_export` saved last, so questions can be answered from it.
#[tauri::command]
pub async fn ally_chat_cmd(message: String) -> Result<String, CommandError> {
  let read = |file: &str| -> Value {
    let path = crate::ally::ally_data_dir_path().join("my_library").join(file);
    fs::read(path).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
  };
  let library = ollama::describe_library(&read("library.json"), &read("prices.json"));
  ollama::chat(OLLAMA_URL, &message, library.as_deref()).await
}

#[tauri::command]
pub async fn ollama_status() -> OllamaStatus {
  ollama::status(OLLAMA_URL).await
}

const HLTB_CACHE_FILE: &str = "hltb_cache.json";
const OPENCRITIC_CACHE_FILE: &str = "opencritic_cache.json";
const HLTB_CACHE_TTL_SECS: i64 = 30 * 24 * 60 * 60;
const HLTB_NEGATIVE_TTL_SECS: i64 = 24 * 60 * 60; // 24h for not-found
const OPENCRITIC_CACHE_TTL_SECS: i64 = 7 * 24 * 60 * 60;
const OPENCRITIC_MAX_RETRIES: usize = 5;
const OPENCRITIC_BACKOFF_FALLBACK_MS: u64 = 700;
const OPENCRITIC_NEGATIVE_TTL_SECS: i64 = 24 * 60 * 60; // 24h for not-found
const DEFAULT_STEAM_REGION: &str = "us";
const USER_AGENT: &str = "GameTracker/1.0 (+https://tracker.local)";

#[derive(Serialize)]
pub struct HLTBMeta {
  pub main_median_hours: Option<f32>,
  pub source: String,
}

#[derive(Serialize, Deserialize, Clone)]
struct HltbCacheEntry {
  value: Option<f32>,
  ts: i64,
}

#[derive(Serialize, Deserialize, Clone)]
struct Cached {
  score: Option<f32>,
  cached_at: i64,
}

#[derive(Serialize)]
pub struct LegacySteamPrice {
  pub price: f32,
  pub currency: String,
}

#[derive(Deserialize)]
struct SteamPriceOverview {
  #[serde(rename = "final")]
  final_price: i32,
  currency: String,
}

#[derive(Deserialize)]
struct SteamAppData {
  price_overview: Option<SteamPriceOverview>,
}

#[derive(Deserialize)]
struct SteamAppResult {
  success: bool,
  data: Option<SteamAppData>,
}

/// Plain commands run on the main thread, so a slow request would freeze the window.
/// The blocking HTTP client also must not run on the async runtime's own threads.
async fn run_blocking<T, F>(work: F) -> Result<T, String>
where
  T: Send + 'static,
  F: FnOnce() -> Result<T, String> + Send + 'static,
{
  tauri::async_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())?
}

fn now_unix() -> i64 {
  SystemTime::now()
    .duration_since(UNIX_EPOCH)
    .unwrap_or_default()
    .as_secs() as i64
}

fn is_expired(ts: i64, ttl: i64) -> bool {
  now_unix().saturating_sub(ts) > ttl
}

fn data_root() -> PathBuf {
  let mut dir = dirs::data_dir().unwrap_or_else(std::env::temp_dir);
  dir.push("GameTracker");
  let _ = fs::create_dir_all(&dir);
  dir
}

fn cache_path(name: &str) -> PathBuf {
  let mut path = data_root();
  path.push(name);
  path
}

fn data_file(name: &str) -> PathBuf {
  cache_path(name)
}

fn read_cache_map<T>(name: &str) -> HashMap<String, T>
where
  T: DeserializeOwned,
{
  let path = cache_path(name);
  if let Ok(bytes) = fs::read(path) {
    serde_json::from_slice::<HashMap<String, T>>(&bytes).unwrap_or_default()
  } else {
    HashMap::new()
  }
}

fn write_cache_map<T>(name: &str, map: &HashMap<String, T>)
where
  T: Serialize,
{
  let path = cache_path(name);
  if let Some(parent) = path.parent() {
    let _ = fs::create_dir_all(parent);
  }
  if let Ok(json) = serde_json::to_vec_pretty(map) {
    let _ = fs::write(path, json);
  }
}

fn read_cache(path: &Path) -> HashMap<String, Cached> {
  if let Ok(bytes) = fs::read(path) {
    serde_json::from_slice::<HashMap<String, Cached>>(&bytes).unwrap_or_default()
  } else {
    HashMap::new()
  }
}

fn write_cache(path: &Path, map: &HashMap<String, Cached>) {
  if let Some(parent) = path.parent() {
    let _ = fs::create_dir_all(parent);
  }
  if let Ok(json) = serde_json::to_vec_pretty(map) {
    let _ = fs::write(path, json);
  }
}

fn normalize_key(title: &str) -> String {
  let s = normalize_title(title);
  s.to_lowercase()
}

fn normalize_title(input: &str) -> String {
  let trimmed = input.trim();
  if trimmed.is_empty() {
    return String::new();
  }
  // Drop the symbols first: deunicode would spell them out as "tm", "r" and "c".
  let mut s = deunicode(&trimmed.replace(['\u{2122}', '\u{00AE}', '\u{00A9}'], "")).to_lowercase();
  s = edition_paren_regex().replace_all(&s, " ").into_owned();
  s = year_regex().replace_all(&s, " ").into_owned();
  // collapse punctuation and brackets/quotes
  s = s.replace(":", " ");
  s = s.replace(";", " ");
  s = s.replace(",", " ");
  s = s.replace(".", " ");
  s = s.replace("\u{2014}", " "); // em dash —
  s = s.replace("\u{2013}", " "); // en dash –
  for ch in ['[', ']', '(', ')', '"', '\''] { s = s.replace(ch, " "); }
  s = whitespace_regex().replace_all(&s, " ").into_owned();
  let without_edition = edition_regex().replace(s.trim(), "").trim_end_matches([' ', '-']).to_string();
  // "Ultimate Edition" on its own is all there is to search for.
  if without_edition.is_empty() { s.trim().to_string() } else { without_edition }
}

/// Marketing suffixes only. Words such as "Royal", "Remake" or "Collection" stay, because
/// on their own they name a different game ("Persona 5" and "Persona 5 Royal").
fn edition_regex() -> &'static Regex {
  static RE: OnceLock<Regex> = OnceLock::new();
  RE.get_or_init(|| {
    Regex::new(
      r"\b(?:(?:game of the year|goty)(?: edition)?|(?:complete|definitive|ultimate|enhanced|deluxe|anniversary) edition)\s*$",
    )
    .unwrap()
  })
}

fn edition_paren_regex() -> &'static Regex {
  static RE: OnceLock<Regex> = OnceLock::new();
  RE.get_or_init(|| Regex::new(r"(?i)\(([^)]*(edition|remaster|remake|collection)[^)]*)\)").unwrap())
}

/// Only a year in brackets is a release date. A bare one can be the name ("Cyberpunk 2077").
fn year_regex() -> &'static Regex {
  static RE: OnceLock<Regex> = OnceLock::new();
  RE.get_or_init(|| Regex::new(r"[(\[](?:19|20)\d{2}[)\]]").unwrap())
}

fn whitespace_regex() -> &'static Regex {
  static RE: OnceLock<Regex> = OnceLock::new();
  RE.get_or_init(|| Regex::new(r"\s+").unwrap())
}

fn retry_after_duration(headers: &header::HeaderMap) -> Duration {
  if let Some(value) = headers.get(header::RETRY_AFTER) {
    if let Ok(text) = value.to_str() {
      if let Ok(secs) = text.parse::<u64>() {
        return Duration::from_secs(secs.max(1));
      }
    }
  }
  fallback_backoff()
}

fn fallback_backoff() -> Duration {
  let millis = SystemTime::now()
    .duration_since(UNIX_EPOCH)
    .unwrap_or_default()
    .subsec_millis() as u64;
  let jitter = millis % 300;
  Duration::from_millis(OPENCRITIC_BACKOFF_FALLBACK_MS + jitter)
}

fn clear_cache_file(name: &str) -> Result<(), String> {
  let path = cache_path(name);
  if path.exists() {
    fs::remove_file(path).map_err(|e| e.to_string())?;
  }
  Ok(())
}

async fn hltb_try_api(client: &reqwest::Client, title: &str) -> Result<Option<f32>, String> {
  let terms: Vec<&str> = title.split_whitespace().collect();
  let payload = serde_json::json!({
    "searchType": 1,
    "searchTerms": terms,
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

  let mut token: Option<String> = None;
  for attempt in 0..2 {
    let mut request = client
      .post("https://howlongtobeat.com/api/search")
      .header("origin", "https://howlongtobeat.com")
      .header("referer", "https://howlongtobeat.com/")
      .header("content-type", "application/json")
      .json(&payload);
    if let Some(t) = token.as_deref() {
      request = request.header("x-csrf-token", t);
    }

    let res = request.send().await.map_err(|e| e.to_string())?;
    if res.status() == StatusCode::FORBIDDEN && attempt == 0 {
      token = fetch_hltb_csrf(client).await?;
      if token.is_none() {
        return Ok(None);
      }
      continue;
    }

    if !res.status().is_success() {
      return Err(format!("HLTB HTTP {}", res.status()));
    }

    #[derive(Deserialize)]
    struct Item {
      #[serde(rename = "gameplayMain")]
      gameplay_main: Option<f32>,
    }
    #[derive(Deserialize)]
    struct ApiResp {
      data: Vec<Item>,
    }

    let body: ApiResp = res.json().await.map_err(|e| e.to_string())?;
    return Ok(body.data.get(0).and_then(|i| i.gameplay_main));
  }

  Ok(None)
}

async fn fetch_hltb_csrf(client: &reqwest::Client) -> Result<Option<String>, String> {
  let res = client
    .get("https://howlongtobeat.com/")
    .header("user-agent", USER_AGENT)
    .send()
    .await
    .map_err(|e| e.to_string())?;

  if !res.status().is_success() {
    return Err(format!("HLTB bootstrap HTTP {}", res.status()));
  }

  let text = res.text().await.map_err(|e| e.to_string())?;
  Ok(csrf_regex().captures(&text).map(|caps| caps[1].to_string()))
}

async fn hltb_try_html(client: &reqwest::Client, title: &str) -> Result<Option<f32>, String> {
  let q = urlencoding::encode(title);
  let url = format!("https://howlongtobeat.com/?q={}", q);
  let res = client
    .get(url)
    .header("user-agent", USER_AGENT)
    .send()
    .await
    .map_err(|e| e.to_string())?;

  if !res.status().is_success() {
    return Err(format!("HLTB HTML HTTP {}", res.status()));
  }

  let text = res.text().await.map_err(|e| e.to_string())?;

  Ok(main_hours_from_html(&text))
}

fn main_hours_from_html(html: &str) -> Option<f32> {
  [html_main_regex(), html_alt_regex()]
    .into_iter()
    .find_map(|re| re.captures(html)?.get(1)?.as_str().parse::<f32>().ok())
}

fn csrf_regex() -> &'static Regex {
  static RE: OnceLock<Regex> = OnceLock::new();
  RE.get_or_init(|| Regex::new(r#"csrfToken":"([^"]+)""#).unwrap())
}

fn html_main_regex() -> &'static Regex {
  static RE: OnceLock<Regex> = OnceLock::new();
  RE.get_or_init(|| Regex::new(r#""gameplayMain"\s*:\s*([0-9]+(?:\.[0-9]+)?)"#).unwrap())
}

fn html_alt_regex() -> &'static Regex {
  static RE: OnceLock<Regex> = OnceLock::new();
  RE.get_or_init(|| {
    Regex::new(
      r"(?i)Main\s+Story</div>\s*<span[^>]*>\s*([0-9]+(?:\.[0-9]+)?)",
    )
    .unwrap()
  })
}

#[tauri::command]
pub async fn hltb_search(title: String) -> Result<HLTBMeta, String> {
  let trimmed = title.trim();
  if trimmed.is_empty() {
    return Ok(HLTBMeta {
      main_median_hours: None,
      source: "hltb".into(),
    });
  }

  let key = normalize_key(trimmed);
  let mut cache = read_cache_map::<HltbCacheEntry>(HLTB_CACHE_FILE);
  if let Some(entry) = cache.get(&key) {
    let ttl = if entry.value.is_some() { HLTB_CACHE_TTL_SECS } else { HLTB_NEGATIVE_TTL_SECS };
    if !is_expired(entry.ts, ttl) {
      return Ok(HLTBMeta {
        main_median_hours: entry.value,
        source: "hltb-cache".into(),
      });
    }
  }

  let client = reqwest::Client::builder()
    .cookie_store(true)
    .user_agent(USER_AGENT)
    .build()
    .map_err(|e| e.to_string())?;

  match hltb_try_api(&client, trimmed).await {
    Ok(Some(main)) => {
      cache.insert(
        key.clone(),
        HltbCacheEntry {
          value: Some(main),
          ts: now_unix(),
        },
      );
      write_cache_map(HLTB_CACHE_FILE, &cache);
      return Ok(HLTBMeta {
        main_median_hours: Some(main),
        source: "hltb".into(),
      });
    }
    Ok(None) | Err(_) => {}
  }

  let fallback = hltb_try_html(&client, trimmed).await?;
  cache.insert(
    key,
    HltbCacheEntry {
      value: fallback,
      ts: now_unix(),
    },
  );
  write_cache_map(HLTB_CACHE_FILE, &cache);

  Ok(HLTBMeta {
    main_median_hours: fallback,
    source: "html".into(),
  })
}

#[tauri::command]
pub fn hltb_clear_cache() -> Result<(), String> {
  clear_cache_file(HLTB_CACHE_FILE)
}

#[tauri::command]
pub async fn get_steam_price_try(
  appid: u32,
  region: Option<String>,
) -> Result<Option<LegacySteamPrice>, String> {
  let cc = region
    .as_deref()
    .unwrap_or(DEFAULT_STEAM_REGION)
    .trim()
    .to_lowercase();
  let cc = if cc.is_empty() {
    DEFAULT_STEAM_REGION.to_string()
  } else {
    cc
  };

  let url = format!(
    "https://store.steampowered.com/api/appdetails?appids={}&cc={}&filters=price_overview",
    appid, cc
  );

  let client = reqwest::Client::builder()
    .user_agent(USER_AGENT)
    .build()
    .map_err(|e| e.to_string())?;

  let res = client.get(url).send().await.map_err(|e| e.to_string())?;
  if !res.status().is_success() {
    return Err(format!("Steam HTTP {}", res.status()));
  }
  let txt = res.text().await.map_err(|e| e.to_string())?;

  let v: Value = serde_json::from_str(&txt).map_err(|e| e.to_string())?;
  let key = appid.to_string();
  if let Some(entry) = v.get(&key) {
    let parsed: SteamAppResult = serde_json::from_value(entry.clone()).map_err(|e| e.to_string())?;
    if parsed.success {
      if let Some(data) = parsed.data {
        if let Some(po) = data.price_overview {
          let price = po.final_price as f32 / 100.0;
          let currency = po.currency.to_uppercase();
          return Ok(Some(LegacySteamPrice { price, currency }));
        }
      }
    }
  }

  Ok(None)
}

static CLIENT: Lazy<reqwest::blocking::Client> = Lazy::new(|| {
  reqwest::blocking::Client::builder()
    .user_agent(USER_AGENT)
    .build()
    .expect("client")
});

fn rapid_get_json(url: &str, headers: &header::HeaderMap) -> Result<Value, String> {
  let client = &*CLIENT;

  let mut attempt = 0;
  loop {
    attempt += 1;
    let response = client
      .get(url)
      .headers(headers.clone())
      .send()
      .map_err(|e| e.to_string())?;

    if response.status() == StatusCode::TOO_MANY_REQUESTS {
      if attempt >= OPENCRITIC_MAX_RETRIES {
        return Err("OpenCritic: too many requests (exhausted retries)".into());
      }
      let wait = retry_after_duration(response.headers());
      thread::sleep(wait);
      continue;
    }

    if !response.status().is_success() {
      return Err(format!("OpenCritic HTTP {}", response.status()));
    }

    return response.json::<Value>().map_err(|e| e.to_string());
  }
}

#[tauri::command]
pub async fn get_opencritic_score(title: String) -> Result<Option<f32>, String> {
  run_blocking(move || {
    // One lookup at a time: they share a cache file and a strict rate limit.
    static LOOKUP: Mutex<()> = Mutex::new(());
    let _guard = LOOKUP.lock().unwrap_or_else(|e| e.into_inner());
    let trimmed = title.trim();
    if trimmed.is_empty() {
      return Ok(None);
    }

    let api_key = std::env::var("OPENCRITIC_API_KEY")
      .map_err(|_| "OPENCRITIC_API_KEY is not set".to_string())?;
    let host = std::env::var("OPENCRITIC_HOST")
      .unwrap_or_else(|_| "opencritic-api.p.rapidapi.com".to_string());
    let debug = std::env::var("DEBUG_OC").ok().as_deref() == Some("1");

    let normalized_title = {
      let norm = normalize_title(trimmed);
      if norm.is_empty() {
        trimmed.to_string()
      } else {
        norm
      }
    };
    let cache_key = normalized_title.to_lowercase();

    let cache_path = data_file(OPENCRITIC_CACHE_FILE);
    let mut cache = read_cache(&cache_path);
    if let Some(entry) = cache.get(&cache_key) {
      let ttl = if entry.score.is_some() { OPENCRITIC_CACHE_TTL_SECS } else { OPENCRITIC_NEGATIVE_TTL_SECS };
      if !is_expired(entry.cached_at, ttl) {
        if debug { eprintln!("DEBUG_OC: CACHE_HIT {} -> {:?}", &cache_key, entry.score); }
        return Ok(entry.score);
      } else if debug { eprintln!("DEBUG_OC: CACHE_EXPIRED {}", &cache_key); }
    }

    let mut headers = header::HeaderMap::new();
    headers.insert(
      header::HeaderName::from_static("x-rapidapi-key"),
      header::HeaderValue::from_str(&api_key).map_err(|e| e.to_string())?,
    );
    headers.insert(
      header::HeaderName::from_static("x-rapidapi-host"),
      header::HeaderValue::from_str(&host).map_err(|e| e.to_string())?,
    );

    let query = urlencoding::encode(&normalized_title);
    let search_url = format!("https://{}/game/search?criteria={}", host, query);
    let search_json = rapid_get_json(&search_url, &headers)?;
    let Some(chosen) = pick_opencritic_match(&search_json, &normalized_title) else {
      if debug { eprintln!("DEBUG_OC: NO_MATCH for '{}': {}", trimmed, &normalized_title); }
      cache.insert(cache_key, Cached { score: None, cached_at: now_unix() });
      write_cache(&cache_path, &cache);
      return Ok(None);
    };

    let game_id = chosen
      .get("id")
      .and_then(|v| v.as_u64())
      .ok_or_else(|| "OpenCritic search result missing id".to_string())?;

    let details_url = format!("https://{}/game/{}", host, game_id);
    let details_json = rapid_get_json(&details_url, &headers)?;
    let score = opencritic_score(&details_json);

    cache.insert(cache_key, Cached { score, cached_at: now_unix() });
    write_cache(&cache_path, &cache);
    Ok(score)
  })
  .await
}

/// Picks the search result whose name is closest to the title, or none if all are too different.
fn pick_opencritic_match<'a>(search: &'a Value, normalized_title: &str) -> Option<&'a Value> {
  const MIN_SIMILARITY: f64 = 0.85;
  let results = search.as_array().or_else(|| search.get("results")?.as_array())?;
  let query = normalized_title.to_lowercase();
  let mut best: Option<(f64, &Value)> = None;
  for item in results {
    let Some(name) = item.get("name").and_then(|v| v.as_str()) else { continue };
    let name = normalize_title(name);
    let similarity = jaro_winkler(&query, &name).max(jaccard_token_set(&query, &name));
    if best.is_none_or(|(top, _)| similarity > top) {
      best = Some((similarity, item));
    }
  }
  best.filter(|(similarity, _)| *similarity >= MIN_SIMILARITY).map(|(_, item)| item)
}

/// OpenCritic reports -1 for a game that has no score yet.
fn opencritic_score(details: &Value) -> Option<f32> {
  details.get("topCriticScore").and_then(|v| v.as_f64()).filter(|v| *v >= 0.0).map(|v| v as f32)
}

#[tauri::command]
pub async fn steam_resolve_vanity(vanity: String) -> Result<String, String> {
  run_blocking(move || {
    let trimmed = vanity.trim();
    if trimmed.is_empty() {
      return Err("Vanity URL cannot be empty".into());
    }
    steam::resolve_vanity(trimmed).map_err(|e| e.to_string())
  })
  .await
}

#[tauri::command]
pub async fn steam_get_profile(steamid: String) -> Result<SteamProfile, String> {
  run_blocking(move || {
    let trimmed = steamid.trim();
    if trimmed.is_empty() {
      return Err("SteamID cannot be empty".into());
    }
    steam::get_profile(trimmed).map_err(|e| e.to_string())
  })
  .await
}

#[tauri::command]
pub async fn steam_get_owned_games(steamid: String, include_free: bool) -> Result<Vec<OwnedGame>, String> {
  run_blocking(move || {
    let trimmed = steamid.trim();
    if trimmed.is_empty() {
      return Err("SteamID cannot be empty".into());
    }
    steam::get_owned_games(trimmed, include_free).map_err(|e| e.to_string())
  })
  .await
}

#[tauri::command]
pub async fn steam_get_recently_played(steamid: String) -> Result<Vec<RecentGame>, String> {
  run_blocking(move || {
    let trimmed = steamid.trim();
    if trimmed.is_empty() {
      return Err("SteamID cannot be empty".into());
    }
    steam::get_recently_played_games(trimmed).map_err(|e| e.to_string())
  })
  .await
}

#[tauri::command]
pub async fn steam_get_app_details(appid: u32) -> Result<AppDetails, String> {
  run_blocking(move || {
    match steam::get_app_details(appid).map_err(|e| e.to_string())? {
      Some(details) => Ok(details),
      None => Err("App not found".into()),
    }
  })
  .await
}

#[tauri::command]
pub async fn steam_get_price(appid: u32) -> Result<Option<SteamStorePrice>, String> {
  run_blocking(move || {
    steam::get_price(appid).map_err(|e| e.to_string())
  })
  .await
}

#[tauri::command]
pub async fn steam_get_wishlist(steamid: String, cc: String, lang: String) -> Result<Vec<WishlistRow>, String> {
  run_blocking(move || {
    let trimmed = steamid.trim();
    if trimmed.is_empty() {
      return Err("SteamID cannot be empty".into());
    }
    steam::get_wishlist(trimmed, cc.trim(), lang.trim()).map_err(|e| e.to_string())
  })
  .await
}

#[tauri::command]
pub async fn steam_get_news(appid: u32, count: u8) -> Result<Vec<NewsItem>, String> {
  run_blocking(move || {
    let clamped = count.clamp(1, 20);
    steam::get_news(appid, clamped).map_err(|e| e.to_string())
  })
  .await
}

#[tauri::command]
pub async fn steam_get_current_players(appid: u32) -> Result<Option<u32>, String> {
  run_blocking(move || {
    steam::get_current_players(appid).map_err(|e| e.to_string())
  })
  .await
}

#[tauri::command]
pub async fn steam_get_player_achievements(steamid: String, appid: u32) -> Result<Option<PlayerAchievements>, String> {
  run_blocking(move || {
    let trimmed = steamid.trim();
    if trimmed.is_empty() {
      return Err("SteamID cannot be empty".into());
    }
    steam::get_player_achievements(trimmed, appid).map_err(|e| e.to_string())
  })
  .await
}

#[tauri::command]
pub async fn steam_get_schema_for_game(appid: u32) -> Result<Option<AchievementSchema>, String> {
  run_blocking(move || {
    steam::get_schema_for_game(appid).map_err(|e| e.to_string())
  })
  .await
}

#[tauri::command]
pub async fn steam_get_applist() -> Result<Vec<AppIdName>, String> {
  run_blocking(move || {
    steam::get_applist().map_err(|e| e.to_string())
  })
  .await
}

#[tauri::command]
pub async fn steam_scan_manifests() -> Result<Vec<InstallInfo>, String> {
  run_blocking(move || {
    steam::scan_manifests().map_err(|e| e.to_string())
  })
  .await
}
// simple token-set jaccard similarity on whitespace tokens
fn jaccard_token_set(a: &str, b: &str) -> f64 {
  use std::collections::HashSet;
  let ta: HashSet<_> = a.split_whitespace().collect();
  let tb: HashSet<_> = b.split_whitespace().collect();
  let inter = ta.intersection(&tb).count() as f64;
  let uni = ta.union(&tb).count() as f64;
  if uni == 0.0 { 0.0 } else { inter / uni }
}

#[tauri::command]
pub fn sessions_enable_cmd(app: tauri::AppHandle, enable: bool) -> Result<(), String> {
  sessions::sessions_enable(app, enable)
}

#[tauri::command]

pub fn sessions_now_playing_cmd() -> Result<Option<String>, String> {

  Ok(sessions::sessions_now_playing())

}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn title_cleanup_drops_symbols_punctuation_and_edition_suffixes() {
    for (input, expected) in [
      ("  Hades   II ", "hades ii"),
      ("Pokémon™ Legends: Arceus", "pokemon legends arceus"),
      ("The Witcher® 3: Wild Hunt - Game of the Year Edition", "the witcher 3 wild hunt"),
      ("Batman: Arkham City GOTY", "batman arkham city"),
      ("Control Ultimate Edition", "control"),
      ("Prey (2017)", "prey"),
      ("Mafia (Definitive Edition)", "mafia"),
      ("", ""),
      ("™", ""),
    ] {
      assert_eq!(normalize_title(input), expected, "input {input:?}");
    }
  }

  #[test]
  fn title_cleanup_keeps_words_and_years_that_name_the_game() {
    for (input, expected) in [
      ("Cyberpunk 2077", "cyberpunk 2077"),
      ("Football Manager 2024", "football manager 2024"),
      ("Persona 5 Royal", "persona 5 royal"),
      ("Halo: The Master Chief Collection", "halo the master chief collection"),
      ("The Complete Journey", "the complete journey"),
      ("Ultimate Edition", "ultimate edition"),
    ] {
      assert_eq!(normalize_title(input), expected, "input {input:?}");
    }
  }

  #[test]
  fn reads_main_story_hours_from_either_page_layout() {
    assert_eq!(main_hours_from_html(r#"{"gameplayMain": 12.5,"x":1}"#), Some(12.5));
    assert_eq!(main_hours_from_html(r#"{"gameplayMain":8}"#), Some(8.0));
    assert_eq!(main_hours_from_html("<div>Main  Story</div>\n <span class=\"t\"> 21.5 Hours</span>"), Some(21.5));
    assert_eq!(main_hours_from_html("<html>no times here</html>"), None);
  }

  #[test]
  fn reads_the_csrf_token() {
    let token = csrf_regex().captures(r#"{"csrfToken":"abc-123","a":1}"#).map(|c| c[1].to_string());
    assert_eq!(token.as_deref(), Some("abc-123"));
  }

  #[test]
  fn picks_the_closest_opencritic_result() {
    let search = json!([{ "id": 1, "name": "Hades II" }, { "id": 2 }, { "id": 3, "name": "Hades" }]);
    assert_eq!(pick_opencritic_match(&search, "hades").unwrap()["id"], 3);
    assert_eq!(pick_opencritic_match(&json!({ "results": search }), "hades").unwrap()["id"], 3);
  }

  #[test]
  fn rejects_opencritic_results_that_are_too_different_or_malformed() {
    for search in [json!([{ "id": 1, "name": "Stardew Valley" }]), json!([]), json!({}), json!("error"), json!([{ "id": 1 }])] {
      assert!(pick_opencritic_match(&search, "hades").is_none(), "matched in {search}");
    }
  }

  #[test]
  fn an_unscored_game_has_no_opencritic_score() {
    assert_eq!(opencritic_score(&json!({ "topCriticScore": 92.5 })), Some(92.5));
    assert_eq!(opencritic_score(&json!({ "topCriticScore": -1 })), None);
    assert_eq!(opencritic_score(&json!({})), None);
  }

  #[test]
  fn token_similarity_counts_shared_words() {
    assert_eq!(jaccard_token_set("a b", "b a"), 1.0);
    assert_eq!(jaccard_token_set("a b", "b c d"), 0.25);
    assert_eq!(jaccard_token_set("", ""), 0.0);
  }

  #[test]
  fn retry_after_is_read_in_seconds_and_never_zero() {
    let mut headers = header::HeaderMap::new();
    headers.insert(header::RETRY_AFTER, "7".parse().unwrap());
    assert_eq!(retry_after_duration(&headers), Duration::from_secs(7));
    headers.insert(header::RETRY_AFTER, "0".parse().unwrap());
    assert_eq!(retry_after_duration(&headers), Duration::from_secs(1));
    headers.insert(header::RETRY_AFTER, "soon".parse().unwrap());
    assert!(retry_after_duration(&headers) >= Duration::from_millis(OPENCRITIC_BACKOFF_FALLBACK_MS));
  }

  #[test]
  fn blocking_work_reports_its_result_and_survives_a_panic() {
    let run = |f: fn() -> Result<u8, String>| tauri::async_runtime::block_on(run_blocking(f));
    assert_eq!(run(|| Ok(1)), Ok(1));
    assert_eq!(run(|| Err("no".into())), Err("no".into()));
    assert!(run(|| panic!("boom")).is_err());
  }
}
