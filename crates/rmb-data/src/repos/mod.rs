//! Repositories — the only place SQL is executed. Parameterized queries only (never string
//! interpolation). Each module owns one aggregate; pure rules live in `rmb-domain`.

pub mod customers;
pub mod dashboard;
pub mod invoices;
pub mod items;
pub mod jobs;
pub mod meta;
pub mod payments;
pub mod quotes;
pub mod recurring;
pub mod reports;
pub mod settings;

use serde::{Deserialize, Serialize};

use crate::error::DataError;

/// What part of a document list to return. The database does the searching and paging, so a screen
/// never has to load every document ever made.
#[derive(Debug, Clone, Deserialize)]
pub struct ListQuery {
    pub search: Option<String>,
    /// `all`, a status, or a named group (such as `unpaid`), as each list documents.
    pub status: String,
    pub limit: i64,
}

impl ListQuery {
    /// Everything, up to `limit`.
    pub fn first(limit: i64) -> Self {
        Self {
            search: None,
            status: "all".into(),
            limit,
        }
    }

    /// Reject a filter the list doesn't know (it would otherwise just match nothing) and keep the
    /// size of one response reasonable.
    pub(crate) fn check(&self, statuses: &[&str]) -> Result<(), DataError> {
        if self.status != "all" && !statuses.contains(&self.status.as_str()) {
            return Err(DataError::Other(format!(
                "unknown filter '{}'",
                self.status
            )));
        }
        if !(1..=5_000).contains(&self.limit) {
            return Err(DataError::Other(
                "a list can show between 1 and 5,000 rows".into(),
            ));
        }
        Ok(())
    }
}

/// The first rows that match, and how many match altogether.
#[derive(Debug, Clone, Serialize)]
pub struct Page<T> {
    pub rows: Vec<T>,
    pub total: i64,
}

/// A `LIKE` pattern that matches `search` literally anywhere in the text: `%`, `_` and `\` typed by
/// the user are escaped (queries use `ESCAPE '\'`) rather than acting as wildcards.
pub(crate) fn like_pattern(search: Option<&str>) -> String {
    let escaped = search
        .unwrap_or("")
        .trim()
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("%{escaped}%")
}

#[cfg(test)]
mod tests {
    #[test]
    fn like_patterns_are_literal() {
        assert_eq!(super::like_pattern(Some(" 50% off_ ")), "%50\\% off\\_%");
        assert_eq!(super::like_pattern(None), "%%");
    }
}
