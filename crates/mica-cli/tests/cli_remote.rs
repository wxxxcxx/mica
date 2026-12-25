//! Integration tests for the CLI remote forwarding layer and global `--server` flag.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use std::io::{Read, Write};
use std::net::TcpStream;
use std::process::{Command, Output};
use std::time::Duration;

use common::{TestServer, stderr, stdout, write_file};
use serde_json::Value;
use tempfile::TempDir;

fn mica_with_env(args: &[&str], envs: &[(&str, &str)]) -> Output {
    let mut command = Command::new(env!("CARGO_BIN_EXE_mica"));
    command
        .args(args)
        .env_remove("MICA_SERVER")
        .env_remove("MICA_API_TOKEN");
    for (key, value) in envs {
        command.env(key, value);
    }
    command.output().unwrap()
}

fn run_with_env(args: &[&str], envs: &[(&str, &str)]) -> Output {
    let output = mica_with_env(args, envs);
    assert!(
        output.status.success(),
        "command {args:?} failed: status={:?}\nstdout={}\nstderr={}",
        output.status.code(),
        stdout(&output),
        stderr(&output),
    );
    output
}

fn parse_json(output: &Output) -> Value {
    let text = stdout(output);
    serde_json::from_str(&text).unwrap_or_else(|err| panic!("invalid JSON ({err}): {text}"))
}

fn auth_get(port: u16, path: &str, token: &str) -> (u16, Value) {
    auth_request(port, "GET", path, token)
}

fn auth_request(port: u16, method: &str, path: &str, token: &str) -> (u16, Value) {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let request = format!(
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\n\
         Connection: close\r\nContent-Length: 0\r\n\r\n"
    );
    stream.write_all(request.as_bytes()).unwrap();
    let mut raw = Vec::new();
    stream.read_to_end(&mut raw).unwrap();
    let split = raw
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .unwrap();
    let head = String::from_utf8_lossy(&raw[..split]).into_owned();
    let status = head
        .split_whitespace()
        .nth(1)
        .and_then(|code| code.parse::<u16>().ok())
        .unwrap_or(0);
    let body = &raw[split + 4..];
    let bytes = if head
        .to_ascii_lowercase()
        .contains("transfer-encoding: chunked")
    {
        decode_chunked(body)
    } else {
        body.to_vec()
    };
    let value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (status, value)
}

fn decode_chunked(raw: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut rest = raw;
    while let Some(split) = rest.windows(2).position(|window| window == b"\r\n") {
        let size_line = String::from_utf8_lossy(&rest[..split]);
        let Ok(size) = usize::from_str_radix(size_line.trim(), 16) else {
            break;
        };
        if size == 0 {
            break;
        }
        let start = split + 2;
        if rest.len() < start + size {
            out.extend_from_slice(&rest[start..]);
            break;
        }
        out.extend_from_slice(&rest[start..start + size]);
        rest = &rest[start + size..];
        if rest.starts_with(b"\r\n") {
            rest = &rest[2..];
        }
    }
    out
}

fn has_path(value: &Value, path: &str) -> bool {
    value
        .as_array()
        .is_some_and(|items| items.iter().any(|item| item["path"].as_str() == Some(path)))
}

#[test]
fn remote_mode_without_api_token_exits_five() {
    let dir = TempDir::new().unwrap();
    let output = mica_with_env(
        &[
            "--server",
            "http://127.0.0.1:7717",
            "tags",
            dir.path().to_str().unwrap(),
        ],
        &[],
    );
    assert_eq!(output.status.code(), Some(5));
    let text = stderr(&output);
    assert!(
        text.contains("MICA_API_TOKEN environment variable is required in remote mode"),
        "stderr: {text}"
    );
}

