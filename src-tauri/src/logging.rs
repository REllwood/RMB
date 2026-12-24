//! A small local log of problems, for support. Installed builds have no console, so without this
//! there is nothing to look at when something goes wrong. It stays on this computer, holds error
//! messages rather than business data, and is capped at about 1 MB (plus the previous file).

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

const FILE_NAME: &str = "rmb.log";
const PREVIOUS_NAME: &str = "rmb.previous.log";
const MAX_BYTES: u64 = 1024 * 1024;
/// Longest single entry kept; a runaway message can't fill the log.
const MAX_ENTRY_CHARS: usize = 4_000;

static LOG_FILE: OnceLock<PathBuf> = OnceLock::new();

/// Start logging into `dir`, and record panics as well as reported errors. Best-effort: a folder
/// that can't be created just means no log.
pub fn init(dir: &Path) {
    if let Err(error) = fs::create_dir_all(dir) {
        eprintln!("no log file: {error}");
        return;
    }
    let file = dir.join(FILE_NAME);
    if LOG_FILE.set(file).is_err() {
        return;
    }
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        error(&format!("panic: {info}"));
        previous(info);
    }));
    write_entry(
        "info",
        &format!("RMB {} started", env!("CARGO_PKG_VERSION")),
    );
}

/// Where the log is, once [`init`] has run.
pub fn path() -> Option<&'static Path> {
    LOG_FILE.get().map(PathBuf::as_path)
}

/// Record a problem (and print it, for development).
pub fn error(message: &str) {
    eprintln!("{message}");
    write_entry("error", message);
}

fn write_entry(level: &str, message: &str) {
    if let Some(file) = path() {
        append(file, level, message, SystemTime::now());
    }
}

/// Add one line to `file`, first setting a full log aside. Errors are ignored: logging must never
/// be the thing that breaks the app.
fn append(file: &Path, level: &str, message: &str, now: SystemTime) {
    if fs::metadata(file).is_ok_and(|m| m.len() >= MAX_BYTES) {
        let _ = fs::rename(file, file.with_file_name(PREVIOUS_NAME));
    }
    let mut text: String = message.chars().take(MAX_ENTRY_CHARS).collect();
    if text.len() < message.len() {
        text.push('…');
    }
    // One entry per line, so a pasted log stays readable.
    let text = text.replace('\r', "").replace('\n', "\n    ");
    if let Ok(mut log) = OpenOptions::new().create(true).append(true).open(file) {
        let _ = writeln!(log, "{} {level}: {text}", timestamp(now));
    }
}

/// UTC as `YYYY-MM-DD HH:MM:SSZ`.
fn timestamp(time: SystemTime) -> String {
    let seconds = time
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or_default();
    let (days, rest) = (seconds / 86_400, seconds % 86_400);
    // Howard Hinnant's `civil_from_days`, for dates after 1970.
    let shifted = days + 719_468;
    let era = shifted / 146_097;
    let day_of_era = shifted % 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 {
        shifted_month + 3
    } else {
        shifted_month - 9
    };
    let year = year_of_era + era * 400 + u64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02} {:02}:{:02}:{:02}Z",
        rest / 3_600,
        rest % 3_600 / 60,
        rest % 60
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn at(seconds: u64) -> SystemTime {
        UNIX_EPOCH + Duration::from_secs(seconds)
    }

    fn temp_log(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("rmb-log-{label}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir.join(FILE_NAME)
    }

    #[test]
    fn timestamps_are_calendar_dates() {
        assert_eq!(timestamp(at(0)), "1970-01-01 00:00:00Z");
        assert_eq!(timestamp(at(951_827_696)), "2000-02-29 12:34:56Z");
        assert_eq!(timestamp(at(1_798_761_599)), "2026-12-31 23:59:59Z");
    }

    #[test]
    fn entries_are_one_per_line_and_capped() {
        let file = temp_log("entries");
        append(&file, "error", "first\nsecond", at(0));
        append(&file, "error", &"x".repeat(10_000), at(1));
        let text = fs::read_to_string(&file).unwrap();
        assert!(text.starts_with("1970-01-01 00:00:00Z error: first\n    second\n"));
        assert!(text.len() < 5_000, "long entries are cut");
        assert!(text.trim_end().ends_with('…'));
    }

    #[test]
    fn a_full_log_is_set_aside_once() {
        let file = temp_log("rotate");
        fs::write(&file, vec![b'a'; MAX_BYTES as usize]).unwrap();
        append(&file, "error", "after", at(0));
        assert_eq!(
            fs::read_to_string(&file).unwrap(),
            "1970-01-01 00:00:00Z error: after\n"
        );
        let previous = file.with_file_name(PREVIOUS_NAME);
        assert_eq!(fs::metadata(previous).unwrap().len(), MAX_BYTES);
    }
}
