use serde::{Deserialize, Serialize};
use std::{fs, io::Read, path::Path, sync::OnceLock};

const MANIFEST_LIMIT: usize = 8 * 1024;
const MAX_PACKS: usize = 128;

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeskSkinManifest {
    schema_version: u8,
    pub device: String,
    pub id: String,
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    name_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    layouts: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    base: Option<String>,
}

fn builtins() -> &'static [DeskSkinManifest] {
    static BUILTINS: OnceLock<Vec<DeskSkinManifest>> = OnceLock::new();
    BUILTINS.get_or_init(|| {
        serde_json::from_str(include_str!("../../src/deskSkinBuiltins.json"))
            .expect("Bundled desk skin manifests")
    })
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 40
        && id
            .bytes()
            .next()
            .is_some_and(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn validate_manifest(bytes: &[u8], folder: &str) -> Option<DeskSkinManifest> {
    let mut manifest: DeskSkinManifest = serde_json::from_slice(bytes).ok()?;
    if manifest.schema_version != 1
        || manifest.id != folder
        || !valid_id(&manifest.id)
        || manifest.name.trim().is_empty()
        || manifest.name.chars().count() > 60
        || manifest.name.chars().any(char::is_control)
        || manifest.name_key.is_some()
        || manifest.layouts.is_some()
        || builtins()
            .iter()
            .any(|skin| skin.device == manifest.device && skin.id == manifest.id)
    {
        return None;
    }
    let base = builtins()
        .iter()
        .find(|skin| skin.device == manifest.device && Some(&skin.id) == manifest.base.as_ref())?;
    manifest.name = manifest.name.trim().to_string();
    manifest.layouts = base.layouts.clone();
    Some(manifest)
}

pub fn scan(root: &Path) -> Vec<DeskSkinManifest> {
    if !fs::symlink_metadata(root).is_ok_and(|meta| meta.is_dir()) {
        return Vec::new();
    }
    let Ok(entries) = fs::read_dir(root) else {
        return Vec::new();
    };
    let mut skins = Vec::new();
    for entry in entries.take(MAX_PACKS).flatten() {
        let folder = entry.file_name();
        let Some(folder) = folder.to_str().filter(|id| valid_id(id)) else {
            continue;
        };
        if !entry.file_type().is_ok_and(|ty| ty.is_dir()) {
            continue;
        }
        let path = entry.path().join("manifest.json");
        if !fs::symlink_metadata(&path)
            .is_ok_and(|meta| meta.is_file() && meta.len() <= MANIFEST_LIMIT as u64)
        {
            continue;
        }
        let Ok(file) = fs::File::open(path) else {
            continue;
        };
        let mut bytes = Vec::new();
        if file
            .take((MANIFEST_LIMIT + 1) as u64)
            .read_to_end(&mut bytes)
            .is_ok()
            && bytes.len() <= MANIFEST_LIMIT
        {
            if let Some(pack) = validate_manifest(&bytes, folder) {
                skins.push(pack)
            }
        }
    }
    skins.sort_by(|a, b| a.id.cmp(&b.id));
    skins
}

pub fn external() -> &'static [DeskSkinManifest] {
    static EXTERNAL: OnceLock<Vec<DeskSkinManifest>> = OnceLock::new();
    EXTERNAL.get_or_init(|| scan(&crate::config::app_data_dir().join("desk-skins")))
}

pub fn resolve(device: &str, id: &str, layout: &str) -> Option<&'static DeskSkinManifest> {
    builtins().iter().chain(external()).find(|skin| {
        skin.device == device
            && skin.id == id
            && skin
                .layouts
                .as_ref()
                .is_none_or(|choices| choices.iter().any(|value| value == layout))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scans_only_valid_small_declarative_packs() {
        let root =
            std::env::temp_dir().join(format!("budingcat-desk-skin-test-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        assert!(scan(&root.join("missing")).is_empty());
        let fixtures = [
            ("my-board", br#"{"schemaVersion":1,"device":"keyboard","id":"my-board","name":"Field Keys","base":"camp"}"#.as_slice()),
            ("unknown-base", br#"{"schemaVersion":1,"device":"keyboard","id":"unknown-base","name":"Unknown","base":"pro-x2"}"#),
            ("classic", br#"{"schemaVersion":1,"device":"mouse","id":"classic","name":"Overrides","base":"pro-x2"}"#),
            ("broken", br#"{"device":"tablet","id":"broken","name":"Broken","asset":"../../pet"}"#),
        ];
        for (folder, bytes) in fixtures {
            fs::create_dir_all(root.join(folder)).unwrap();
            fs::write(root.join(folder).join("manifest.json"), bytes).unwrap();
        }
        let accepted = scan(&root);
        assert_eq!(accepted.len(), 1);
        assert_eq!(accepted[0].id, "my-board");
        assert_eq!(
            accepted[0].layouts,
            Some(vec!["65".into(), "98".into(), "108".into()])
        );
        fs::remove_dir_all(root).unwrap();
    }
}