#[test]
fn remote_commands_forward_to_server_and_update_vault_state() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(
        root,
        "seed.md",
        "---\ntitle: Seed\ntags: [alpha]\n---\n\n# Seed\n\nLinks to [[other]].\n",
    );
    write_file(
        root,
        "other.md",
        "---\ntitle: Other\ntags: [beta]\n---\n\n# Other\n\nBody.\n",
    );
    let server = TestServer::start_with_env(root, &[("MICA_API_TOKEN", "tok")]);
    let url = format!("http://127.0.0.1:{}", server.port);
    let envs = [("MICA_API_TOKEN", "tok")];

    // `new` via the global --server flag.
    let output = run_with_env(&["--server", &url, "new", "Remote Note", "--json"], &envs);
    let created = parse_json(&output);
    let created_path = created["id"].as_str().unwrap().to_owned();
    assert_eq!(created["title"], "Remote Note");
    let (status, notes) = auth_get(server.port, "/api/notes", "tok");
    assert_eq!(status, 200, "notes: {notes}");
    assert!(has_path(&notes, &created_path), "notes: {notes}");

    // `search` sees the remotely created note.
    let output = run_with_env(&["--server", &url, "search", "Remote", "--json"], &envs);
    let hits = parse_json(&output);
    assert!(has_path(&hits, &created_path), "hits: {hits}");

    // `tags` reports fixture tags.
    let output = run_with_env(&["--server", &url, "tags", "--json"], &envs);
    let tags = parse_json(&output);
    assert_eq!(tags["alpha"], 1, "tags: {tags}");
    assert_eq!(tags["beta"], 1, "tags: {tags}");

    // `capture` writes an inbox note.
    let output = run_with_env(
        &["--server", &url, "capture", "quick thought", "--json"],
        &envs,
    );
    let captured = parse_json(&output);
    let inbox_path = captured["path"].as_str().unwrap().to_owned();
    assert!(inbox_path.starts_with("inbox/"), "captured: {captured}");
    let (status, notes) = auth_get(server.port, "/api/notes", "tok");
    assert_eq!(status, 200, "notes: {notes}");
    assert!(has_path(&notes, &inbox_path), "notes: {notes}");

    // `trash list` returns an empty JSON array.
    let output = run_with_env(&["--server", &url, "trash", "list", "--json"], &envs);
    assert_eq!(parse_json(&output), Value::Array(Vec::new()));

    // `folder create` and `folder list`.
    let output = run_with_env(
        &[
            "--server",
            &url,
            "folder",
            "create",
            "notes/daily",
            "--json",
        ],
        &envs,
    );
    assert_eq!(parse_json(&output)["path"], "notes/daily");
    let output = run_with_env(&["--server", &url, "folder", "list", "--json"], &envs);
    let folders = parse_json(&output);
    assert!(
        folders
            .as_array()
            .is_some_and(|items| items.iter().any(|item| item == "notes/daily")),
        "folders: {folders}"
    );
    let (status, remote_folders) = auth_get(server.port, "/api/folders", "tok");
    assert_eq!(status, 200, "folders: {remote_folders}");
    assert!(
        remote_folders
            .as_array()
            .is_some_and(|items| items.iter().any(|item| item == "notes/daily")),
        "folders: {remote_folders}"
    );

    // `audit` and `reindex` JSON reports.
    let output = run_with_env(&["--server", &url, "audit", "--json"], &envs);
    let audit = parse_json(&output);
    assert!(
        audit["summary"]["total_notes"].as_u64().is_some(),
        "audit: {audit}"
    );
    let output = run_with_env(&["--server", &url, "reindex", "--json"], &envs);
    let report = parse_json(&output);
    assert_eq!(report["rebuilt"], true, "report: {report}");

    // `MICA_SERVER` drives remote mode without the global flag.
    let server_envs = [("MICA_SERVER", url.as_str()), ("MICA_API_TOKEN", "tok")];
    let output = run_with_env(&["tags", "--json"], &server_envs);
    let env_tags = parse_json(&output);
    assert_eq!(env_tags["alpha"], 1, "tags: {env_tags}");

    // `mica reindex --server <url>` keeps working with an optional token.
    let output = run_with_env(&["reindex", "--server", &url, "--json"], &envs);
    let report = parse_json(&output);
    assert_eq!(report["rebuilt"], true, "report: {report}");
}

