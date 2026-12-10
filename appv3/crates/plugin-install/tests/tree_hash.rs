//! The published test vectors of `agentd-plugin-tree-v1`: each input tree,
//! built on disk, must give the listed hash.

use appv3_plugin_install::tree::{tree_hash, Limits};
use serde_json::Value;
use std::path::Path;

fn build(root: &Path, entries: &[Value]) {
    std::fs::create_dir_all(root).unwrap();
    for e in entries {
        let path = root.join(e["path"].as_str().unwrap());
        match e["kind"].as_str().unwrap() {
            "dir" => std::fs::create_dir(&path).unwrap(),
            "file" => {
                std::fs::write(&path, e["content"].as_str().unwrap()).unwrap();
                #[cfg(unix)]
                if let Some(mode) = e["mode"].as_str() {
                    use std::os::unix::fs::PermissionsExt;
                    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(u32::from_str_radix(mode, 8).unwrap())).unwrap();
                }
            }
            "link" => {
                #[cfg(unix)]
                std::os::unix::fs::symlink(e["target"].as_str().unwrap(), &path).unwrap();
                #[cfg(windows)]
                {
                    // Windows links know what they point at: a folder or a file.
                    let target = e["target"].as_str().unwrap();
                    if path.parent().unwrap().join(target).is_dir() {
                        std::os::windows::fs::symlink_dir(target, &path).unwrap();
                    } else {
                        std::os::windows::fs::symlink_file(target, &path).unwrap();
                    }
                }
            }
            other => panic!("unknown kind {other}"),
        }
    }
}

#[test]
fn every_vector_gives_its_hash() {
    let text = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/tree-hash-vectors.json")).unwrap();
    let doc: Value = serde_json::from_str(&text).unwrap();
    let cases = doc["cases"].as_array().unwrap();
    assert!(cases.len() >= 7);
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let d = tempfile::tempdir().unwrap();
        let root = d.path().join("plugin");
        build(&root, case["entries"].as_array().unwrap());
        assert_eq!(tree_hash(&root, &Limits::default()).unwrap(), case["sha256"].as_str().unwrap(), "{name}");
    }
}

/// A link's line must read one way only: link `z` → `x y` and link `y z` → `x`
/// beside the same files once gave the same line, so two different folders
/// shared a fingerprint.
#[cfg(unix)]
#[test]
fn names_with_spaces_cannot_make_two_folders_hash_alike() {
    let d = tempfile::tempdir().unwrap();
    let make = |name: &str, link: &str, target: &str| {
        let root = d.path().join(name);
        std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join("x"), "1").unwrap();
        std::fs::write(root.join("x y"), "2").unwrap();
        std::os::unix::fs::symlink(target, root.join(link)).unwrap();
        tree_hash(&root, &Limits::default()).unwrap()
    };
    assert_ne!(make("a", "z", "x y"), make("b", "y z", "x"));
}
