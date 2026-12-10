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
                std::os::windows::fs::symlink_dir(e["target"].as_str().unwrap(), &path).unwrap();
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