#[test]
fn remote_edit_rename_move_tags_backlinks_and_graph_forward() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(
        root,
        "alpha.md",
        "---\ntitle: Alpha\ntags: [one]\n---\n\n# Alpha\n\n- [ ] task\n\nLinks to [[beta]].\n",
    );
    write_file(
        root,
        "beta.md",
        "---\ntitle: Beta\ntags: [one, two]\n---\n\n# Beta\n\nBody.\n",
    );
    let server = TestServer::start_with_env(root, &[("MICA_API_TOKEN", "tok")]);
    let url = format!("http://127.0.0.1:{}", server.port);
    let envs = [("MICA_API_TOKEN", "tok")];

    let output = run_with_env(
        &[
            "--server",
            &url,
            "edit",
            "alpha.md",
            "--add-tag",
            "extra",
            "--append",
            "tail text",
            "--json",
        ],
        &envs,
    );
    let detail = parse_json(&output);
    assert!(
        detail["tags"]
            .as_array()
            .is_some_and(|tags| tags.iter().any(|tag| tag == "extra")),
        "detail: {detail}"
    );
    assert!(
        detail["content"]
            .as_str()
            .unwrap_or_default()
            .contains("tail text"),
        "detail: {detail}"
    );

    let output = run_with_env(
        &["--server", &url, "rename", "alpha.md", "gamma.md", "--json"],
        &envs,
    );
    let renamed = parse_json(&output);
    assert_eq!(renamed["from"], "alpha.md", "renamed: {renamed}");
    assert_eq!(renamed["to"], "gamma.md", "renamed: {renamed}");

    let output = run_with_env(
        &[
            "--server",
            &url,
            "mv",
            "gamma.md",
            "notes/gamma.md",
            "--json",
        ],
        &envs,
    );
    let moved = parse_json(&output);
    assert_eq!(moved["to"], "notes/gamma.md", "moved: {moved}");
    let (status, notes) = auth_get(server.port, "/api/notes", "tok");
    assert_eq!(status, 200, "notes: {notes}");
    assert!(has_path(&notes, "notes/gamma.md"), "notes: {notes}");

    let output = run_with_env(
        &["--server", &url, "tags", "rename", "one", "uno", "--json"],
        &envs,
    );
    let report = parse_json(&output);
    assert_eq!(report["op"], "rename", "report: {report}");
    assert_eq!(report["to"], "uno", "report: {report}");

    let output = run_with_env(
        &[
            "--server", &url, "tags", "merge", "uno", "--from", "two", "--json",
        ],
        &envs,
    );
    let report = parse_json(&output);
    assert_eq!(report["op"], "merge", "report: {report}");
    assert_eq!(report["to"], "uno", "report: {report}");

    let output = run_with_env(
        &[
            "--server",
            &url,
            "tags",
            "delete",
            "uno",
            "--dry-run",
            "--json",
        ],
        &envs,
    );
    let plan = parse_json(&output);
    assert_eq!(plan["op"], "delete", "plan: {plan}");
    assert!(plan["affected_notes"].as_array().is_some(), "plan: {plan}");

    let output = run_with_env(&["--server", &url, "backlinks", "beta.md", "--json"], &envs);
    let backlinks = parse_json(&output);
    assert!(
        backlinks
            .as_array()
            .is_some_and(|items| items.iter().any(|item| item == "notes/gamma.md")),
        "backlinks: {backlinks}"
    );

    let output = run_with_env(
        &[
            "--server", &url, "graph", "--center", "beta.md", "--depth", "1", "--json",
        ],
        &envs,
    );
    let graph = parse_json(&output);
    assert!(graph["nodes"].as_array().is_some(), "graph: {graph}");
    assert!(graph["edges"].as_array().is_some(), "graph: {graph}");

    let output = run_with_env(&["--server", &url, "attachments", "list", "--json"], &envs);
    assert_eq!(parse_json(&output), Value::Array(Vec::new()));
    let output = run_with_env(
        &["--server", &url, "attachments", "orphans", "--json"],
        &envs,
    );
    assert_eq!(parse_json(&output), Value::Array(Vec::new()));

    let (status, deleted) = auth_request(server.port, "DELETE", "/api/note/beta.md", "tok");
    assert_eq!(status, 200, "deleted: {deleted}");
    let entry_id = deleted["entry"]["id"].as_str().unwrap().to_owned();
    let output = run_with_env(&["--server", &url, "trash", "list", "--json"], &envs);
    let entries = parse_json(&output);
    assert!(
        entries
            .as_array()
            .is_some_and(|items| items.iter().any(|item| item["id"] == entry_id)),
        "entries: {entries}"
    );
    let output = run_with_env(
        &["--server", &url, "trash", "restore", &entry_id, "--json"],
        &envs,
    );
    let restored = parse_json(&output);
    assert_eq!(restored["restored_path"], "beta.md", "restored: {restored}");
    let output = run_with_env(&["--server", &url, "trash", "empty", "--json"], &envs);
    let emptied = parse_json(&output);
    assert_eq!(emptied["removed_count"], 0, "emptied: {emptied}");

    let output = mica_with_env(&["--server", &url, "parse", "beta.md"], &envs);
    assert_eq!(output.status.code(), Some(2));
    let text = stderr(&output);
    assert!(
        text.contains("command is only available in local mode"),
        "stderr: {text}"
    );
}

#[test]
fn remote_search_forwards_all_tags_and_rejects_local_dir() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(
        root,
        "both.md",
        "---\ntitle: Both\ntags: [alpha, beta]\n---\n# Both\n\nneedle\n",
    );
    write_file(
        root,
        "one.md",
        "---\ntitle: One\ntags: [alpha]\n---\n# One\n\nneedle\n",
    );
    let server = TestServer::start_with_env(root, &[("MICA_API_TOKEN", "tok")]);
    let url = format!("http://127.0.0.1:{}", server.port);
    let envs = [("MICA_API_TOKEN", "tok")];
    let output = mica_with_env(
        &[
            "--server", &url, "search", "needle", "--tag", "alpha", "--tag", "beta", "--json",
        ],
        &envs,
    );
    assert!(output.status.success(), "stderr: {}", stderr(&output));
    let hits: Value = serde_json::from_str(&stdout(&output)).unwrap();
    let paths: Vec<&str> = hits
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|hit| hit["path"].as_str())
        .collect();
    assert_eq!(paths, vec!["both.md"]);

    let (status, hits) = auth_get(
        server.port,
        "/api/search?q=needle&tag=alpha&tag=beta",
        "tok",
    );
    assert_eq!(status, 200);
    assert_eq!(hits.as_array().unwrap().len(), 1);

    let output = mica_with_env(
        &[
            "--server",
            &url,
            "search",
            "needle",
            root.to_str().unwrap(),
            "--json",
        ],
        &envs,
    );
    assert!(!output.status.success());
    assert!(
        stderr(&output).contains("local directory argument"),
        "stderr: {}",
        stderr(&output)
    );
}

