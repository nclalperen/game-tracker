use chrono::{DateTime, Utc};
use once_cell::sync::Lazy;
use reqwest::{blocking::Client, StatusCode};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::Value;
use std::{
  collections::HashMap,
  env,
  fs::{self, File},
  io::{BufReader, BufWriter},
  path::{Path, PathBuf},
  sync::Mutex,
  thread::sleep,
  time::{Duration, Instant},
};
use thiserror::Error;

use crate::{error::CommandError, secrets::{self, Provider}, vdf};

const USER_AGENT: &str = "GameTracker/Steam (+https://tracker.local)";
const API_HOST: &str = "api.steampowered.com";
const STORE_HOST: &str = "store.steampowered.com";
const STORE_URL: &str = "https://store.steampowered.com";

const TTL_PROFILE: Duration = Duration::from_secs(24 * 60 * 60);
const TTL_OWNED: Duration = Duration::from_secs(24 * 60 * 60);
const TTL_APPLIST: Duration = Duration::from_secs(7 * 24 * 60 * 60);
const TTL_APPDETAILS: Duration = Duration::from_secs(30 * 24 * 60 * 60);
const TTL_PRICE: Duration = Duration::from_secs(3 * 24 * 60 * 60);
const TTL_NEWS: Duration = Duration::from_secs(6 * 60 * 60);
const TTL_ACHIEVEMENTS: Duration = Duration::from_secs(24 * 60 * 60);
const TTL_SCHEMA: Duration = Duration::from_secs(30 * 24 * 60 * 60);
const TTL_PLAYER_COUNT: Duration = Duration::from_secs(10 * 60);
const TTL_RECENT: Duration = Duration::from_secs(6 * 60 * 60);

static CLIENT: Lazy<Client> = Lazy::new(|| {
  Client::builder()
    .user_agent(USER_AGENT)
    .timeout(Duration::from_secs(20))
    .connect_timeout(Duration::from_secs(10))
    .build()
    .expect("failed to build Steam client")
});

static LAST_REQUEST: Lazy<Mutex<HashMap<&'static str, Instant>>> =
  Lazy::new(|| Mutex::new(HashMap::new()));

#[derive(Debug, Error)]
pub enum SteamError {
  #[error("No Steam key is set")]
  MissingApiKey,
  #[error("HTTP error: {0}")]
  Http(String),
  #[error("Unexpected response: {0}")]
  Response(String),
  #[error("Cache error: {0}")]
  Cache(String),
  #[error("IO error: {0}")]
  Io(String),
  #[error("Parse error: {0}")]
  Parse(String),
}

impl From<reqwest::Error> for SteamError {
  /// The request URL holds the Steam key and these messages reach the screen, the
  /// saved logs and the diagnostics archive, so the URL is always left out.
  fn from(err: reqwest::Error) -> Self {
    let err = err.without_url();
    if err.is_decode() { SteamError::Parse(err.to_string()) } else { SteamError::Http(err.to_string()) }
  }
}

impl From<std::io::Error> for SteamError {
  fn from(err: std::io::Error) -> Self {
    SteamError::Io(err.to_string())
  }
}

