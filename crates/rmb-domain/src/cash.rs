//! Cash-basis reporting: how much of each part of a document has been paid.
//!
//! A part-payment covers every line in proportion. Rounding each share on its own would lose or
//! invent cents, so shares come from rounding running totals: whatever has been paid, the shares add
//! up to exactly that, and once the document is paid in full every part is exactly itself.

use crate::money::Money;

/// How much of each of `parts` is covered when `paid` of their total has been paid.
///
/// What a single payment covers is the difference between the shares after it and before it.
pub fn paid_shares(parts: &[Money], paid: Money) -> Vec<Money> {
    let total: i128 = parts.iter().map(|p| i128::from(p.minor())).sum();
    if total <= 0 {
        return vec![Money::ZERO; parts.len()];
    }
    let paid = i128::from(paid.minor());
    let mut running = 0i128;
    let mut covered = 0i128;
    parts
        .iter()
        .map(|part| {
            running += i128::from(part.minor());
            // Round half up; `div_euclid` keeps that true below zero (discounts).
            let up_to_here = (2 * running * paid + total).div_euclid(2 * total);
            let share = up_to_here - covered;
            covered = up_to_here;
            Money::from_minor(i64::try_from(share).unwrap_or(0))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    fn money(values: &[i64]) -> Vec<Money> {
        values.iter().copied().map(Money::from_minor).collect()
    }

    #[test]
    fn a_part_payment_covers_every_part_in_proportion() {
        // $100 + $10 GST, and $50 untaxed: half paid.
        assert_eq!(
            paid_shares(&money(&[10_000, 1_000, 5_000]), Money::from_minor(8_000)),
            money(&[5_000, 500, 2_500])
        );
    }

    #[test]
    fn a_free_document_has_nothing_to_share() {
        assert_eq!(
            paid_shares(&money(&[500, -500]), Money::ZERO),
            money(&[0, 0])
        );
        assert!(paid_shares(&[], Money::ZERO).is_empty());
    }

    proptest! {
        #[test]
        fn shares_always_add_up(
            parts in prop::collection::vec(-1_000_000i64..100_000_000, 1..12),
            fraction in 0.0f64..=1.0,
        ) {
            let total: i64 = parts.iter().sum();
            prop_assume!(total > 0);
            let paid = Money::from_minor((total as f64 * fraction) as i64);
            let shares = paid_shares(&money(&parts), paid);
            prop_assert_eq!(shares.iter().map(|s| s.minor()).sum::<i64>(), paid.minor());
            prop_assert_eq!(paid_shares(&money(&parts), Money::from_minor(total)), money(&parts));
            // Never more than a cent from the exact proportion.
            for (share, part) in shares.iter().zip(&parts) {
                let exact = *part as f64 * paid.minor() as f64 / total as f64;
                prop_assert!((share.minor() as f64 - exact).abs() <= 1.001);
            }
        }
    }
}
