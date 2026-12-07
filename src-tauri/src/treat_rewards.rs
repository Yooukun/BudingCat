use serde::{Deserialize, Serialize};
use std::hash::{BuildHasher, RandomState};

pub const GOAL: u32 = 500;
pub const FLAVORS: [&str; 5] = ["chicken", "tuna", "salmon", "bonito", "lobster"];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Inventory {
    pub chicken: u32,
    pub tuna: u32,
    pub salmon: u32,
    pub bonito: u32,
    pub lobster: u32,
}

impl Default for Inventory {
    fn default() -> Self {
        Self {
            chicken: 1,
            tuna: 0,
            salmon: 0,
            bonito: 0,
            lobster: 0,
        }
    }
}

impl Inventory {
    fn slot_mut(&mut self, flavor: &str) -> &mut u32 {
        match flavor {
            "chicken" => &mut self.chicken,
            "salmon" => &mut self.salmon,
            "bonito" => &mut self.bonito,
            "lobster" => &mut self.lobster,
            _ => &mut self.tuna,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TreatLedger {
    pub typing_char_progress: u32,
    pub typing_char_total: u64,
    pub treat_inventory: Inventory,
    pub treat_fed_total: u32,
}

impl Default for TreatLedger {
    fn default() -> Self {
        Self {
            typing_char_progress: 0,
            typing_char_total: 0,
            treat_inventory: Inventory::default(),
            treat_fed_total: 0,
        }
    }
}

impl TreatLedger {
    pub fn add_chars(
        &mut self,
        count: u32,
        mut choose: impl FnMut() -> &'static str,
    ) -> Vec<&'static str> {
        self.typing_char_total = self.typing_char_total.saturating_add(u64::from(count));
        let progress = u64::from(self.typing_char_progress) + u64::from(count);
        self.typing_char_progress = (progress % u64::from(GOAL)) as u32;
        (0..(progress / u64::from(GOAL)))
            .map(|_| {
                let flavor = choose();
                let slot = self.treat_inventory.slot_mut(flavor);
                *slot = slot.saturating_add(1);
                flavor
            })
            .collect()
    }

    pub fn consume(&mut self, requested: Option<&str>, preferred: &str) -> Option<String> {
        let flavor = match requested {
            Some(flavor) if *self.treat_inventory.slot_mut(flavor) > 0 => flavor,
            Some(_) => return None,
            None if *self.treat_inventory.slot_mut(preferred) > 0 => preferred,
            None => FLAVORS
                .into_iter()
                .find(|flavor| *self.treat_inventory.slot_mut(flavor) > 0)?,
        };
        *self.treat_inventory.slot_mut(flavor) -= 1;
        self.treat_fed_total = self.treat_fed_total.saturating_add(1);
        Some(flavor.to_owned())
    }
}

pub fn random_flavor() -> &'static str {
    FLAVORS[(RandomState::new().hash_one(0_u8) % FLAVORS.len() as u64) as usize]
}

pub fn counts_as_typing(vk: u32, repeat: bool, private: bool, pressed: &[bool; 512]) -> bool {
    !repeat
        && !private
        && ![0x11, 0x12, 0x5b, 0x5c, 0xa2, 0xa3, 0xa4, 0xa5]
            .into_iter()
            .any(|key| pressed[key])
        && matches!(vk, 0x20 | 0x30..=0x39 | 0x41..=0x5a | 0x60..=0x6b | 0x6d..=0x6f | 0xba..=0xc0 | 0xdb..=0xdf | 0xe2)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn character_gate_excludes_repeats_private_input_shortcuts_and_non_text_keys() {
        let mut pressed = [false; 512];
        assert!(counts_as_typing(0x41, false, false, &pressed));
        assert!(!counts_as_typing(0x41, true, false, &pressed));
        assert!(!counts_as_typing(0x41, false, true, &pressed));
        assert!(!counts_as_typing(0x08, false, false, &pressed));
        pressed[0xa0] = true;
        assert!(counts_as_typing(0xba, false, false, &pressed));
        pressed[0x5b] = true;
        assert!(!counts_as_typing(0x41, false, false, &pressed));
    }

    #[test]
    fn awards_preserve_remainder_and_consumption_cannot_overdraw() {
        let mut ledger = TreatLedger::default();
        assert!(ledger.add_chars(499, || "tuna").is_empty());
        assert_eq!(ledger.add_chars(504, || "bonito"), ["bonito", "bonito"]);
        assert_eq!(ledger.typing_char_progress, 3);
        assert_eq!(ledger.typing_char_total, 1003);
        assert_eq!(ledger.consume(Some("salmon"), "tuna"), None);
        assert_eq!(ledger.consume(None, "tuna").as_deref(), Some("chicken"));
        assert_eq!(
            ledger.consume(Some("bonito"), "tuna").as_deref(),
            Some("bonito")
        );
        assert_eq!(ledger.consume(None, "bonito").as_deref(), Some("bonito"));
        assert_eq!(ledger.consume(None, "bonito"), None);
        assert_eq!(ledger.treat_fed_total, 3);
    }
}
