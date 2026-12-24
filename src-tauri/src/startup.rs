//! Startup: open (or create) the database, run one-time upgrades, then do the day's upkeep: back up,
//! and generate due recurring invoices. Upkeep runs again each day the app is left open. Problems that still leave a usable app become warnings on the
//! dashboard; problems that don't are reported to the user in a native dialog instead of a crash.

use std::path::{Path, PathBuf};
use std::time::Duration;

use rmb_data::db::Db;
use rmb_data::repos::{meta, recurring, settings};

use crate::commands::backup::RESTORE_OUTCOME_FILE;
use crate::logging;

/// Number of most-recent automatic backups kept (older days keep one each; see `prune_auto_backups`).
const LAUNCH_BACKUPS_KEPT: usize = 7;

/// How often to see whether a new day has started. A check costs one trivial query. Waiting until
/// midnight instead would miss days on a computer that sleeps, because the wait sleeps too.
const NEW_DAY_CHECK: Duration = Duration::from_secs(10 * 60);

/// `app_meta` keys: the folder chosen for second copies of backups, and when one last got there.
pub const SECOND_FOLDER: &str = "backup.second_folder";
pub const SECOND_COPIED_AT: &str = "backup.second_copied_at";

/// Open the database and apply one-time upgrades — the work the window must wait for. The launch
/// backup and recurring generation run afterwards in [`daily_upkeep`]. `Err` is a
/// complete, user-facing explanation.
pub async fn initialise(data_dir: &Path) -> Result<Db, String> {
    std::fs::create_dir_all(data_dir).map_err(|error| {
        format!(
            "RMB couldn't create its data folder at {}.\n\n{error}",
            data_dir.display()
        )
    })?;
    let db_path = data_dir.join("rmb.sqlite");
    let backups = data_dir.join("backups");
    let had_backups = contains_backups(&backups);

    let opened = rmb_data::db::open_app(&db_path, &backups)
        .await
        .map_err(|error| fatal_message(&db_path, &backups, &error.user_message()))?;
    let pool = opened.db;
    let mut warnings = Vec::new();

    // A restore restarts the app; this is where the user learns whether it worked.
    let outcome_path = data_dir.join(RESTORE_OUTCOME_FILE);
    if let Ok(outcome) = std::fs::read_to_string(&outcome_path) {
        let _ = std::fs::remove_file(&outcome_path);
        if !outcome.contains("was restored.") {
            warnings.push(outcome.trim().to_owned());
        }
    }
    if opened.created && had_backups {
        warnings.push(format!(
            "RMB couldn't find its database, so it started with an empty one. If you had data, restore \
             it in Settings → Backup & restore. Automatic backups are in {}.",
            backups.display()
        ));
    }
    match meta::take_upgrade_notices(&pool).await {
        Ok(notices) => warnings.extend(notices),
        Err(error) => logging::error(&format!("could not read upgrade notices: {error}")),
    }

    embed_legacy_logo(&pool, &mut warnings).await;
    if let Err(error) = settings::backfill_legacy_invoice_logo_assets(&pool).await {
        warnings.push(format!(
            "Historical invoice logos could not be upgraded. Re-import the logo and restart RMB. ({})",
            error.user_message()
        ));
    }

    if let Err(error) = meta::set(&pool, "startup.warning", &warnings.join("\n")).await {
        logging::error(&format!("could not store startup warning state: {error}"));
    }
    Ok(pool)
}

/// Do the day's upkeep now, then again whenever a new day starts, until the app closes. `done` is
/// called after each round, for the window to refresh. Blocks, so give it a thread of its own.
pub fn keep_up_to_date(pool: &Db, data_dir: &Path, done: impl Fn()) {
    let mut last_day = None;
    loop {
        // A closed pool means a restore is about to restart the app.
        if pool.is_closed() {
            return;
        }
        match tauri::async_runtime::block_on(meta::today(pool)) {
            Ok(today) if last_day.as_ref() != Some(&today) => {
                tauri::async_runtime::block_on(daily_upkeep(pool, data_dir));
                last_day = Some(today);
                done();
            }
            Ok(_) => {}
            Err(error) => logging::error(&format!("could not check the date: {error}")),
        }
        std::thread::sleep(NEW_DAY_CHECK);
    }
}

