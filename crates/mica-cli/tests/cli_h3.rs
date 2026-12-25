//! Batch H3 CLI/API integration tests: show, delete, list filters and multi-tag parity.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use common::{TestServer, dir_str, mica_with_env, run, stderr, stdout, write_file};
use serde_json::Value;
use tempfile::TempDir;

fn fixture(root: &std::path::Path) {
    write_file(
        root,
        "alpha.md",
        "---\ntags: [alpha, beta]\n---\n\n# Alpha\n\nAlpha body.\n",
    );
    write_file(
        root,
        "beta.md",
        "---\ntags: [alpha]\n---\n\n# Beta\n\nBeta body.\n",
    );
    write_file(
        root,
        "nested/delta.md",
        "---\ntags: [alpha, beta]\n---\n\n# Delta\n\nDelta body.\n",
    );
    write_file(
        root,
        "nested/gamma.md",
        "---\ntags: [alpha, beta]\n---\n\n# Gamma\n\nGamma body.\n",
    );
}

fn ids(value: &Value) -> Vec<&str> {
    value
        .as_array()
        .unwrap()
        .iter()
        .map(|note| note["id"].as_str().unwrap())
        .collect()
}

#[test]
fn local_show_matches_api_shape_and_delete_moves_to_trash() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    fixture(root);

    let human = run(&["show", "alpha.md", dir_str(&dir)]);
    let text = stdout(&human);
    assert!(text.contains("# Alpha"), "{text}");
    assert!(text.contains("Alpha body."), "{text}");

    let local_json: Value = serde_json::from_str(&stdout(&run(&[
        "show",
        "alpha.md",
        dir_str(&dir),
        "--json",
    ])))
    .unwrap();
    let server = TestServer::start(root);
    let api_json = server.json("/api/note/alpha.md");
    assert_eq!(local_json, api_json);
    assert_eq!(local_json["id"], "alpha.md");
    assert_eq!(local_json["path"], "alpha.md");
    assert_eq!(local_json["favorite"], false);

    let deleted: Value = serde_json::from_str(&stdout(&run(&[
        "delete",
        "beta.md",
        dir_str(&dir),
        "--json",
    ])))
    .unwrap();
    assert_eq!(deleted["entry"]["original_path"], "beta.md");
    assert!(!root.join("beta.md").exists());
    let trash: Value =
        serde_json::from_str(&stdout(&run(&["trash", "list", dir_str(&dir), "--json"]))).unwrap();
    assert!(
        trash
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["id"] == deleted["entry"]["id"])
    );
}

#[test]
fn local_list_supports_multi_tag_path_prefix_and_offset() {
    let dir = TempDir::new().unwrap();
    fixture(dir.path());

    let both = run(&[
        "list",
        "--tag",
        "alpha",
        "--tag",
        "beta",
        dir_str(&dir),
        "--json",
    ]);
    assert_eq!(
        ids(&serde_json::from_str::<Value>(&stdout(&both)).unwrap()),
        vec!["alpha.md", "nested/delta.md", "nested/gamma.md"]
    );
    let comma = run(&["list", "--tag", "alpha,beta", dir_str(&dir), "--json"]);
    assert_eq!(
        ids(&serde_json::from_str::<Value>(&stdout(&comma)).unwrap()),
        vec!["alpha.md", "nested/delta.md", "nested/gamma.md"]
    );
    let prefixed = run(&[
        "list",
        "--tag",
        "alpha",
        "--tag",
        "beta",
        "--path-prefix",
        "nested",
        "--offset",
        "1",
        "--limit",
        "1",
        dir_str(&dir),
        "--json",
    ]);
    assert_eq!(
        ids(&serde_json::from_str::<Value>(&stdout(&prefixed)).unwrap()),
        vec!["nested/gamma.md"]
    );
}

#[test]
fn remote_show_delete_and_list_preserve_all_parameters() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    fixture(root);
    let server = TestServer::start_with_env(root, &[("MICA_API_TOKEN", "tok")]);
    let url = format!("http://127.0.0.1:{}", server.port);
    let envs = [("MICA_API_TOKEN", "tok")];

    let shown = mica_with_env(&["--server", &url, "show", "alpha.md"], &envs);
    assert!(shown.status.success(), "{}", stderr(&shown));
    assert!(stdout(&shown).contains("Alpha body."));

    let shown_json = mica_with_env(&["--server", &url, "show", "alpha.md", "--json"], &envs);
    assert!(shown_json.status.success(), "{}", stderr(&shown_json));
    let detail: Value = serde_json::from_str(&stdout(&shown_json)).unwrap();
    assert_eq!(detail["id"], "alpha.md");
    assert!(detail["content_hash"].is_string());

    let listed = mica_with_env(
        &[
            "--server",
            &url,
            "list",
            "--tag",
            "alpha",
            "--tag",
            "beta",
            "--path-prefix",
            "nested",
            "--offset",
            "1",
            "--limit",
            "1",
            "--json",
        ],
        &envs,
    );
    assert!(listed.status.success(), "{}", stderr(&listed));
    let listed_json: Value = serde_json::from_str(&stdout(&listed)).unwrap();
    assert_eq!(ids(&listed_json), vec!["nested/gamma.md"]);

    let deleted = mica_with_env(
        &["--server", &url, "delete", "nested/delta.md", "--json"],
        &envs,
    );
    assert!(deleted.status.success(), "{}", stderr(&deleted));
    let report: Value = serde_json::from_str(&stdout(&deleted)).unwrap();
    assert_eq!(report["entry"]["original_path"], "nested/delta.md");
    assert!(!root.join("nested/delta.md").exists());
}

#[test]
fn api_notes_supports_repeated_and_comma_separated_tags() {
    let dir = TempDir::new().unwrap();
    fixture(dir.path());
    let server = TestServer::start(dir.path());

    let repeated = server.json("/api/notes?tag=alpha&tag=beta");
    assert_eq!(
        ids(&repeated),
        vec!["alpha.md", "nested/delta.md", "nested/gamma.md"]
    );
    let comma = server.json("/api/notes?tag=alpha,beta");
    assert_eq!(
        ids(&comma),
        vec!["alpha.md", "nested/delta.md", "nested/gamma.md"]
    );
    let plural = server.json("/api/notes?tags=alpha,beta");
    assert_eq!(
        ids(&plural),
        vec!["alpha.md", "nested/delta.md", "nested/gamma.md"]
    );
    let missing = server.json("/api/notes?tag=alpha&tag=missing");
    assert!(missing.as_array().unwrap().is_empty());
}
