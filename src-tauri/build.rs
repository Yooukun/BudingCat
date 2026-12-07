use std::{fmt::Write, path::PathBuf};

fn embed_official_skins() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../src/assets/skins");
    println!("cargo:rerun-if-changed={}", root.display());
    let mut output = String::from("&[\n");
    for id in ["buding", "danjuan", "danzai"] {
        let directory = root.join(id);
        let mut files = Vec::new();
        for group in ["", "layers", "extras"] {
            let path = directory.join(group);
            if !path.exists() {
                continue;
            }
            for entry in path.read_dir().expect("Read bundled skin directory") {
                let file = entry.expect("Read bundled skin entry").path();
                if file.is_file() {
                    files.push(file);
                }
            }
        }
        files.sort();
        writeln!(output, "({id:?}, &[").unwrap();
        for file in files {
            let relative = file
                .strip_prefix(&directory)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            writeln!(
                output,
                "({relative:?}, include_bytes!({:?})),",
                file.to_string_lossy()
            )
            .unwrap();
        }
        output.push_str("]),\n");
    }
    output.push(']');
    let target = PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("buding_skins.rs");
    std::fs::write(target, output).expect("Generate bundled skins");
}

fn main() {
    embed_official_skins();
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=native/trackpad.c");
        println!("cargo:rerun-if-changed=native/modifier_mapping.c");
        cc::Build::new()
            .file("native/modifier_mapping.c")
            .file("native/trackpad.c")
            .compile("budingcat_trackpad");
        println!("cargo:rustc-link-lib=framework=CoreFoundation");
    }
    tauri_build::build()
}