type SteamResult<T> = Result<T, SteamError>;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SteamProfile {
  pub steamid: String,
  pub personaname: String,
  pub avatarfull: Option<String>,
  pub profileurl: Option<String>,
  pub loccountrycode: Option<String>,
  pub gameid: Option<String>,
  pub gameextrainfo: Option<String>,
  pub personastate: Option<i32>,
  pub communityvisibilitystate: Option<i32>,
  pub profilestate: Option<i32>,
  pub lastlogoff: Option<u64>,
  pub primaryclanid: Option<String>,
  pub timecreated: Option<u64>,
  pub last_fetched_iso: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct OwnedGame {
  pub appid: u32,
  pub name: String,
  pub playtime_forever_min: u32,
  pub playtime_2weeks_min: Option<u32>,
  pub rtime_last_played: Option<u64>,
  pub has_visible_stats: bool,
  pub img_icon_url: Option<String>,
  pub img_logo_url: Option<String>,
  pub playtime_windows_forever_min: Option<u32>,
  pub playtime_mac_forever_min: Option<u32>,
  pub playtime_linux_forever_min: Option<u32>,
  pub content_descriptorids: Option<Vec<u32>>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct RecentGame {
  pub appid: u32,
  pub name: String,
  pub playtime_2weeks_min: Option<u32>,
  pub playtime_forever_min: Option<u32>,
  pub last_played: Option<u64>,
  pub img_icon_url: Option<String>,
  pub img_logo_url: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Price {
  pub appid: u32,
  pub currency: String,
  pub initial: i32,
  pub final_: i32,
  pub discount_percent: i32,
  pub last_fetched_iso: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct WishlistRow {
  pub appid: u32,
  pub title: String,
  pub added_at_iso: Option<String>,
  pub priority: Option<i32>,
  pub currency: Option<String>,
  pub initial: Option<i32>,
  #[serde(rename = "final")]
  pub final_price: Option<i32>,
  pub discount_percent: Option<i32>,
  pub sale_end_iso: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct PcRequirements {
  pub minimum: Option<String>,
  pub recommended: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AppDetails {
  pub appid: u32,
  pub name: String,
  pub is_free: bool,
  pub header_image: Option<String>,
  pub capsule_image: Option<String>,
  pub background: Option<String>,
  pub short_description: Option<String>,
  pub genres: Vec<String>,
  pub categories: Vec<String>,
  pub release_date: Option<String>,
  pub controller_support: Option<String>,
  pub pc_requirements: Option<PcRequirements>,
  pub last_fetched_iso: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct NewsItem {
  pub gid: String,
  pub title: String,
  pub url: String,
  pub author: Option<String>,
  pub contents: Option<String>,
  pub date: u64,
  pub feedlabel: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct PlayerAchievementItem {
  pub api_name: String,
  pub achieved: bool,
  pub unlock_time: Option<u64>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct PlayerAchievements {
  pub steamid: String,
  pub appid: u32,
  pub unlocked: u32,
  pub total: u32,
  pub items: Vec<PlayerAchievementItem>,
  pub last_fetched_iso: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SchemaAchievement {
  pub api_name: String,
  pub display_name: String,
  pub description: Option<String>,
  pub icon: Option<String>,
  pub icongray: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AchievementSchema {
  pub appid: u32,
  pub items: Vec<SchemaAchievement>,
  pub last_fetched_iso: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AppIdName {
  pub appid: u32,
  pub name: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct InstallInfo {
  pub appid: u32,
  pub name: Option<String>,
  pub installdir: Option<String>,
  pub install_path: Option<String>,
  pub size_on_disk: Option<u64>,
  pub last_updated: Option<u64>,
  pub manifest_path: Option<String>,
}

fn steam_api_key() -> SteamResult<String> {
  secrets::require(Provider::Steam).map_err(|error| match error {
    CommandError::Text(message) => SteamError::Io(message),
    CommandError::Coded { .. } => SteamError::MissingApiKey,
  })
}

fn steam_cc() -> String {
  env::var("STEAM_REGION_CC").unwrap_or_else(|_| "us".to_string())
}

fn steam_lang() -> String {
  env::var("STEAM_LANG").unwrap_or_else(|_| "en".to_string())
}

fn iso_now() -> String {
  Utc::now().to_rfc3339()
}

fn data_root() -> SteamResult<PathBuf> {
  // Tests stay out of the folder the installed app uses.
  let base = if cfg!(test) { Some(env::temp_dir()) } else { dirs::data_dir() };
  let mut dir = base.ok_or_else(|| SteamError::Cache("Unable to determine data directory".into()))?;
  dir.push("GameTracker");
  fs::create_dir_all(&dir)?;
  Ok(dir)
}

/// Cache names contain a Steam ID and a language from outside, so keep them plain.
fn cache_file_name(name: &str) -> String {
  name
    .chars()
    .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.') { c } else { '_' })
    .collect()
}

fn cache_path(name: &str) -> SteamResult<PathBuf> {
  Ok(data_root()?.join(cache_file_name(name)))
}

fn read_cache<T: DeserializeOwned>(name: &str, ttl: Duration) -> SteamResult<Option<T>> {
  let path = cache_path(name)?;
  if !path.exists() {
    return Ok(None);
  }
  if let Ok(meta) = fs::metadata(&path) {
    if let Ok(modified) = meta.modified() {
      if modified.elapsed().unwrap_or_default() > ttl {
        let _ = fs::remove_file(&path);
        return Ok(None);
      }
    }
  }
  let reader = BufReader::new(File::open(&path)?);
  // A half-written or outdated cache file is a miss, not an error the user can do nothing about.
  Ok(serde_json::from_reader(reader).ok())
}

fn write_cache<T: Serialize>(name: &str, value: &T) -> SteamResult<()> {
  let path = cache_path(name)?;
  if let Some(parent) = path.parent() {
    fs::create_dir_all(parent)?;
  }
  let writer = BufWriter::new(File::create(path)?);
  serde_json::to_writer_pretty(writer, value).map_err(|e| SteamError::Cache(e.to_string()))
}

fn throttle(domain: &'static str) {
  let mut guard = LAST_REQUEST.lock().expect("lock poisoned");
  if let Some(last) = guard.get(domain) {
    let elapsed = last.elapsed();
    if elapsed < Duration::from_secs(1) {
      sleep(Duration::from_secs(1) - elapsed);
    }
  }
  guard.insert(domain, Instant::now());
}

fn fallback_app_title(appid: u32) -> String {
  format!("App {appid}")
}

/// Steam sends these placeholders (or nothing) for delisted or unreleased apps.
fn is_placeholder_title(title: &str) -> bool {
  title.trim().is_empty() || title == "App" || title == "Unknown App"
}

/// Asks the store for the real name when a wishlist row only had a placeholder.
fn resolve_title(appid: u32, raw_title: &str) -> String {
  if !is_placeholder_title(raw_title) {
    return raw_title.to_string();
  }
  match get_app_details(appid) {
    Ok(Some(details)) if !is_placeholder_title(&details.name) => details.name,
    _ => fallback_app_title(appid),
  }
}

/// Shortens a response body for an error message without cutting through a character.
fn snippet(body: &str, max_chars: usize) -> String {
  match body.char_indices().nth(max_chars) {
    Some((end, _)) => format!("{}…", &body[..end]),
    None => body.to_string(),
  }
}

fn iso_from_timestamp(value: i64) -> Option<String> {
  if value <= 0 {
    return None;
  }
  let seconds = if value > 10_000_000_000 { value / 1_000 } else { value };
  DateTime::<Utc>::from_timestamp(seconds, 0).map(|dt| dt.to_rfc3339())
}

fn api_get<T: DeserializeOwned>(path: &str, query: &[(&str, String)]) -> SteamResult<T> {
  throttle(API_HOST);
  let response = CLIENT
    .get(format!("https://{API_HOST}/{path}"))
    .query(query)
    .send()?
    .error_for_status()?;
  Ok(response.json()?)
}

fn wishlist_from_api(steamid: &str, region: &str, language: &str) -> SteamResult<Vec<WishlistRow>> {
  let key = steam_api_key()?;
  let mut rows: Vec<WishlistRow> = Vec::new();
  let mut page = 0;

  loop {
    let resp: Value = api_get(
      "IWishlistService/GetWishlist/v1/",
      &[
        ("key", key.clone()),
        ("steamid", steamid.to_string()),
        ("page", page.to_string()),
        ("num_per_page", "200".to_string()),
        ("language", language.to_string()),
        ("cc", region.to_string()),
      ],
    )?;

    let response = resp
      .get("response")
      .and_then(|v| v.as_object())
      .ok_or_else(|| SteamError::Parse("Wishlist API response missing 'response' object.".into()))?;

    if let Some(message) = response
      .get("message")
      .and_then(|v| v.as_str())
      .filter(|msg| !msg.is_empty())
      .filter(|_| page == 0)
    {
      return Err(SteamError::Http(format!("Steam wishlist API: {message}")));
    }

    let items = response
      .get("items")
      .or_else(|| response.get("wishlist"))
      .and_then(|v| v.as_array())
      .cloned()
      .unwrap_or_default();

    if items.is_empty() {
      break;
    }

    for item in items {
      if let Some(mut row) = map_wishlist_api_item(&item, region) {
        row.title = resolve_title(row.appid, &row.title);
        rows.push(row);
      }
    }

    let more_items = response
      .get("more_items")
      .and_then(|v| v.as_bool())
      .or_else(|| response.get("more_items").and_then(|v| v.as_i64()).map(|n| n != 0))
      .unwrap_or(false);

    if !more_items {
      break;
    }

    page += 1;
    if page > 20 {
      break;
    }
  }

  Ok(rows)
}

/// Maps one item without touching the network; `title` may still be a placeholder.
fn map_wishlist_api_item(item: &Value, fallback_currency: &str) -> Option<WishlistRow> {
  let appid = item.get("appid").and_then(|v| v.as_u64()).map(|v| v as u32)?;
  let store_item = item.get("store_item").and_then(|v| v.as_object());
  let title = item
    .get("name")
    .and_then(|v| v.as_str())
    .or_else(|| {
      store_item
        .and_then(|si| si.get("name").or_else(|| si.get("localized_name")))
        .and_then(|v| v.as_str())
    })
    .unwrap_or("")
    .to_string();

  let added_at_iso = item
    .get("added")
    .and_then(|v| v.as_i64())
    .and_then(iso_from_timestamp);

  let priority = item
    .get("priority")
    .and_then(|v| v.as_i64())
    .and_then(|v| i32::try_from(v).ok());

  let price_obj_primary = item
    .get("price")
    .or_else(|| item.get("pricing"))
    .and_then(|v| v.as_object());
  let price_obj_secondary = store_item
    .and_then(|si| {
      si.get("best_purchase_option")
        .or_else(|| si.get("price_overview"))
        .or_else(|| {
          si.get("purchase_options")
            .and_then(|opts| opts.as_array())
            .and_then(|arr| arr.first())
        })
        .and_then(|v| v.as_object())
    });
  let price_obj = price_obj_primary.or(price_obj_secondary);

  let mut currency = price_obj
    .and_then(|price| {
      price
        .get("currency")
        .or_else(|| price.get("formatted_currency"))
        .or_else(|| price.get("currency_code"))
    })
    .and_then(|v| v.as_str())
    .map(|s| s.to_uppercase());

  let initial = price_obj
    .and_then(|price| {
      price
        .get("initial")
        .or_else(|| price.get("base"))
        .or_else(|| price.get("initial_price"))
        .or_else(|| price.get("original_price_in_cents"))
    })
    .and_then(|v| v.as_i64())
    .and_then(|v| i32::try_from(v).ok());

  let final_price = price_obj
    .and_then(|price| {
      price
        .get("final")
        .or_else(|| price.get("current"))
        .or_else(|| price.get("final_price"))
        .or_else(|| price.get("discounted_price_in_cents"))
    })
    .and_then(|v| v.as_i64())
    .and_then(|v| i32::try_from(v).ok());

  let discount_percent = price_obj
    .and_then(|price| price.get("discount_percent").or_else(|| price.get("discount")))
    .and_then(|v| v.as_i64())
    .and_then(|v| i32::try_from(v).ok());

  let sale_end_iso = price_obj
    .and_then(|price| {
      price
        .get("discount_ends")
        .or_else(|| price.get("discount_end_date"))
        .or_else(|| price.get("discount_end_time"))
    })
    .and_then(|v| v.as_i64())
    .and_then(iso_from_timestamp);

  if currency.is_none() {
    currency = Some(fallback_currency.to_uppercase());
  }

  Some(WishlistRow {
    appid,
    title,
    added_at_iso,
    priority,
    currency,
    initial,
    final_price,
    discount_percent,
    sale_end_iso,
  })
}

fn store_get(base: &str, path: &str, query: &[(&str, String)]) -> SteamResult<Value> {
  throttle(STORE_HOST);
  let response = CLIENT
    .get(format!("{base}/{path}"))
    .query(query)
    .send()?
    .error_for_status()?;
  Ok(response.json()?)
}

pub fn resolve_vanity(vanity: &str) -> SteamResult<String> {
  #[derive(Deserialize)]
  struct VanityResp {
    response: VanityInner,
  }
  #[derive(Deserialize)]
  struct VanityInner {
    success: i32,
    steamid: Option<String>,
    message: Option<String>,
  }

  let key = steam_api_key()?;
  let resp: VanityResp = api_get(
    "ISteamUser/ResolveVanityURL/v1/",
    &[("key", key), ("vanityurl", vanity.to_string())],
  )?;

  if resp.response.success == 1 {
    resp
      .response
      .steamid
      .ok_or_else(|| SteamError::Response("SteamID missing in response".into()))
  } else {
    Err(SteamError::Response(
      resp
        .response
        .message
        .unwrap_or_else(|| "Failed to resolve vanity URL".into()),
    ))
  }
}

pub fn get_profile(steamid: &str) -> SteamResult<SteamProfile> {
  let cache_name = format!("steam_profile_{steamid}.json");
  if let Some(profile) = read_cache(&cache_name, TTL_PROFILE)? {
    return Ok(profile);
  }

  #[derive(Deserialize)]
  struct PlayersResp {
    response: PlayersInner,
  }
  #[derive(Deserialize)]
  struct PlayersInner {
    players: Vec<Player>,
  }
  #[derive(Deserialize)]
  struct Player {
    steamid: String,
    personaname: String,
    avatarfull: Option<String>,
    profileurl: Option<String>,
    loccountrycode: Option<String>,
    gameid: Option<String>,
    gameextrainfo: Option<String>,
    personastate: Option<i32>,
    communityvisibilitystate: Option<i32>,
    profilestate: Option<i32>,
    lastlogoff: Option<u64>,
    primaryclanid: Option<String>,
    timecreated: Option<u64>,
  }

  let key = steam_api_key()?;
  let resp: PlayersResp = api_get(
    "ISteamUser/GetPlayerSummaries/v2/",
    &[("key", key), ("steamids", steamid.to_string())],
  )?;
  let player = resp
    .response
    .players
    .into_iter()
    .next()
    .ok_or_else(|| SteamError::Response("Player not found".into()))?;

  let profile = SteamProfile {
    steamid: player.steamid,
    personaname: player.personaname,
    avatarfull: player.avatarfull,
    profileurl: player.profileurl,
    loccountrycode: player.loccountrycode,
    gameid: player.gameid,
    gameextrainfo: player.gameextrainfo,
    personastate: player.personastate,
    communityvisibilitystate: player.communityvisibilitystate,
    profilestate: player.profilestate,
    lastlogoff: player.lastlogoff,
    primaryclanid: player.primaryclanid,
    timecreated: player.timecreated,
    last_fetched_iso: iso_now(),
  };
  write_cache(&cache_name, &profile)?;
  Ok(profile)
}

pub fn get_owned_games(steamid: &str, include_free: bool) -> SteamResult<Vec<OwnedGame>> {
  let cache_name = format!("steam_owned_{steamid}_{include_free}.json");
  if let Some(games) = read_cache(&cache_name, TTL_OWNED)? {
    return Ok(games);
  }

  #[derive(Deserialize)]
  struct OwnedResp {
    response: OwnedInner,
  }
  #[derive(Deserialize)]
  struct OwnedInner {
    games: Option<Vec<OwnedGameRaw>>,
  }
  #[derive(Deserialize)]
  struct OwnedGameRaw {
    appid: u32,
    name: Option<String>,
    playtime_forever: Option<u32>,
    playtime_2weeks: Option<u32>,
    rtime_last_played: Option<u64>,
    has_community_visible_stats: Option<bool>,
    img_icon_url: Option<String>,
    img_logo_url: Option<String>,
    playtime_windows_forever: Option<u32>,
    playtime_mac_forever: Option<u32>,
    playtime_linux_forever: Option<u32>,
    content_descriptorids: Option<Vec<u32>>,
  }

  let key = steam_api_key()?;
  let resp: OwnedResp = api_get(
    "IPlayerService/GetOwnedGames/v1/",
    &[
      ("key", key),
      ("steamid", steamid.to_string()),
      ("include_appinfo", "1".to_string()),
      (
        "include_played_free_games",
        if include_free { "1" } else { "0" }.to_string(),
      ),
    ],
  )?;

  let games = resp
    .response
    .games
    .unwrap_or_default()
    .into_iter()
    .map(|g| OwnedGame {
      appid: g.appid,
      name: g.name.unwrap_or_else(|| fallback_app_title(g.appid)),
      playtime_forever_min: g.playtime_forever.unwrap_or(0),
      playtime_2weeks_min: g.playtime_2weeks,
      rtime_last_played: g.rtime_last_played,
      has_visible_stats: g.has_community_visible_stats.unwrap_or(false),
      img_icon_url: g.img_icon_url,
      img_logo_url: g.img_logo_url,
      playtime_windows_forever_min: g.playtime_windows_forever,
      playtime_mac_forever_min: g.playtime_mac_forever,
      playtime_linux_forever_min: g.playtime_linux_forever,
      content_descriptorids: g.content_descriptorids,
    })
    .collect::<Vec<_>>();

  write_cache(&cache_name, &games)?;
  Ok(games)
}

#[derive(Deserialize)]
struct CurrentPlayersResp {
  response: CurrentPlayersInner,
}
#[derive(Deserialize)]
struct CurrentPlayersInner {
  player_count: Option<u32>,
  result: Option<i32>,
}

pub fn get_current_players(appid: u32) -> SteamResult<Option<u32>> {
  let cache_name = format!("steam_playercount_{appid}.json");
  if let Some(count) = read_cache(&cache_name, TTL_PLAYER_COUNT)? {
    return Ok(count);
  }

  let resp: CurrentPlayersResp = api_get(
    "ISteamUserStats/GetNumberOfCurrentPlayers/v1/",
    &[("appid", appid.to_string())],
  )?;

  let count = resp.response.player_count.filter(|_| resp.response.result == Some(1));
  write_cache(&cache_name, &count)?;
  Ok(count)
}

#[derive(Deserialize)]
struct RecentResp {
  response: RecentInner,
}
#[derive(Deserialize)]
struct RecentInner {
  games: Option<Vec<RecentGameRaw>>,
}
#[derive(Deserialize)]
struct RecentGameRaw {
  appid: u32,
  name: Option<String>,
  playtime_2weeks: Option<u32>,
  playtime_forever: Option<u32>,
  rtime_last_played: Option<u64>,
  img_icon_url: Option<String>,
  img_logo_url: Option<String>,
}

pub fn get_recently_played_games(steamid: &str) -> SteamResult<Vec<RecentGame>> {
  let cache_name = format!("steam_recent_{steamid}.json");
  if let Some(games) = read_cache(&cache_name, TTL_RECENT)? {
    return Ok(games);
  }

  let key = steam_api_key()?;
  let resp: RecentResp = api_get(
    "IPlayerService/GetRecentlyPlayedGames/v1/",
    &[("key", key), ("steamid", steamid.to_string())],
  )?;

  let games = resp
    .response
    .games
    .unwrap_or_default()
    .into_iter()
    .map(|game| RecentGame {
      appid: game.appid,
      name: game.name.unwrap_or_else(|| fallback_app_title(game.appid)),
      playtime_2weeks_min: game.playtime_2weeks,
      playtime_forever_min: game.playtime_forever,
      last_played: game.rtime_last_played,
      img_icon_url: game.img_icon_url,
      img_logo_url: game.img_logo_url,
    })
    .collect::<Vec<_>>();

  write_cache(&cache_name, &games)?;
  Ok(games)
}

fn fetch_store_payload(
  base: &str,
  appid: u32,
  cc: &str,
  lang: &str,
) -> SteamResult<(Option<AppDetails>, Option<Price>)> {
  let payload = store_get(
    base,
    "api/appdetails",
    &[
      ("appids", appid.to_string()),
      ("cc", cc.to_string()),
      ("l", lang.to_string()),
    ],
  )?;
  parse_store_response(&payload, appid, iso_now())
}

fn parse_store_response(
  payload: &Value,
  appid: u32,
  iso: String,
) -> SteamResult<(Option<AppDetails>, Option<Price>)> {
  let entry = payload
    .get(appid.to_string())
    .ok_or_else(|| SteamError::Response("App not present in store response".into()))?;
  if !entry
    .get("success")
    .and_then(|v| v.as_bool())
    .unwrap_or(false)
  {
    return Ok((None, None));
  }
  let data = entry
    .get("data")
    .and_then(|v| v.as_object())
    .ok_or_else(|| SteamError::Response("Store data missing".into()))?;

  let genres = data
    .get("genres")
    .and_then(|v| v.as_array())
    .map(|arr| {
      arr
        .iter()
        .filter_map(|g| g.get("description").and_then(|d| d.as_str()).map(|s| s.to_string()))
        .collect::<Vec<_>>()
    })
    .unwrap_or_default();

  let categories = data
    .get("categories")
    .and_then(|v| v.as_array())
    .map(|arr| {
      arr
        .iter()
        .filter_map(|g| g.get("description").and_then(|d| d.as_str()).map(|s| s.to_string()))
        .collect::<Vec<_>>()
    })
    .unwrap_or_default();

  let pc_requirements = data
    .get("pc_requirements")
    .and_then(|v| v.as_object())
    .map(|req| PcRequirements {
      minimum: req.get("minimum").and_then(|v| v.as_str()).map(|s| s.to_string()),
      recommended: req.get("recommended").and_then(|v| v.as_str()).map(|s| s.to_string()),
    });

  let details = AppDetails {
    appid,
    name: data
      .get("name")
      .and_then(|v| v.as_str())
      .map(|s| s.to_string())
      .unwrap_or_else(|| fallback_app_title(appid)),
    is_free: data.get("is_free").and_then(|v| v.as_bool()).unwrap_or(false),
    header_image: data.get("header_image").and_then(|v| v.as_str()).map(|s| s.to_string()),
    capsule_image: data.get("capsule_image").and_then(|v| v.as_str()).map(|s| s.to_string()),
    background: data.get("background").and_then(|v| v.as_str()).map(|s| s.to_string()),
    short_description: data
      .get("short_description")
      .and_then(|v| v.as_str())
      .map(|s| s.to_string()),
    genres,
    categories,
    release_date: data
      .get("release_date")
      .and_then(|v| v.get("date"))
      .and_then(|v| v.as_str())
      .map(|s| s.to_string()),
    controller_support: data
      .get("controller_support")
      .and_then(|v| v.as_str())
      .map(|s| s.to_string()),
    pc_requirements,
    last_fetched_iso: iso.clone(),
  };

  let price = data.get("price_overview").and_then(|po| {
    Some(Price {
      appid,
      currency: po.get("currency")?.as_str()?.to_string(),
      initial: po.get("initial")?.as_i64()? as i32,
      final_: po.get("final")?.as_i64()? as i32,
      discount_percent: po.get("discount_percent")?.as_i64()? as i32,
      last_fetched_iso: iso,
    })
  });

  Ok((Some(details), price))
}

pub fn get_app_details(appid: u32) -> SteamResult<Option<AppDetails>> {
  let cc = steam_cc();
  let lang = steam_lang();
  let cache_name = format!("steam_app_{appid}_{cc}_{lang}.json");
  if let Some(details) = read_cache(&cache_name, TTL_APPDETAILS)? {
    return Ok(Some(details));
  }

  let (details, price) = fetch_store_payload(STORE_URL, appid, &cc, &lang)?;
  if let Some(details) = &details {
    write_cache(&cache_name, details)?;
  }
  if price.is_some() {
    let _ = write_cache(&price_cache_name(appid, &cc), &price);
  }
  Ok(details)
}

/// Not `steam_price_...`: files with that name are from versions that always asked for one region.
fn price_cache_name(appid: u32, cc: &str) -> String {
  format!("steam_store_price_{appid}_{cc}.json")
}

/// The price in one region. `fresh` asks Steam even if a price is cached, but a game known
/// to be free is left alone until the cache runs out.
pub fn get_price(appid: u32, region: &str, fresh: bool) -> SteamResult<Option<Price>> {
  get_price_from(STORE_URL, appid, region, fresh)
}

fn get_price_from(base: &str, appid: u32, region: &str, fresh: bool) -> SteamResult<Option<Price>> {
  let region = region.trim().to_lowercase();
  let cc = if region.is_empty() { steam_cc() } else { region };
  let cache_name = price_cache_name(appid, &cc);
  // The file of a free game holds `null`.
  match read_cache::<Option<Price>>(&cache_name, TTL_PRICE)? {
    Some(None) => return Ok(None),
    Some(price) if !fresh => return Ok(price),
    _ => {}
  }
  let (details, price) = fetch_store_payload(base, appid, &cc, &steam_lang())?;
  // Other games without a price may be about to get one, so only free ones are remembered.
  if price.is_some() || details.is_some_and(|details| details.is_free) {
    write_cache(&cache_name, &price)?;
  }
  Ok(price)
}

/// Maps one row of the public wishlist page without touching the network; `title` may
/// still be a placeholder.
fn map_wishlist_store_entry(appid: u32, entry: &Value, fallback_currency: &str) -> WishlistRow {
  let title = entry.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();

  let added_at_iso = entry
    .get("added")
    .and_then(|v| v.as_i64())
    .and_then(iso_from_timestamp);

  let priority_raw = entry
    .get("priority")
    .and_then(|v| v.as_i64())
    .and_then(|v| i32::try_from(v).ok());
  let priority = priority_raw.filter(|p| *p >= 0);

  let mut initial: Option<i32> = None;
  let mut final_price: Option<i32> = None;
  let mut discount_percent: Option<i32> = None;
  let mut sale_end_iso: Option<String> = None;
  let mut currency = entry
    .get("currency")
    .and_then(|v| v.as_str())
    .map(|s| s.to_string());

  if let Some(subs) = entry.get("subs").and_then(|v| v.as_array()) {
    if let Some(sub) = subs.first() {
      if let Some(v) = sub.get("price_in_cents").and_then(|val| val.as_i64()) {
        initial = i32::try_from(v).ok();
      }
      if let Some(v) = sub
        .get("price_in_cents_with_discount")
        .or_else(|| sub.get("price_with_discount"))
        .or_else(|| sub.get("price"))
        .and_then(|val| val.as_i64())
      {
        final_price = i32::try_from(v).ok();
      }
      if final_price.is_none() {
        final_price = initial;
      }
      if let Some(v) = sub
        .get("percent_savings")
        .or_else(|| sub.get("discount_pct"))
        .and_then(|val| val.as_i64())
      {
        discount_percent = i32::try_from(v).ok();
      } else if let Some(text) = sub
        .get("percent_savings_text")
        .and_then(|val| val.as_str())
      {
        let parsed = text
          .trim()
          // Shown as "-50%".
          .trim_matches(['-', '%'])
          .parse::<i32>()
          .ok();
        if let Some(pct) = parsed {
          discount_percent = Some(pct);
        }
      }
      if currency.is_none() {
        currency = sub
          .get("currency")
          .and_then(|val| val.as_str())
          .map(|s| s.to_string());
      }
      if let Some(end) = sub
        .get("discount_end_date")
        .or_else(|| sub.get("discount_end_timestamp"))
        .and_then(|val| val.as_i64())
      {
        sale_end_iso = iso_from_timestamp(end);
      }
    }
  }

  if let Some(v) = entry
    .get("sale_price")
    .and_then(|val| val.as_i64())
  {
    final_price = final_price.or_else(|| i32::try_from(v).ok());
  }

  WishlistRow {
    appid,
    title,
    added_at_iso,
    priority,
    currency: currency.map(|c| c.to_uppercase()).or_else(|| Some(fallback_currency.to_string())),
    initial,
    final_price,
    discount_percent: discount_percent.map(|pct| pct.clamp(0, 100)),
    sale_end_iso,
  }
}

pub fn get_wishlist(steamid: &str, cc: &str, lang: &str) -> SteamResult<Vec<WishlistRow>> {
  let region = if cc.trim().is_empty() {
    steam_cc()
  } else {
    cc.trim().to_string()
  };
  let language = if lang.trim().is_empty() {
    steam_lang()
  } else {
    lang.trim().to_string()
  };
  let region = region.to_lowercase();
  let language = language.to_lowercase();
  let fallback_currency = region.to_uppercase();
  let mut api_error: Option<SteamError> = None;

  match wishlist_from_api(steamid, &region, &language) {
    Ok(rows) => {
      if !rows.is_empty() {
        return Ok(rows);
      }
    }
    Err(SteamError::MissingApiKey) => {}
    Err(err) => {
      api_error = Some(err);
    }
  }

  let mut results = Vec::new();
  let mut page = 0;

  loop {
    throttle(STORE_HOST);
    let response = CLIENT
      .get(format!(
        "https://{STORE_HOST}/wishlist/profiles/{steamid}/wishlistdata/"
      ))
      .query(&[
        ("p", page.to_string()),
        ("cc", region.clone()),
        ("l", language.clone()),
      ])
      .header("X-Requested-With", "XMLHttpRequest")
      .header("Accept", "application/json")
      .send()?;

    match response.status() {
      StatusCode::FORBIDDEN | StatusCode::UNAUTHORIZED => return Ok(Vec::new()),
      StatusCode::NOT_FOUND => break,
      StatusCode::TOO_MANY_REQUESTS => {
        return Err(SteamError::Http("Steam wishlist rate limited. Try again in a moment.".into()))
      }
      status if !status.is_success() => {
        return Err(SteamError::Http(format!(
          "Steam wishlist request failed ({status})"
        )))
      }
      _ => {}
    }

    let body = response.text()?;
    if body.trim().is_empty() {
      break;
    }

    if body.trim_start().starts_with('<') {
      if let Some(err) = api_error {
        return Err(err);
      }
      let lower = body.to_lowercase();
      if lower.contains("sign in") || lower.contains("login") {
        return Err(SteamError::Http(
          "Steam returned a sign-in page. Open the Steam desktop client, sign in, and ensure the wishlist is public."
            .into(),
        ));
      }
      if lower.contains("wishlist is private") || lower.contains("this profile is private") {
        return Err(SteamError::Http(
          "Steam reports that the wishlist is private. Set it to public (Steam Store › Wishlist › Privacy Settings)."
            .into(),
        ));
      }
      return Err(SteamError::Parse(
        "Steam returned HTML instead of JSON for wishlist. This usually means Steam blocked the request; confirm you are logged in and the wishlist is public or provide a Steam Web API key."
          .into(),
      ));
    }

    let value: Value = serde_json::from_str(&body).map_err(|err| {
      SteamError::Parse(format!(
        "Failed to decode wishlist JSON ({err}). Body starts with: {}",
        snippet(&body, 240)
      ))
    })?;
    let map = match value.as_object() {
      Some(map) if !map.is_empty() => map,
      _ => break,
    };

    let mut page_had_rows = false;

    for (key, entry) in map {
      if key == "pinnedApps" {
        continue;
      }
      let appid: u32 = match key.parse() {
        Ok(id) => id,
        Err(_) => continue,
      };
      let mut row = map_wishlist_store_entry(appid, entry, &fallback_currency);
      row.title = resolve_title(appid, &row.title);
      results.push(row);
      page_had_rows = true;
    }

    if !page_had_rows {
      break;
    }

    page += 1;
  }

  Ok(results)
}

pub fn get_news(appid: u32, count: u8) -> SteamResult<Vec<NewsItem>> {
  let lang = steam_lang();
  let cache_name = format!("steam_news_{appid}_{lang}_{count}.json");
  if let Some(items) = read_cache(&cache_name, TTL_NEWS)? {
    return Ok(items);
  }

  #[derive(Deserialize)]
  struct NewsResp {
    appnews: AppNews,
  }
  #[derive(Deserialize)]
  struct AppNews {
    newsitems: Vec<NewsRaw>,
  }
  #[derive(Deserialize)]
  struct NewsRaw {
    gid: String,
    title: String,
    url: String,
    author: Option<String>,
    contents: Option<String>,
    feedlabel: Option<String>,
    date: u64,
  }

  let resp: NewsResp = api_get(
    "ISteamNews/GetNewsForApp/v2/",
    &[
      ("appid", appid.to_string()),
      ("count", count.to_string()),
      ("maxlength", "300".to_string()),
      ("feeds", "steam_community_announcements".to_string()),
      ("l", lang),
    ],
  )?;

  let news = resp
    .appnews
    .newsitems
    .into_iter()
    .map(|item| NewsItem {
      gid: item.gid,
      title: item.title,
      url: item.url,
      author: item.author,
      contents: item.contents,
      feedlabel: item.feedlabel,
      date: item.date,
    })
    .collect::<Vec<_>>();
  write_cache(&cache_name, &news)?;
  Ok(news)
}

pub fn get_player_achievements(steamid: &str, appid: u32) -> SteamResult<Option<PlayerAchievements>> {
  let cache_name = format!("steam_ach_{steamid}_{appid}.json");
  if let Some(ach) = read_cache(&cache_name, TTL_ACHIEVEMENTS)? {
    return Ok(Some(ach));
  }

  #[derive(Deserialize)]
  struct AchResp {
    playerstats: PlayerStatsRaw,
  }
  #[derive(Deserialize)]
  struct PlayerStatsRaw {
    #[serde(rename = "steamID")]
    steam_id: Option<String>,
    success: Option<bool>,
    achievements: Option<Vec<AchievementRaw>>,
    error: Option<String>,
  }
  #[derive(Deserialize)]
  struct AchievementRaw {
    #[serde(rename = "apiname")]
    api_name: String,
    achieved: i32,
    #[serde(rename = "unlocktime")]
    unlock_time: Option<u64>,
  }

  let key = steam_api_key()?;
  let resp: AchResp = api_get(
    "ISteamUserStats/GetPlayerAchievements/v1/",
    &[
      ("key", key),
      ("steamid", steamid.to_string()),
      ("appid", appid.to_string()),
    ],
  )?;

  let stats = resp.playerstats;
  if !stats.success.unwrap_or(false) {
    return Ok(None);
  }
  let achievements = match stats.achievements {
    Some(list) => list,
    None => return Ok(None),
  };

  let unlocked = achievements.iter().filter(|a| a.achieved == 1).count() as u32;
  let total = achievements.len() as u32;
  let items = achievements
    .into_iter()
    .map(|item| PlayerAchievementItem {
      api_name: item.api_name,
      achieved: item.achieved == 1,
      unlock_time: item.unlock_time,
    })
    .collect::<Vec<_>>();

  let result = PlayerAchievements {
    steamid: stats.steam_id.unwrap_or_else(|| steamid.to_string()),
    appid,
    unlocked,
    total,
    items,
    last_fetched_iso: iso_now(),
  };
  write_cache(&cache_name, &result)?;
  Ok(Some(result))
}

pub fn get_schema_for_game(appid: u32) -> SteamResult<Option<AchievementSchema>> {
  let cache_name = format!("steam_schema_{appid}.json");
  if let Some(schema) = read_cache(&cache_name, TTL_SCHEMA)? {
    return Ok(Some(schema));
  }

  #[derive(Deserialize)]
  struct SchemaResp {
    game: Option<GameRaw>,
  }
  #[derive(Deserialize)]
  struct GameRaw {
    availablegamestats: Option<GameStats>,
  }
  #[derive(Deserialize)]
  struct GameStats {
    achievements: Option<Vec<SchemaRaw>>,
  }
  #[derive(Deserialize)]
  struct SchemaRaw {
    #[serde(rename = "name")]
    api_name: String,
    #[serde(rename = "displayName")]
    display_name: String,
    description: Option<String>,
    icon: Option<String>,
    icongray: Option<String>,
  }

  let resp: SchemaResp = api_get(
    "ISteamUserStats/GetSchemaForGame/v2/",
    &[("appid", appid.to_string())],
  )?;
  let stats = match resp.game.and_then(|g| g.availablegamestats) {
    Some(stats) => stats,
    None => return Ok(None),
  };
  let achievements = match stats.achievements {
    Some(items) => items,
    None => return Ok(None),
  };

  let mapped = achievements
    .into_iter()
    .map(|item| SchemaAchievement {
      api_name: item.api_name,
      display_name: item.display_name,
      description: item.description,
      icon: item.icon,
      icongray: item.icongray,
    })
    .collect::<Vec<_>>();

  let schema = AchievementSchema {
    appid,
    items: mapped,
    last_fetched_iso: iso_now(),
  };
  write_cache(&cache_name, &schema)?;
  Ok(Some(schema))
}

pub fn get_applist() -> SteamResult<Vec<AppIdName>> {
  let cache_name = "steam_applist.json";
  if let Some(list) = read_cache(cache_name, TTL_APPLIST)? {
    return Ok(list);
  }

  #[derive(Deserialize)]
  struct AppListResp {
    applist: AppWrapper,
  }
  #[derive(Deserialize)]
  struct AppWrapper {
    apps: Vec<AppRaw>,
  }
  #[derive(Deserialize)]
  struct AppRaw {
    appid: u32,
    name: String,
  }

  let resp: AppListResp = api_get("ISteamApps/GetAppList/v2/", &[])?;
  let list = resp
    .applist
    .apps
    .into_iter()
    .map(|app| AppIdName {
      appid: app.appid,
      name: app.name,
    })
    .collect::<Vec<_>>();
  write_cache(cache_name, &list)?;
  Ok(list)
}

fn steam_root_candidates() -> Vec<PathBuf> {
  let mut roots = Vec::new();
  if let Ok(path) = env::var("STEAM_INSTALL_PATH") {
    roots.push(PathBuf::from(path));
  }
  if cfg!(target_os = "windows") {
    if let Ok(program_files) = env::var("PROGRAMFILES(X86)") {
      roots.push(PathBuf::from(program_files).join("Steam"));
    }
    if let Ok(program_files) = env::var("PROGRAMFILES") {
      roots.push(PathBuf::from(program_files).join("Steam"));
    }
  } else if let Some(home) = dirs::home_dir() {
    roots.push(home.join(".local/share/Steam"));
    roots.push(home.join(".steam/steam"));
  }
  roots
}

/// Reads the library paths from `libraryfolders.vdf`, in both the current layout
/// (numbered blocks with a `path`) and the one before 2021 (numbered paths).
fn parse_library_folders(content: &str) -> SteamResult<Vec<PathBuf>> {
  let doc = vdf::parse(content).map_err(SteamError::Parse)?;
  let folders = doc
    .block("libraryfolders")
    .ok_or_else(|| SteamError::Parse("libraryfolders.vdf has no 'libraryfolders' block".into()))?;
  Ok(
    folders
      .iter()
      // The old layout mixes in entries such as "TimeNextStatsReport".
      .filter(|(key, _)| key.parse::<u32>().is_ok())
      .filter_map(|(_, value)| match value {
        vdf::Value::Block(block) => block.text("path"),
        vdf::Value::Text(path) => Some(path.as_str()),
      })
      .filter(|path| !path.trim().is_empty())
      .map(PathBuf::from)
      .collect(),
  )
}

fn library_folders() -> SteamResult<Vec<PathBuf>> {
  let mut first_error = None;
  for root in steam_root_candidates() {
    let library_file = root.join("steamapps").join("libraryfolders.vdf");
    if !library_file.exists() {
      continue;
    }
    let parsed = fs::read_to_string(&library_file)
      .map_err(SteamError::from)
      .and_then(|content| parse_library_folders(&content));
    match parsed {
      // Steam always has a library in its own folder.
      Ok(paths) if paths.is_empty() => return Ok(vec![root]),
      Ok(paths) => return Ok(paths),
      Err(err) => {
        first_error.get_or_insert(err);
      }
    }
  }
  match first_error {
    Some(err) => Err(err),
    None => Ok(Vec::new()),
  }
}

/// `installdir` comes from a file on disk, so it must stay a plain folder name.
fn is_plain_folder_name(name: &str) -> bool {
  !name.trim().is_empty() && name != "." && name != ".." && !name.contains(['/', '\\', ':'])
}

fn parse_app_manifest(content: &str, steamapps: &Path, manifest_path: &Path) -> Option<InstallInfo> {
  let doc = vdf::parse(content).ok()?;
  let app_state = doc.block("AppState")?;
  let appid = app_state.text("appid")?.parse::<u32>().ok()?;
  let number = |key: &str| app_state.text(key).and_then(|v| v.parse::<u64>().ok());
  let installdir = app_state.text("installdir").map(str::to_string);
  let install_path = installdir
    .as_deref()
    .filter(|dir| is_plain_folder_name(dir))
    .map(|dir| steamapps.join("common").join(dir).to_string_lossy().to_string());

  Some(InstallInfo {
    appid,
    name: app_state.text("name").map(str::to_string),
    installdir,
    install_path,
    size_on_disk: number("SizeOnDisk"),
    last_updated: number("LastUpdated"),
    manifest_path: Some(manifest_path.to_string_lossy().to_string()),
  })
}

fn is_app_manifest(file_name: &str) -> bool {
  file_name.starts_with("appmanifest_") && file_name.ends_with(".acf")
}

fn scan_libraries(libraries: &[PathBuf]) -> Vec<InstallInfo> {
  let mut installs = Vec::new();
  for library in libraries {
    let steamapps = library.join("steamapps");
    // A library on an unplugged drive is normal, so skip what can't be read.
    let Ok(entries) = fs::read_dir(&steamapps) else { continue };
    for entry in entries.flatten() {
      if !entry.file_name().to_str().is_some_and(is_app_manifest) {
        continue;
      }
      let path = entry.path();
      if let Ok(content) = fs::read_to_string(&path) {
        installs.extend(parse_app_manifest(&content, &steamapps, &path));
      }
    }
  }
  installs
}

pub fn scan_manifests() -> SteamResult<Vec<InstallInfo>> {
  Ok(scan_libraries(&library_folders()?))
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn errors_never_contain_the_api_key() {
    use std::io::{Read, Write};
    /// Answers one request on this machine, or none if there is no answer to give.
    fn failure(answer: Option<&'static str>) -> String {
      let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
      let url = format!("http://{}/api", listener.local_addr().unwrap());
      std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let _ = stream.read(&mut [0; 4096]);
        if let Some(answer) = answer {
          write!(stream, "HTTP/1.1 {answer}\r\ncontent-length: 4\r\nconnection: close\r\n\r\noops").unwrap();
        }
      });
      let result = (|| -> SteamResult<Value> {
        let query = [("key", "SECRETKEY"), ("steamid", "1")];
        Ok(CLIENT.get(url).query(&query).send()?.error_for_status()?.json()?)
      })();
      result.unwrap_err().to_string()
    }
    for (answer, expected) in [(None, "HTTP error"), (Some("403 Forbidden"), "403"), (Some("200 OK"), "Parse error")] {
      let error = failure(answer);
      assert!(error.contains(expected), "{error}");
      assert!(!error.contains("SECRETKEY"), "{error}");
    }
  }

  use crate::test_server::serve;
  use serde_json::json;

  /// Steam's answer for one game. `price` is in hundredths.
  fn store_answer(appid: u32, is_free: bool, price: Option<(&str, i32)>) -> (&'static str, Value) {
    let mut data = json!({ "name": "Game", "is_free": is_free });
    if let Some((currency, amount)) = price {
      data["price_overview"] =
        json!({ "currency": currency, "initial": amount * 4, "final": amount, "discount_percent": 75 });
    }
    ("200 OK", json!({ appid.to_string(): { "success": true, "data": data } }))
  }

  /// Removes what an earlier run left in the cache and returns the file's path.
  fn no_price_cached(appid: u32, cc: &str) -> PathBuf {
    let path = cache_path(&price_cache_name(appid, cc)).unwrap();
    let _ = fs::remove_file(&path);
    path
  }

  #[test]
  fn a_price_is_asked_for_and_cached_per_region() {
    const APP: u32 = 4_000_000_001;
    let turkey = no_price_cached(APP, "tr");
    no_price_cached(APP, "jp");
    assert!(turkey.ends_with("steam_store_price_4000000001_tr.json"), "{turkey:?}");
    // What versions that only knew the US price left behind.
    let old = json!({ "appid": APP, "currency": "USD", "initial": 1999, "final_": 499,
      "discount_percent": 75, "last_fetched_iso": iso_now() });
    for cc in ["us", "tr"] {
      write_cache(&format!("steam_price_{APP}_{cc}_en.json"), &old).unwrap();
    }

    let (base, requests) = serve(vec![
      store_answer(APP, false, Some(("USD", 237))),
      store_answer(APP, false, Some(("JPY", 57500))),
      store_answer(APP, false, Some(("USD", 948))),
    ]);
    let price = |region: &str, fresh| {
      get_price_from(&base, APP, region, fresh).unwrap().map(|p| (p.currency, p.final_, p.discount_percent))
    };
    let usd = |amount| Some(("USD".to_string(), amount, 75));
    let yen = Some(("JPY".to_string(), 57500, 75));
    assert_eq!(price("tr", false), usd(237));
    assert_eq!(price("jp", false), yen);
    // Both are cached now, each for its own region.
    assert_eq!(price(" TR ", false), usd(237));
    assert_eq!(price("jp", false), yen);
    assert_eq!(price("tr", true), usd(948));
    assert_eq!(price("tr", false), usd(948));

    let asked: Vec<_> = requests.try_iter().map(|r| r.path().to_string()).collect();
    assert_eq!(asked.len(), 3, "{asked:?}");
    for (path, cc) in asked.iter().zip(["tr", "jp", "tr"]) {
      assert!(path.contains("appids=4000000001") && path.contains(&format!("cc={cc}&")), "{path}");
    }
  }

  #[test]
  fn a_free_game_is_asked_about_once() {
    const APP: u32 = 4_000_000_002;
    no_price_cached(APP, "tr");
    let (base, requests) = serve(vec![store_answer(APP, true, None), store_answer(APP, true, None)]);
    for fresh in [true, true, false] {
      assert!(get_price_from(&base, APP, "tr", fresh).unwrap().is_none());
    }
    assert_eq!(requests.try_iter().count(), 1);
  }

  #[test]
  fn a_game_that_has_no_price_yet_is_asked_about_again() {
    const APP: u32 = 4_000_000_003;
    no_price_cached(APP, "tr");
    let (base, requests) = serve(vec![
      store_answer(APP, false, None),
      ("200 OK", json!({ APP.to_string(): { "success": false } })),
      store_answer(APP, false, Some(("USD", 1349))),
    ]);
    let price = || get_price_from(&base, APP, "tr", false).unwrap().map(|p| p.final_);
    assert_eq!([price(), price(), price()], [None, None, Some(1349)]);
    assert_eq!(requests.try_iter().count(), 3);
  }

  const LIBRARIES: &str = r#"
"libraryfolders"
{
	"contentstatsid"		"-123456789"
	"0"
	{
		"path"		"C:\\Program Files (x86)\\Steam"
		"label"		""
		"apps"
		{
			"620"		"12817137482"
		}
	}
	"1"
	{
		"path"		"D:\\Oyunlar\\Steam Kütüphanesi"
	}
}
"#;

  const MANIFEST: &str = r#"
"AppState"
{
	"appid"		"620"
	"universe"		"1"
	"name"		"Portal 2"
	"StateFlags"		"4"
	"installdir"		"Portal 2"
	"LastUpdated"		"1700000000"
	"SizeOnDisk"		"12817137482"
	"InstalledDepots"
	{
		"621"
		{
			"manifest"		"1"
		}
	}
}
"#;

  #[test]
  fn reads_library_paths_from_the_current_layout() {
    assert_eq!(
      parse_library_folders(LIBRARIES).unwrap(),
      [PathBuf::from(r"C:\Program Files (x86)\Steam"), PathBuf::from(r"D:\Oyunlar\Steam Kütüphanesi")]
    );
  }

  #[test]
  fn reads_library_paths_from_the_old_layout() {
    let old = r#""LibraryFolders" { "TimeNextStatsReport" "1600000000" "ContentStatsID" "1" "1" "E:\\Steam" }"#;
    assert_eq!(parse_library_folders(old).unwrap(), [PathBuf::from(r"E:\Steam")]);
  }

  #[test]
  fn reports_a_library_file_it_cannot_read() {
    assert!(parse_library_folders("\"libraryfolders\" {").is_err());
    assert!(parse_library_folders("\"other\" { }").is_err());
  }

  #[test]
  fn reads_an_app_manifest() {
    let steamapps = Path::new("lib").join("steamapps");
    let info = parse_app_manifest(MANIFEST, &steamapps, &steamapps.join("appmanifest_620.acf")).unwrap();
    assert_eq!(info.appid, 620);
    assert_eq!(info.name.as_deref(), Some("Portal 2"));
    assert_eq!(info.size_on_disk, Some(12_817_137_482));
    assert_eq!(info.last_updated, Some(1_700_000_000));
    let expected = steamapps.join("common").join("Portal 2").to_string_lossy().to_string();
    assert_eq!(info.install_path, Some(expected));
  }

  #[test]
  fn an_app_manifest_cannot_point_outside_its_library() {
    for dir in ["..", r"..\\..\\Windows", "/etc", r"C:\\Windows", ""] {
      let text = format!(r#""AppState" {{ "appid" "1" "installdir" "{dir}" }}"#);
      let info = parse_app_manifest(&text, Path::new("lib"), Path::new("m")).unwrap();
      assert_eq!(info.install_path, None, "installdir {dir:?}");
    }
  }

  #[test]
  fn skips_manifests_without_a_usable_id() {
    for text in ["", "\"AppState\" { }", "\"AppState\" { \"appid\" \"x\" }", "\"AppState\" {"] {
      assert!(parse_app_manifest(text, Path::new("lib"), Path::new("m")).is_none(), "accepted {text:?}");
    }
  }

  #[test]
  fn scans_real_folders_and_ignores_missing_libraries_and_other_files() {
    let root = env::temp_dir().join(format!("gametracker-steam-{}", std::process::id()));
    let steamapps = root.join("steamapps");
    fs::create_dir_all(&steamapps).unwrap();
    fs::write(steamapps.join("appmanifest_620.acf"), MANIFEST).unwrap();
    fs::write(steamapps.join("appmanifest_1.acf"), "damaged {").unwrap();
    fs::write(steamapps.join("appmanifest_620.acf.bak"), MANIFEST).unwrap();
    let installs = scan_libraries(&[root.join("unplugged"), root.clone()]);
    fs::remove_dir_all(&root).unwrap();
    assert_eq!(installs.iter().map(|i| i.appid).collect::<Vec<_>>(), [620]);
  }

  #[test]
  fn reads_store_details_and_price() {
    let payload = json!({ "620": { "success": true, "data": {
      "name": "Portal 2", "is_free": false, "header_image": "https://x/h.jpg",
      "genres": [{ "id": "1", "description": "Action" }, { "id": "2" }],
      "categories": [{ "description": "Co-op" }],
      "release_date": { "coming_soon": false, "date": "18 Apr, 2011" },
      "pc_requirements": { "minimum": "<b>Min</b>" },
      "price_overview": { "currency": "TRY", "initial": 1000, "final": 500, "discount_percent": 50 }
    } } });
    let (details, price) = parse_store_response(&payload, 620, "now".into()).unwrap();
    let (details, price) = (details.unwrap(), price.unwrap());
    assert_eq!(details.name, "Portal 2");
    assert_eq!(details.genres, ["Action"]);
    assert_eq!(details.categories, ["Co-op"]);
    assert_eq!(details.release_date.as_deref(), Some("18 Apr, 2011"));
    assert_eq!(details.pc_requirements.unwrap().recommended, None);
    assert_eq!((price.currency.as_str(), price.initial, price.final_, price.discount_percent), ("TRY", 1000, 500, 50));
  }

  #[test]
  fn a_free_or_unknown_app_has_no_price() {
    // Steam sends an empty list instead of an object when there are no requirements.
    let free = json!({ "1": { "success": true, "data": { "is_free": true, "pc_requirements": [] } } });
    let (details, price) = parse_store_response(&free, 1, "now".into()).unwrap();
    let details = details.unwrap();
    assert_eq!((details.name.as_str(), details.is_free), ("App 1", true));
    assert!(details.pc_requirements.is_none() && price.is_none());

    let unknown = parse_store_response(&json!({ "1": { "success": false } }), 1, "now".into()).unwrap();
    assert!(unknown.0.is_none() && unknown.1.is_none());
    assert!(parse_store_response(&json!({}), 1, "now".into()).is_err());
    assert!(parse_store_response(&json!({ "1": { "success": true } }), 1, "now".into()).is_err());
  }

  #[test]
  fn maps_a_wishlist_api_item() {
    let item = json!({ "appid": 620, "added": 1_700_000_000, "priority": 3, "store_item": {
      "name": "Portal 2",
      "best_purchase_option": { "currency": "usd", "original_price_in_cents": 999, "discounted_price_in_cents": 499,
        "discount_percent": 50, "discount_end_date": 1_700_100_000 }
    } });
    let row = map_wishlist_api_item(&item, "us").unwrap();
    assert_eq!((row.appid, row.title.as_str(), row.priority), (620, "Portal 2", Some(3)));
    assert_eq!((row.currency.as_deref(), row.initial, row.final_price), (Some("USD"), Some(999), Some(499)));
    assert_eq!(row.added_at_iso.as_deref(), Some("2023-11-14T22:13:20+00:00"));
    assert!(row.sale_end_iso.is_some());
    assert!(map_wishlist_api_item(&json!({ "name": "no id" }), "us").is_none());
  }

  #[test]
  fn maps_a_wishlist_page_entry() {
    let entry = json!({ "name": "Portal 2", "priority": -1, "added": 0, "subs": [
      { "price_in_cents": 1000, "price_in_cents_with_discount": 500, "percent_savings_text": "-50%", "currency": "eur" }
    ] });
    let row = map_wishlist_store_entry(620, &entry, "US");
    assert_eq!((row.initial, row.final_price, row.discount_percent), (Some(1000), Some(500), Some(50)));
    assert_eq!((row.currency.as_deref(), row.priority, row.added_at_iso), (Some("EUR"), None, None));
  }

  #[test]
  fn a_wishlist_page_entry_without_prices_still_maps() {
    let row = map_wishlist_store_entry(1, &json!({ "subs": [] }), "US");
    assert!(is_placeholder_title(&row.title));
    assert_eq!((row.initial, row.final_price, row.discount_percent), (None, None, None));
    let full_price = map_wishlist_store_entry(1, &json!({ "subs": [{ "price_in_cents": 700 }] }), "US");
    assert_eq!(full_price.final_price, Some(700));
  }

  #[test]
  fn timestamps_accept_seconds_and_milliseconds() {
    assert_eq!(iso_from_timestamp(1_700_000_000).as_deref(), Some("2023-11-14T22:13:20+00:00"));
    assert_eq!(iso_from_timestamp(1_700_000_000_000), iso_from_timestamp(1_700_000_000));
    assert_eq!(iso_from_timestamp(0), None);
    assert_eq!(iso_from_timestamp(-5), None);
  }

  #[test]
  fn error_snippets_never_split_a_character() {
    assert_eq!(snippet("ışık", 2), "ış…");
    assert_eq!(snippet("kısa", 240), "kısa");
  }

  #[test]
  fn cache_names_stay_inside_the_cache_folder() {
    assert_eq!(cache_file_name("steam_app_620_us_en.json"), "steam_app_620_us_en.json");
    assert_eq!(cache_file_name(r"steam_profile_..\..\x.json"), "steam_profile_.._.._x.json");
  }
}