#[test]
fn remote_index_and_new_json_shape_match_local() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "seed.md", "# Seed\n");
    let server = TestServer::start_with_env(root, &[("MICA_API_TOKEN", "tok")]);
    let url = format!("http://127.0.0.1:{}", server.port);
    let envs = [("MICA_API_TOKEN", "tok")];

    let output = mica_with_env(&["--server", &url, "index"], &envs);
    assert!(output.status.success(), "stderr: {}", stderr(&output));
    assert!(
        stdout(&output).contains("index: notes=1"),
        "{}",
        stdout(&output)
    );
    let output = mica_with_env(&["--server", &url, "index", "--rebuild"], &envs);
    assert!(output.status.success(), "stderr: {}", stderr(&output));
    assert!(
        stdout(&output).contains("rebuilt=true"),
        "{}",
        stdout(&output)
    );

    let output = mica_with_env(
        &[
            "--server",
            &url,
            "new",
            "Remote Shape",
            "--tag",
            "t",
            "--json",
        ],
        &envs,
    );
    assert!(output.status.success(), "stderr: {}", stderr(&output));
    let remote: Value = serde_json::from_str(&stdout(&output)).unwrap();
    assert_eq!(remote["id"], "remote-shape.md");
    assert_eq!(remote["title"], "Remote Shape");
    assert_eq!(remote["frontmatter_format"], "Yaml");
    assert_eq!(remote["tags"], serde_json::json!(["t"]));
    assert!(remote["extra"].is_object(), "{remote}");
    assert!(remote.get("path").is_none(), "{remote}");
    assert!(remote.get("dates").is_none(), "{remote}");
}

#[test]
fn remote_rename_title_with_dry_run_is_rejected_without_http_request() {
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    let url = format!("http://127.0.0.1:{port}");
    let output = mica_with_env(
        &[
            "--server",
            &url,
            "rename",
            "alpha.md",
            "--title",
            "Changed",
            "--dry-run",
        ],
        &[("MICA_API_TOKEN", "tok")],
    );
    assert_eq!(output.status.code(), Some(2));
    assert_eq!(
        stderr(&output),
        "mica: --dry-run is not supported with --title\n"
    );
    listener.set_nonblocking(true).unwrap();
    assert!(
        matches!(
            listener.accept(),
            Err(err) if err.kind() == std::io::ErrorKind::WouldBlock
        ),
        "rename --title --dry-run must not send any HTTP request"
    );
}

#[test]
fn remote_cleanup_orphans_requires_and_forwards_confirm() {
    let envs = [("MICA_API_TOKEN", "tok")];
    let output = mica_with_env(
        &[
            "--server",
            "http://127.0.0.1:1",
            "attachments",
            "cleanup-orphans",
            "--json",
        ],
        &envs,
    );
    assert_eq!(output.status.code(), Some(2));
    let text = stderr(&output);
    assert!(text.contains("--confirm"), "stderr: {text}");
    assert!(
        !text.contains("connect"),
        "request should not be sent: {text}"
    );

    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "index.md", "# Index\n");
    write_file(dir.path(), "assets/orphan.png", "orphan");
    let server = TestServer::start_with_env(dir.path(), &[("MICA_API_TOKEN", "tok")]);
    let url = format!("http://127.0.0.1:{}", server.port);

    let output = mica_with_env(
        &["--server", &url, "attachments", "cleanup-orphans", "--json"],
        &envs,
    );
    assert_eq!(output.status.code(), Some(2));
    let text = stderr(&output);
    assert!(text.contains("--confirm"), "stderr: {text}");
    assert!(dir.path().join("assets/orphan.png").is_file());

    let output = run_with_env(
        &[
            "--server",
            &url,
            "attachments",
            "cleanup-orphans",
            "--confirm",
            "--json",
        ],
        &envs,
    );
    let report = parse_json(&output);
    assert_eq!(report["removed"], serde_json::json!(["assets/orphan.png"]));
    assert!(!dir.path().join("assets/orphan.png").exists());
}