/// Back up now: the automatic backup, and its second copy if a folder has been chosen for one.
/// `Err` is what to tell the user.
async fn back_up(pool: &Db, data_dir: &Path) -> Result<(), String> {
    let written =
        rmb_data::backup::auto_backup(pool, &data_dir.join("backups"), LAUNCH_BACKUPS_KEPT)
            .await
            .map_err(|error| {
                format!(
                    "Automatic backup failed. Create a manual backup in Settings before entering new work. ({})",
                    error.user_message()
                )
            })?;
    let folder = meta::get(pool, SECOND_FOLDER)
        .await
        .ok()
        .flatten()
        .filter(|folder| !folder.is_empty());
    let Some(folder) = folder else {
        return Ok(());
    };
    second_copy(pool, written, PathBuf::from(folder))
        .await
        .map_err(|error| {
            format!(
                "Today's backup is on this computer, but the second copy couldn't be made. Connect the \
                 drive or choose another folder in Settings → Backup & restore. ({error})"
            )
        })
}

/// Copy the backup at `written` into the second folder and note when that last worked.
async fn second_copy(pool: &Db, written: PathBuf, folder: PathBuf) -> Result<(), String> {
    // Off the async threads: a sleeping network drive can take a long time to answer.
    tauri::async_runtime::spawn_blocking(move || {
        rmb_data::backup::copy_to_second_folder(&written, &folder, LAUNCH_BACKUPS_KEPT)
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.user_message())?;
    meta::set_to_now(pool, SECOND_COPIED_AT)
        .await
        .map_err(|error| error.user_message())
}

/// Choose the folder for second copies, making the first one now so a folder that can't be written
/// to is refused straight away. `None` stops making them; copies already made are left alone.
pub async fn choose_second_folder(
    pool: &Db,
    data_dir: &Path,
    folder: Option<PathBuf>,
) -> Result<(), String> {
    let text = |error: rmb_data::DataError| error.user_message();
    let Some(folder) = folder else {
        return meta::set(pool, SECOND_FOLDER, "").await.map_err(text);
    };
    let inside = |outer: &Path| match (folder.canonicalize(), outer.canonicalize()) {
        (Ok(chosen), Ok(outer)) => chosen.starts_with(outer),
        _ => false,
    };
    if !folder.is_dir() {
        return Err(format!("{} isn't available", folder.display()));
    }
    if inside(data_dir) {
        return Err(
            "choose a folder outside RMB's own data folder, ideally on another drive".into(),
        );
    }
    let written =
        rmb_data::backup::auto_backup(pool, &data_dir.join("backups"), LAUNCH_BACKUPS_KEPT)
            .await
            .map_err(text)?;
    second_copy(pool, written, folder.clone()).await?;
    meta::set(pool, SECOND_FOLDER, &folder.to_string_lossy())
        .await
        .map_err(text)
}

/// The automatic backup and recurring-invoice generation. Problems are added to the dashboard's
/// startup warning.
async fn daily_upkeep(pool: &Db, data_dir: &Path) {
    let mut warnings = Vec::new();

    // Rotating safety net: snapshot the database on every launch, and every day it stays open.
    if let Err(warning) = back_up(pool, data_dir).await {
        logging::error(&warning);
        warnings.push(warning);
    }

    // Generate any recurring invoices that have come due. Drafts only — nothing is issued without
    // the user.
    match recurring::run_due_now(pool).await {
        Ok(report) => warnings.extend(report.problems),
        Err(error) => {
            logging::error(&format!("recurring generation failed: {error}"));
            warnings.push(format!(
                "Recurring invoices could not be generated. Review Recurring invoices and try Generate due now. ({})",
                error.user_message()
            ));
        }
    }

    if warnings.is_empty() {
        return;
    }
    let existing = meta::get(pool, "startup.warning")
        .await
        .ok()
        .flatten()
        .unwrap_or_default();
    let combined = add_warnings(&existing, &warnings);
    if let Err(error) = meta::set(pool, "startup.warning", &combined).await {
        logging::error(&format!("could not store startup warning state: {error}"));
    }
}

/// Add warnings not already showing: a problem that lasts for days is said once, not once a day.
fn add_warnings(existing: &str, new: &[String]) -> String {
    let mut lines: Vec<&str> = existing.lines().filter(|l| !l.trim().is_empty()).collect();
    for line in new.iter().flat_map(|warning| warning.lines()) {
        if !line.trim().is_empty() && !lines.contains(&line) {
            lines.push(line);
        }
    }
    lines.join("\n")
}

fn contains_backups(dir: &Path) -> bool {
    std::fs::read_dir(dir).is_ok_and(|entries| {
        entries.filter_map(Result::ok).any(|entry| {
            entry
                .file_name()
                .to_str()
                .is_some_and(|name| name.ends_with(".sqlite"))
        })
    })
}

fn fatal_message(db_path: &Path, backups: &Path, error: &str) -> String {
    format!(
        "RMB couldn't open your business data, so it has not changed anything.\n\n\
         {error}\n\n\
         Your database: {}\nBackups: {}\n\n\
         If this started after an update, reinstall the previous version or contact support with \
         this message. Don't delete these files.",
        db_path.display(),
        backups.display()
    )
}

/// One-time upgrade for installs from before logos were embedded: copy the path-only logo into
/// SQLite so backups are portable. Only a file that fully decodes as the image type its extension
/// claims is embedded, so a bad file can never freeze onto issued invoices and break their PDFs.
async fn embed_legacy_logo(pool: &Db, warnings: &mut Vec<String>) {
    match settings::get_logo_asset(pool).await {
        Ok(Some(_)) => {}
        Err(error) => warnings.push(format!(
            "The stored business logo needs attention. Re-import it in Settings. ({})",
            error.user_message()
        )),
        Ok(None) => {
            let Ok(current) = settings::get(pool).await else {
                return;
            };
            let Some(path) = current.logo_path.as_deref() else {
                return;
            };
            match read_decodable_logo(Path::new(path)) {
                Some((bytes, format)) => {
                    if let Err(error) =
                        settings::set_logo_asset(pool, Some(path), Some((&bytes, format))).await
                    {
                        warnings.push(format!(
                            "The existing business logo could not be embedded in backups. Re-import it in Settings. ({error})"
                        ));
                    }
                }
                None => warnings.push(
                    "The existing business logo could not be read as a PNG or JPEG. Re-import it in Settings."
                        .into(),
                ),
            }
        }
    }
}

fn read_decodable_logo(path: &Path) -> Option<(Vec<u8>, &'static str)> {
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    let (format, image_format) = match extension.as_str() {
        "png" => ("png", image::ImageFormat::Png),
        "jpg" | "jpeg" => ("jpg", image::ImageFormat::Jpeg),
        _ => return None,
    };
    let bytes = std::fs::read(path).ok()?;
    if bytes.is_empty() || image::load_from_memory_with_format(&bytes, image_format).is_err() {
        return None;
    }
    Some((bytes, format))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_lasting_problem_is_said_once() {
        let drive = "The drive isn't available".to_owned();
        let schedule = "A schedule couldn't run".to_owned();
        let first = add_warnings("", std::slice::from_ref(&drive));
        assert_eq!(first, drive);
        assert_eq!(add_warnings(&first, std::slice::from_ref(&drive)), drive);
        assert_eq!(
            add_warnings(&first, &[schedule.clone(), drive.clone()]),
            format!("{drive}\n{schedule}")
        );
    }

    #[test]
    fn second_copies_follow_every_backup_and_say_when_they_cannot() {
        let root = std::env::temp_dir().join(format!("rmb-second-{}", std::process::id()));
        let data = root.join("data");
        let drive = root.join("drive");
        std::fs::create_dir_all(&data).unwrap();
        std::fs::create_dir_all(&drive).unwrap();
        tauri::async_runtime::block_on(async {
            let db = rmb_data::db::open(&data.join("rmb.sqlite")).await.unwrap();
            let copies = || {
                std::fs::read_dir(drive.join("RMB backups")).map_or(0, |entries| entries.count())
            };

            // Nowhere useful: inside RMB's own folder, or a folder that isn't there.
            for bad in [data.join("backups"), root.join("missing")] {
                let _ = std::fs::create_dir_all(data.join("backups"));
                assert!(choose_second_folder(&db, &data, Some(bad)).await.is_err());
            }
            assert_eq!(meta::get(&db, SECOND_FOLDER).await.unwrap(), None);
            assert!(!root.join("missing").exists());
            let local = std::fs::read_dir(data.join("backups")).unwrap().count();
            assert_eq!(local, 0, "a refused folder doesn't cost a backup");

            // Choosing makes the first copy straight away; each backup then adds one.
            choose_second_folder(&db, &data, Some(drive.clone()))
                .await
                .unwrap();
            assert_eq!(copies(), 1);
            back_up(&db, &data).await.unwrap();
            assert_eq!(copies(), 2);
            assert!(meta::get(&db, SECOND_COPIED_AT).await.unwrap().is_some());

            // Unplugged: the local backup still happens, the user hears about it, and nothing is
            // written where the drive used to be.
            let unplugged = root.join("unplugged");
            std::fs::rename(&drive, &unplugged).unwrap();
            let problem = back_up(&db, &data).await.unwrap_err();
            assert!(
                problem.contains("second copy couldn't be made"),
                "{problem}"
            );
            assert!(!drive.exists());
            std::fs::rename(&unplugged, &drive).unwrap();

            // Turned off: copies already made stay.
            choose_second_folder(&db, &data, None).await.unwrap();
            back_up(&db, &data).await.unwrap();
            assert_eq!(copies(), 2);
            db.close().await;
        });
        std::fs::remove_dir_all(&root).unwrap();
    }
}
