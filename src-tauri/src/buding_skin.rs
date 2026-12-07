use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet},
    io::{Cursor, Read, Write},
};
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

pub(crate) const ARCHIVE_LIMIT: usize = 6 * 1024 * 1024;
const LAYER_LIMIT: usize = 3 * 1024 * 1024;
const TOTAL_LIMIT: usize = 8 * 1024 * 1024;
const MANIFEST_LIMIT: usize = 32 * 1024;
pub const MCP_BODY_LIMIT: usize = ARCHIVE_LIMIT * 4 / 3 + 64 * 1024;
const LAYERS: [&str; 4] = ["torso", "leftArm", "rightArm", "tail"];
const EXTRAS: [&str; 15] = [
    "happy",
    "angry",
    "sleep",
    "scruff",
    "feed",
    "groom",
    "groomWipe",
    "stretch",
    "stretchReach",
    "yawn",
    "sleepTuck",
    "sleepLower",
    "sleepSettle",
    "leftRest",
    "rightRest",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkinPack {
    pub manifest: Value,
    pub files: BTreeMap<String, String>,
}

#[derive(Deserialize)]
struct Point {
    x: f64,
    y: f64,
}

impl Point {
    fn in_range(&self, min: f64, max: f64) -> bool {
        in_range(self.x, min, max) && in_range(self.y, min, max)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Canvas {
    width: f64,
    height: f64,
    center_x: f64,
    foot_y: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Head {
    center: Point,
    ear_top_y: f64,
    head_width: f64,
    headphones_y: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Eye {
    ellipse: [f64; 4],
    travel: [f64; 2],
    lid_color: String,
    iris: [String; 2],
    tilt: Option<f64>,
}

#[derive(Deserialize)]
struct ArmRow {
    y: f64,
    left: f64,
    right: f64,
    radius: f64,
}

#[derive(Deserialize)]
struct Arm {
    shoulder: Point,
    rest: Point,
    width: f64,
    #[serde(rename = "mirror")]
    _mirror: Option<bool>,
    profile: Vec<ArmRow>,
}

impl Arm {
    fn valid(&self, extent: f64) -> bool {
        self.shoulder.in_range(0.0, extent)
            && self.rest.in_range(0.0, extent)
            && in_range(self.width, 0.2, 3.0)
            && (3..=32).contains(&self.profile.len())
            && self.profile.windows(2).all(|w| w[0].y < w[1].y)
            && self.profile.iter().all(|r| {
                in_range(r.y, 0.0, 1.0)
                    && in_range(r.left, 0.0, 1.0)
                    && in_range(r.right, r.left + 0.001, 1.0)
                    && in_range(r.radius, 1.0, extent / 5.0)
            })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Arms {
    left: Arm,
    right: Arm,
    shoulder_blend: f64,
    desk_spread: [f64; 2],
    gamepad_spread: f64,
    lean_bias: f64,
    wide_lean_bias: f64,
    lean_angle: f64,
    tablet_y_offset: f64,
    outward_elbow_travel: Option<f64>,
    typing_span: Option<f64>,
    wide_mouse: Option<Point>,
    wide_tablet: Option<Point>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Tail {
    root: Point,
    joints: Vec<[f64; 3]>,
    shaft_end_y: f64,
    front_threshold: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    schema_version: u32,
    id: String,
    name: String,
    canvas: Canvas,
    head: Head,
    eyes: [Eye; 2],
    arms: Arms,
    tail: Tail,
    layers: BTreeMap<String, String>,
    #[serde(default)]
    extras: BTreeMap<String, String>,
    preview: Option<String>,
    source_sha256: Option<String>,
}

fn in_range(value: f64, min: f64, max: f64) -> bool {
    (min..=max).contains(&value)
}

fn hex_color(s: &str) -> bool {
    s.len() == 7 && s.starts_with('#') && s.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
}

fn path_allowed(path: &str, folder: &str) -> bool {
    let Some((stem, ext)) = path.strip_prefix(folder).and_then(|p| p.rsplit_once('.')) else {
        return false;
    };
    matches!(ext, "png" | "webp")
        && (1..=40).contains(&stem.len())
        && stem
            .bytes()
            .next()
            .is_some_and(|ch| ch.is_ascii_lowercase())
        && stem
            .bytes()
            .all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit() || matches!(ch, b'_' | b'-'))
}

fn manifest_paths(value: &Value) -> Result<BTreeSet<String>, String> {
    let has_null = |object: &Value, keys: &[&str]| {
        keys.iter()
            .any(|key| object.get(*key).is_some_and(Value::is_null))
    };
    let arms = &value["arms"];
    if has_null(value, &["extras", "preview", "sourceSha256"])
        || has_null(
            arms,
            &[
                "outwardElbowTravel",
                "wideMouse",
                "wideTablet",
                "typingSpan",
            ],
        )
        || has_null(&arms["left"], &["mirror"])
        || has_null(&arms["right"], &["mirror"])
        || value["eyes"]
            .as_array()
            .is_some_and(|eyes| eyes.iter().any(|eye| has_null(eye, &["tilt"])))
    {
        return Err("Omit optional manifest fields without a value".into());
    }
    let m: Manifest =
        serde_json::from_value(value.clone()).map_err(|e| format!("Invalid manifest: {e}"))?;
    if m.schema_version != 2
        || !valid_skin_id(&m.id)
        || m.name.trim().is_empty()
        || m.name.chars().count() > 40
    {
        return Err("Invalid BudingCat v2 identity".into());
    }
    let c = m.canvas;
    let extent = c.width.max(c.height);
    if !in_range(c.width, 64.0, 2048.0)
        || !in_range(c.height, 64.0, 2048.0)
        || !in_range(c.center_x, 0.0, c.width)
        || !in_range(c.foot_y, 0.0, c.height)
        || !m.head.center.in_range(0.0, extent)
        || !in_range(m.head.ear_top_y, 0.0, c.foot_y)
        || !in_range(m.head.head_width, 12.0, c.width)
        || !in_range(m.head.headphones_y, 0.0, c.height)
    {
        return Err("Invalid canvas or head reference".into());
    }
    if !m.eyes.iter().all(|eye| {
        let [x, y, rx, ry] = eye.ellipse;
        in_range(x, 0.0, c.width)
            && in_range(y, 0.0, c.height)
            && [rx, ry].iter().all(|&v| in_range(v, 0.5, extent / 4.0))
            && eye.travel.iter().all(|&v| in_range(v, 0.0, extent / 8.0))
            && eye
                .tilt
                .is_none_or(|v| in_range(v, -std::f64::consts::PI, std::f64::consts::PI))
            && hex_color(&eye.lid_color)
            && eye.iris.iter().all(|s| hex_color(s))
    }) {
        return Err("Invalid eye ellipses or paint".into());
    }
    let a = m.arms;
    if !a.left.valid(extent)
        || !a.right.valid(extent)
        || !in_range(a.shoulder_blend, 0.0, 80.0)
        || !a.desk_spread.iter().all(|&v| in_range(v, 0.0, 80.0))
        || !in_range(a.gamepad_spread, 0.0, 80.0)
        || ![a.lean_bias, a.wide_lean_bias]
            .iter()
            .all(|&v| in_range(v, 0.0, extent / 3.0))
        || !in_range(a.lean_angle, 0.0, 0.25)
        || !in_range(a.tablet_y_offset, -80.0, 80.0)
        || !a
            .outward_elbow_travel
            .is_none_or(|v| in_range(v, -1.0, 1.0))
        || !a.typing_span.is_none_or(|v| in_range(v, 32.0, 512.0))
        || ![a.wide_mouse, a.wide_tablet]
            .iter()
            .flatten()
            .all(|v| v.in_range(-80.0, 80.0))
    {
        return Err("Invalid arm rig".into());
    }
    let t = m.tail;
    if !t.root.in_range(0.0, extent)
        || !in_range(t.front_threshold, 0.0, 1.0)
        || !(3..=40).contains(&t.joints.len())
        || !t.joints.windows(2).all(|w| w[0][0] < w[1][0])
        || !t.joints.iter().all(|&[y, left, right]| {
            in_range(y, 0.0, c.height)
                && in_range(left, 0.0, c.width)
                && in_range(right, left + 0.001, c.width)
        })
        || t.shaft_end_y <= t.joints[0][0]
        || t.shaft_end_y >= t.joints[t.joints.len() - 1][0]
    {
        return Err("Invalid tail rig".into());
    }

    let mut paths: BTreeSet<_> = m.layers.values().cloned().collect();
    if m.layers.len() != LAYERS.len()
        || !LAYERS.iter().all(|key| m.layers.contains_key(*key))
        || paths.len() != LAYERS.len()
        || !paths.iter().all(|p| path_allowed(p, "layers/"))
        || !m
            .extras
            .iter()
            .all(|(key, p)| EXTRAS.contains(&key.as_str()) && path_allowed(p, "extras/"))
        || m.preview
            .as_ref()
            .is_some_and(|p| !matches!(p.as_str(), "preview.png" | "preview.webp"))
        || m.source_sha256.is_some_and(|s| {
            s.len() != 64
                || !s
                    .bytes()
                    .all(|ch| ch.is_ascii_digit() || matches!(ch, b'a'..=b'f'))
        })
    {
        return Err("Invalid BudingCat layer filenames".into());
    }
    paths.extend(m.extras.into_values());
    paths.extend(m.preview);
    Ok(paths)
}

impl SkinPack {
    pub fn metadata(&self) -> (&str, &str) {
        (
            self.manifest["id"].as_str().unwrap_or_default(),
            self.manifest["name"].as_str().unwrap_or_default(),
        )
    }

    pub fn validate(&self) -> Result<(), String> {
        if serde_json::to_vec(&self.manifest)
            .map_err(|e| e.to_string())?
            .len()
            > MANIFEST_LIMIT
        {
            return Err("Manifest is too large".into());
        }
        if !manifest_paths(&self.manifest)?.eq(&self.files.keys().cloned().collect()) {
            return Err("Archive contents do not match the manifest".into());
        }
        let mut total = 0;
        for (path, encoded) in &self.files {
            let bytes = decode_base64(encoded, LAYER_LIMIT)?;
            total += bytes.len();
            if total > TOTAL_LIMIT {
                return Err("Skin layers are too large".into());
            }
            let format = if path.ends_with(".png") {
                image::ImageFormat::Png
            } else {
                image::ImageFormat::WebP
            };
            validate_texture(&bytes, format)
                .map_err(|e| format!("Invalid texture {path}: {e}"))?;
        }
        Ok(())
    }

    pub fn read(archive: &str) -> Result<Self, String> {
        let bytes = decode_base64(archive, ARCHIVE_LIMIT)?;
        let mut zip = ZipArchive::new(Cursor::new(bytes))
            .map_err(|e| format!("Invalid .budingcat ZIP: {e}"))?;
        if zip.len() > 24 {
            return Err("Too many files in the skin archive".into());
        }
        let mut manifest = None;
        let mut files = BTreeMap::new();
        let mut seen = BTreeSet::new();
        let mut total = 0usize;
        for index in 0..zip.len() {
            let entry = zip.by_index(index).map_err(|e| e.to_string())?;
            let name = entry.name().to_owned();
            if !seen.insert(name.clone()) {
                return Err(format!("Duplicate archive path {name}"));
            }
            if entry.is_dir() && matches!(name.as_str(), "layers/" | "extras/") && entry.size() == 0
            {
                continue;
            }
            if entry.is_symlink()
                || !(matches!(
                    name.as_str(),
                    "manifest.json" | "preview.png" | "preview.webp"
                ) || path_allowed(&name, "layers/")
                    || path_allowed(&name, "extras/"))
            {
                return Err(format!("Unexpected archive path {name}"));
            }
            let limit = if name == "manifest.json" {
                MANIFEST_LIMIT
            } else {
                LAYER_LIMIT
            };
            if entry.size() > limit as u64 {
                return Err(format!("Archive file {name} is too large"));
            }
            let mut data = Vec::new();
            entry
                .take((limit + 1) as u64)
                .read_to_end(&mut data)
                .map_err(|e| e.to_string())?;
            total += data.len();
            if data.len() > limit || total > TOTAL_LIMIT {
                return Err("Expanded archive is too large".into());
            }
            if name == "manifest.json" {
                manifest = Some(
                    serde_json::from_slice(&data)
                        .map_err(|e| format!("Invalid manifest JSON: {e}"))?,
                );
            } else {
                files.insert(name, STANDARD.encode(data));
            }
        }
        let pack = Self {
            manifest: manifest.ok_or("Missing manifest.json")?,
            files,
        };
        pack.validate()?;
        Ok(pack)
    }

    pub fn export(&self) -> Result<String, String> {
        self.validate()?;
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        let mut entry = |name: &str, bytes: &[u8]| -> Result<(), String> {
            zip.start_file(
                name,
                SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated),
            )
            .map_err(|e| e.to_string())?;
            zip.write_all(bytes).map_err(|e| e.to_string())
        };
        entry(
            "manifest.json",
            &serde_json::to_vec_pretty(&self.manifest).map_err(|e| e.to_string())?,
        )?;
        for (path, encoded) in &self.files {
            entry(path, &decode_base64(encoded, LAYER_LIMIT)?)?;
        }
        let bytes = zip.finish().map_err(|e| e.to_string())?.into_inner();
        if bytes.len() > ARCHIVE_LIMIT {
            return Err("Skin exceeds the ZIP size limit".into());
        }
        Ok(STANDARD.encode(bytes))
    }
}

fn decode_base64(encoded: &str, limit: usize) -> Result<Vec<u8>, String> {
    if encoded.len() > limit.div_ceil(3) * 4 {
        return Err("Skin data is too large".into());
    }
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|_| "Invalid base64 skin data")?;
    if bytes.len() > limit {
        return Err("Skin data is too large".into());
    }
    Ok(bytes)
}

pub fn save_download(directory: &std::path::Path, archive: &str) -> Result<String, String> {
    let pack = SkinPack::read(archive)?;
    let (id, _) = pack.metadata();
    let bytes = decode_base64(archive, ARCHIVE_LIMIT)?;
    save_unique_download(directory, id, "budingcat", &bytes)
}

fn valid_skin_id(id: &str) -> bool {
    id.len() <= 36
        && !id.ends_with('-')
        && id.bytes().next().is_some_and(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit())
        && id.bytes().all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit() || matches!(ch, b'_' | b'-'))
}

fn validate_texture(bytes: &[u8], format: image::ImageFormat) -> image::ImageResult<()> {
    let mut reader = image::ImageReader::with_format(Cursor::new(bytes), format);
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(4096);
    limits.max_image_height = Some(4096);
    limits.max_alloc = Some(65 * 1024 * 1024);
    reader.limits(limits);
    reader.decode().map(|_| ())
}

fn layer_download(id: &str, layer: &str, png: &str) -> Result<(String, Vec<u8>), String> {
    if !valid_skin_id(id) {
        return Err("Invalid BudingCat skin ID".into());
    }
    let suffix = match layer {
        "torso" => "torso",
        "leftArm" => "left-arm",
        "rightArm" => "right-arm",
        "tail" => "tail",
        _ => return Err("Unknown BudingCat core layer".into()),
    };
    let bytes = decode_base64(png, LAYER_LIMIT)?;
    validate_texture(&bytes, image::ImageFormat::Png).map_err(|e| format!("Invalid layer PNG: {e}"))?;
    Ok((format!("{id}-{suffix}"), bytes))
}

pub fn save_layer_png(directory: &std::path::Path, id: &str, layer: &str, png: &str) -> Result<String, String> {
    let (stem, bytes) = layer_download(id, layer, png)?;
    save_unique_download(directory, &stem, "png", &bytes)
}

fn save_unique_download(directory: &std::path::Path, stem: &str, extension: &str, bytes: &[u8]) -> Result<String, String> {
    std::fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    for index in 0..1000 {
        let name = if index == 0 { format!("{stem}.{extension}") } else { format!("{stem}-{index}.{extension}") };
        let path = directory.join(name);
        let mut file = match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error.to_string()),
        };
        if let Err(error) = file.write_all(bytes).and_then(|_| file.sync_all()) {
            drop(file);
            let _ = std::fs::remove_file(&path);
            return Err(error.to_string());
        }
        return Ok(path.to_string_lossy().into_owned());
    }
    Err("Too many files with the same skin name in Downloads".into())
}

type EmbeddedSkins = &'static [(&'static str, &'static [(&'static str, &'static [u8])])];
const OFFICIAL: EmbeddedSkins = include!(concat!(env!("OUT_DIR"), "/buding_skins.rs"));

pub fn embedded_pack(id: &str) -> Result<Option<SkinPack>, String> {
    let Some((_, files)) = OFFICIAL.iter().find(|(cat, _)| *cat == id) else {
        return Ok(None);
    };
    let Some((_, manifest)) = files.iter().find(|(path, _)| *path == "manifest.json") else {
        return Err("Bundled skin is missing its manifest".into());
    };
    let manifest = serde_json::from_slice(manifest).map_err(|e| e.to_string())?;
    let files = files
        .iter()
        .filter(|(path, _)| *path != "manifest.json")
        .map(|(path, bytes)| (path.to_string(), STANDARD.encode(bytes)))
        .collect();
    Ok(Some(SkinPack { manifest, files }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workshop_layer_download_accepts_only_named_core_layers_and_valid_png() {
        let image = include_bytes!("../icons/32x32.png");
        let png = STANDARD.encode(image);
        for (layer, stem) in [("torso", "cat-torso"), ("leftArm", "cat-left-arm"), ("rightArm", "cat-right-arm"), ("tail", "cat-tail")] {
            assert_eq!(layer_download("cat", layer, &png).unwrap(), (stem.into(), image.to_vec()));
        }
        assert!(layer_download("../cat", "torso", &png).is_err());
        assert!(layer_download("cat", "extras", &png).is_err());
        assert!(layer_download("cat", "tail", &STANDARD.encode(b"not a PNG")).is_err());
    }

    #[test]
    fn official_packs_roundtrip_through_standard_zip() {
        for id in ["buding", "danjuan", "danzai"] {
            let pack = embedded_pack(id).unwrap().unwrap();
            let archive = pack.export().unwrap();
            assert!(STANDARD
                .decode(&archive)
                .unwrap()
                .starts_with(b"PK\x03\x04"));
            let decoded = SkinPack::read(&archive).unwrap();
            assert_eq!(decoded.manifest, pack.manifest);
            assert_eq!(decoded.files, pack.files);
        }
    }

    #[test]
    fn custom_pack_catalog_json_roundtrips_with_legacy_entries() {
        let mut pack = embedded_pack("danjuan").unwrap().unwrap();
        pack.manifest["id"] = "qa-rig".into();
        let mut cat = crate::cats::CatSkinConfig {
            id: "qa-rig".into(),
            name: "QA".into(),
            fur_color: "#ffffff".into(),
            skin_pack: Some(pack),
            ..Default::default()
        };
        crate::cats::sanitize_and_validate_cat(&mut cat).unwrap();
        let legacy = serde_json::json!({
            "id": "image-aaaaaaaaaaaaaaaaaaaaaaaa",
            "name": "Old single image",
            "furColor": "#fff",
            "image": {
                "version": 1,
                "png": "AA==",
                "anchors": {
                    "leftEye": {"x": 0.34, "y": 0.31}, "rightEye": {"x": 0.58, "y": 0.31},
                    "leftShoulder": {"x": 0.3, "y": 0.57}, "rightShoulder": {"x": 0.62, "y": 0.57},
                    "leftPaw": {"x": 0.37, "y": 0.93}, "rightPaw": {"x": 0.46, "y": 0.93},
                    "tailRoot": {"x": 0.72, "y": 0.81}
                }
            }
        });
        let entries = serde_json::json!([cat, legacy]);
        let list: Vec<crate::cats::CatSkinConfig> = serde_json::from_value(entries).unwrap();
        assert_eq!(list[0].skin_pack.as_ref().unwrap().metadata().0, "qa-rig");
        assert!(list[1].skin_pack.is_none());
        assert_eq!(serde_json::to_value(&list[1].image).unwrap()["version"], 1);
    }

    #[test]
    fn rejects_invalid_manifest_and_unlisted_layers() {
        let mut pack = embedded_pack("buding").unwrap().unwrap();
        pack.manifest["schemaVersion"] = 1.into();
        assert!(pack.validate().is_err());
        pack.manifest["schemaVersion"] = 2.into();
        pack.manifest["arms"]["wideMouse"] = Value::Null;
        assert!(pack.validate().is_err());
        pack.manifest["arms"]
            .as_object_mut()
            .unwrap()
            .remove("wideMouse");
        pack.files.insert("extra.webp".into(), String::new());
        assert!(pack.validate().is_err());
    }

    #[test]
    fn rejects_invalid_zip_or_wrong_image_encoding() {
        assert!(SkinPack::read(&STANDARD.encode(b"invalid ZIP")).is_err());
        let mut pack = embedded_pack("buding").unwrap().unwrap();
        let torso = pack.manifest["layers"]["torso"]
            .as_str()
            .unwrap()
            .to_owned();
        pack.files.insert(torso, STANDARD.encode(b"invalid image"));
        assert!(pack.validate().is_err());
    }
}
