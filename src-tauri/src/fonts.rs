//! Fonts for PDFs. Documents use Typst's embedded fonts, so they look the same on every computer.
//! Those cover Latin, Greek, Cyrillic and Arabic text but not, for example, Japanese or Thai. When a
//! document contains characters they can't draw, the best matching fonts installed on this computer
//! are added for that document only, and any character still without one is reported instead of
//! silently printing as a box.

use std::collections::BTreeSet;
use std::sync::OnceLock;

use serde_json::Value;
use skrifa::MetadataProvider;
use typst::foundations::Bytes;
use typst::text::Font;

/// The embedded text families, in the order to try them. Listing them ahead of any added font keeps
/// text they can draw looking the same (Arabic, for one, needs its letters joined).
pub const EMBEDDED_ORDER: [&str; 3] = [
    "Libertinus Serif",
    "New Computer Modern",
    "DejaVu Sans Mono",
];

/// The embedded fonts, parsed once.
pub fn embedded() -> &'static [Font] {
    static FONTS: OnceLock<Vec<Font>> = OnceLock::new();
    FONTS.get_or_init(|| {
        typst_assets::fonts()
            .flat_map(|data| Font::iter(Bytes::new(data)))
            .collect()
    })
}

/// Every character in the document's text that `fonts` can't draw.
pub fn undrawable(document: &Value, fonts: &[Font]) -> BTreeSet<char> {
    let mut found = BTreeSet::new();
    collect(document, &mut found);
    found.retain(|&c| {
        !fonts
            .iter()
            .any(|f| f.info().coverage.contains(u32::from(c)))
    });
    found
}

fn collect(value: &Value, into: &mut BTreeSet<char>) {
    match value {
        Value::String(text) => into.extend(text.chars().filter(|&c| is_drawn(c))),
        Value::Array(items) => items.iter().for_each(|v| collect(v, into)),
        Value::Object(fields) => fields.values().for_each(|v| collect(v, into)),
        _ => {}
    }
}

/// Whether a character needs a glyph. Spaces, controls and invisible formatting marks (joiners,
/// direction marks, variation selectors) don't.
fn is_drawn(c: char) -> bool {
    !(c.is_whitespace()
        || c.is_control()
        || matches!(c, '\u{ad}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}')
        || matches!(c, '\u{2060}'..='\u{206f}' | '\u{fe00}'..='\u{fe0f}' | '\u{feff}'))
}

/// The fonts installed on this computer.
pub fn installed() -> fontdb::Database {
    let mut db = fontdb::Database::new();
    db.load_system_fonts();
    db
}

/// Fonts that claim every character but draw a placeholder or nothing for it.
const PLACEHOLDER_FONTS: [&str; 3] = ["lastresort", "last resort", "adobe blank"];

/// Pixel fonts that cover nearly everything but look poor: used only when nothing else will do.
const LAST_CHOICE_FONTS: [&str; 1] = ["unifont"];

fn named_like(face: &fontdb::FaceInfo, names: &[&str]) -> bool {
    face.families.iter().any(|(family, _)| {
        let family = family.to_lowercase();
        names.iter().any(|name| family.contains(name))
    })
}

/// More than this many extra fonts means the text isn't something these fonts are for.
const MAX_EXTRA_FONTS: usize = 6;

/// Pick fonts from `db` that draw `missing`, fewest first: each round takes the font that covers the
/// most of what's left, preferring regular upright faces. Returns them and what still has no font.
pub fn covering(db: &fontdb::Database, mut missing: BTreeSet<char>) -> (Vec<Font>, BTreeSet<char>) {
    let mut chosen = Vec::new();
    let candidates: Vec<(&fontdb::FaceInfo, BTreeSet<char>)> = db
        .faces()
        .filter(|face| !named_like(face, &PLACEHOLDER_FONTS))
        .filter_map(|face| {
            let covered = db.with_face_data(face.id, |data, index| {
                let charmap = skrifa::FontRef::from_index(data, index).ok()?.charmap();
                Some(
                    missing
                        .iter()
                        .copied()
                        .filter(|&c| charmap.map(c).is_some())
                        .collect::<BTreeSet<_>>(),
                )
            })??;
            (!covered.is_empty()).then_some((face, covered))
        })
        .collect();

    while !missing.is_empty() && chosen.len() < MAX_EXTRA_FONTS {
        let best = candidates
            .iter()
            .map(|(face, covered)| (face, covered.intersection(&missing).count()))
            .filter(|(_, count)| *count > 0)
            .max_by_key(|(face, count)| {
                let plain = face.style == fontdb::Style::Normal;
                let weight = i32::from(face.weight.0) - i32::from(fontdb::Weight::NORMAL.0);
                let good = !named_like(face, &LAST_CHOICE_FONTS);
                (good, *count, plain, -weight.abs())
            });
        let Some((face, _)) = best else { break };
        let font = db
            .with_face_data(face.id, |data, index| {
                Font::new(Bytes::new(data.to_vec()), index)
            })
            .flatten();
        let Some(font) = font else { break };
        missing.retain(|&c| !font.info().coverage.contains(u32::from(c)));
        chosen.push(font);
    }
    (chosen, missing)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn db_of(fonts: impl Iterator<Item = &'static [u8]>) -> fontdb::Database {
        let mut db = fontdb::Database::new();
        fonts.for_each(|data| db.load_font_data(data.to_vec()));
        db
    }

    #[test]
    fn embedded_fonts_draw_ordinary_documents() {
        let doc = json!({
            "name": "Łukasz Żółć & Søn, Nguyễn Văn Đức",
            "lines": [["Καλημέρα", "Привет", "£1,234.56 — 20%\n\u{200b}“ok”"]],
        });
        assert!(undrawable(&doc, embedded()).is_empty());
    }

    #[test]
    fn text_is_found_wherever_it_is_in_the_document() {
        let doc = json!({ "a": "株", "b": [["式"], { "c": "ok 会" }], "n": 3 });
        assert_eq!(
            undrawable(&doc, embedded()),
            BTreeSet::from(['会', '式', '株'])
        );
    }

    #[test]
    fn a_covering_font_is_added_and_the_rest_reported() {
        // The mono font is the only embedded one with Arabic, so treat it as an installed font.
        let db = db_of(typst_assets::fonts());
        let (fonts, missing) = covering(&db, BTreeSet::from(['م', 'ح', '株']));
        assert_eq!(fonts.len(), 1);
        assert!(fonts[0].info().coverage.contains(u32::from('م')));
        assert_eq!(
            fonts[0].info().variant.style,
            typst::text::FontStyle::Normal
        );
        assert_eq!(missing, BTreeSet::from(['株']));
    }

    #[test]
    fn the_embedded_families_exist() {
        for family in EMBEDDED_ORDER {
            assert!(
                embedded().iter().any(|f| f.info().family == family),
                "{family}"
            );
        }
    }

    #[test]
    fn without_fonts_everything_is_reported() {
        let (fonts, missing) = covering(&fontdb::Database::new(), BTreeSet::from(['株']));
        assert!(fonts.is_empty());
        assert_eq!(missing, BTreeSet::from(['株']));
    }
}
