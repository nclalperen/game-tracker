#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod ally;
mod backup;
mod steam;
mod error;
mod hltb;
mod links;
mod ollama;
mod secrets;
mod sessions;
mod vdf;
#[cfg(test)]
mod test_server;
use commands::{
  get_opencritic_score, get_steam_price_try, steam_get_app_details, steam_get_applist,
  steam_get_current_players, steam_get_news, steam_get_owned_games, steam_get_player_achievements, steam_get_price,
  steam_get_profile, steam_get_recently_played, steam_get_schema_for_game, steam_get_wishlist, steam_resolve_vanity, steam_scan_manifests,
};

fn main() {
  #[cfg(debug_assertions)]
  {
    let _ = dotenvy::dotenv();
    let _ = dotenvy::from_filename(".env.local");
    let _ = dotenvy::from_filename("../.env.local");
  }

  tauri::Builder::default()
    .invoke_handler(tauri::generate_handler![
      commands::sessions_enable_cmd,
      commands::sessions_supported_cmd,
      hltb::hltb_search,
      hltb::hltb_clear_cache,
      get_steam_price_try,
      get_opencritic_score,
      steam_resolve_vanity,
      steam_get_profile,
      steam_get_owned_games,
      steam_get_recently_played,
      steam_get_app_details,
      steam_get_price,
      steam_get_wishlist,
      steam_get_news,
      steam_get_current_players,
      steam_get_player_achievements,
      steam_get_schema_for_game,
      steam_get_applist,
      steam_scan_manifests,
      commands::ally_get_data_dir,
      commands::ally_write_export,
      commands::ally_chat_cmd,
      commands::ollama_status,
      commands::pack_diagnostics_cmd,
      backup::save_backup_cmd,
      links::open_link_cmd,
      secrets::secrets_status,
      secrets::secrets_set,
      secrets::secrets_clear,
      secrets::secrets_read,
    ])
    .run(tauri::generate_context!())
    .expect("error while running tauri application");
}
