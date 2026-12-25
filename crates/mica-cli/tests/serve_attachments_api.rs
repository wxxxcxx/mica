//! HTTP integration tests for attachment upload, listing, asset serving and deletion.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use std::fs;

use common::{TestServer, http_request_raw, write_file};
use serde_json::Value;
use tempfile::TempDir;

fn multipart_body(
    boundary: &str,
    filename: Option<&str>,
    content_type: &str,
    bytes: &[u8],
) -> Vec<u8> {
    let disposition = match filename {
        Some(name) => {
            format!("Content-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n")
        }
        None => "Content-Disposition: form-data; name=\"file\"\r\n".to_owned(),
    };
    let mut body = Vec::new();
    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(disposition.as_bytes());
    body.extend_from_slice(format!("Content-Type: {content_type}\r\n\r\n").as_bytes());
    body.extend_from_slice(bytes);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    body
}

fn upload(
    server: &TestServer,
    filename: Option<&str>,
    content_type: &str,
    bytes: &[u8],
) -> (u16, Value) {
    let boundary = "----MicaBoundary7MA4YWxkTrZu0gW";
    let body = multipart_body(boundary, filename, content_type, bytes);
    let header = format!("multipart/form-data; boundary={boundary}");
    let (status, _, response) = http_request_raw(
        server.port,
        "POST",
        "/api/attachments",
        Some(&header),
        &body,
    );
    let value = serde_json::from_slice(&response).unwrap_or(Value::Null);
    (status, value)
}

#[test]
fn upload_supports_named_collisions_unnamed_pastes_and_rejects_bad_multipart() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "seed.md", "# Seed\n");
    let server = TestServer::start(dir.path());

    let (status, first) = upload(&server, Some("photo.png"), "image/png", b"first-bytes");
    assert_eq!(status, 201, "upload: {first}");
    assert_eq!(first["path"], "Assets/photo.png");
    assert_eq!(first["filename"], "photo.png");
    assert_eq!(first["size"], 11);
    assert_eq!(
        fs::read(dir.path().join("Assets/photo.png")).unwrap(),
        b"first-bytes"
    );

    let (status, second) = upload(&server, Some("photo.png"), "image/png", b"second");
    assert_eq!(status, 201, "second upload: {second}");
    assert_eq!(second["path"], "Assets/photo-2.png");
    assert_eq!(second["filename"], "photo-2.png");
    assert_eq!(
        fs::read(dir.path().join("Assets/photo-2.png")).unwrap(),
        b"second"
    );

    let (status, paste) = upload(&server, None, "image/png", b"pasted");
    assert_eq!(status, 201, "paste upload: {paste}");
    let paste_name = paste["filename"].as_str().unwrap();
    assert!(paste_name.starts_with("paste-"), "{paste_name}");
    assert!(paste_name.ends_with(".png"), "{paste_name}");
    assert_eq!(paste["path"], format!("Assets/{paste_name}"));
    assert_eq!(
        fs::read(dir.path().join(paste["path"].as_str().unwrap())).unwrap(),
        b"pasted"
    );

    // filename*=UTF-8'' percent-encoded names are decoded.
    let ext_body = concat!(
        "--b\r\nContent-Disposition: form-data; name=\"file\"; ",
        "filename*=UTF-8''caf%C3%A9.png\r\nContent-Type: image/png\r\n\r\n",
        "coffee\r\n--b--\r\n",
    );
    let (status, _, response) = http_request_raw(
        server.port,
        "POST",
        "/api/attachments",
        Some("multipart/form-data; boundary=b"),
        ext_body.as_bytes(),
    );
    assert_eq!(
        status,
        201,
        "ext upload: {}",
        String::from_utf8_lossy(&response)
    );
    let ext: Value = serde_json::from_slice(&response).unwrap();
    assert_eq!(ext["filename"], "caf\u{e9}.png");
    assert!(dir.path().join("Assets/caf\u{e9}.png").is_file());

    // Malformed multipart bodies are rejected with 400.
    let (status, _, _) = http_request_raw(
        server.port,
        "POST",
        "/api/attachments",
        Some("multipart/form-data; boundary=missing"),
        b"not a multipart body",
    );
    assert_eq!(status, 400);
    let (status, _, _) = http_request_raw(
        server.port,
        "POST",
        "/api/attachments",
        Some("application/json"),
        b"{}",
    );
    assert_eq!(status, 400);
    let (status, _, _) = http_request_raw(
        server.port,
        "POST",
        "/api/attachments",
        Some("multipart/form-data"),
        b"{}",
    );
    assert_eq!(status, 400);
    let empty_part =
        b"--b\r\nContent-Disposition: form-data; name=\"other\"\r\n\r\nvalue\r\n--b--\r\n";
    let (status, _, _) = http_request_raw(
        server.port,
        "POST",
        "/api/attachments",
        Some("multipart/form-data; boundary=b"),
        empty_part,
    );
    assert_eq!(status, 400);
}

#[test]
fn list_filters_orphans_and_reports_references() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "index.md", "# Index\n\n![[Assets/used.png]]\n");
    let server = TestServer::start(dir.path());
    let (status, used) = upload(&server, Some("used.png"), "image/png", b"used");
    assert_eq!(status, 201, "used: {used}");
    let (status, orphan) = upload(&server, Some("orphan.png"), "image/png", b"orphan");
    assert_eq!(status, 201, "orphan: {orphan}");

    let all = server.json("/api/attachments");
    let items = all.as_array().unwrap();
    assert_eq!(items.len(), 2, "{all}");
    let used_item = items
        .iter()
        .find(|item| item["path"] == "Assets/used.png")
        .unwrap();
    assert_eq!(used_item["size"], 4);
    assert_eq!(used_item["referenced_by"], serde_json::json!(["index.md"]));
    assert_eq!(used_item["is_orphan"], false);
    let orphan_item = items
        .iter()
        .find(|item| item["path"] == "Assets/orphan.png")
        .unwrap();
    assert_eq!(orphan_item["referenced_by"], serde_json::json!([]));
    assert_eq!(orphan_item["is_orphan"], true);

    let orphans = server.json("/api/attachments?orphans=true");
    let orphan_list = orphans.as_array().unwrap();
    assert_eq!(orphan_list.len(), 1, "{orphans}");
    assert_eq!(orphan_list[0]["path"], "Assets/orphan.png");
}

#[test]
fn asset_endpoint_serves_bytes_and_blocks_traversal() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "seed.md", "# Seed\n");
    fs::create_dir_all(dir.path().join("Assets")).unwrap();
    fs::write(dir.path().join("Assets/pic.png"), b"\x89PNG-bytes").unwrap();
    write_file(dir.path(), "Assets/notes.txt", "plain text");
    write_file(dir.path(), ".mica/hidden.txt", "hidden");
    let outside = TempDir::new().unwrap();
    fs::write(outside.path().join("secret.txt"), "secret").unwrap();
    let server = TestServer::start(dir.path());

    let (status, headers, body) =
        http_request_raw(server.port, "GET", "/api/asset/Assets/pic.png", None, &[]);
    assert_eq!(status, 200, "{headers}");
    assert!(headers.contains("content-type: image/png"), "{headers}");
    assert_eq!(body, b"\x89PNG-bytes");

    let (status, headers, body) =
        http_request_raw(server.port, "GET", "/api/asset/Assets/notes.txt", None, &[]);
    assert_eq!(status, 200, "{headers}");
    assert!(headers.contains("content-type: text/plain"), "{headers}");
    assert_eq!(body, b"plain text");

    let (status, _, _) = http_request_raw(
        server.port,
        "GET",
        "/api/asset/Assets/../../secret.txt",
        None,
        &[],
    );
    assert_eq!(status, 400);
    let (status, _, _) =
        http_request_raw(server.port, "GET", "/api/asset/.mica/hidden.txt", None, &[]);
    assert_eq!(status, 400);
    let (status, _, _) = http_request_raw(
        server.port,
        "GET",
        "/api/asset/Assets/missing.png",
        None,
        &[],
    );
    assert_eq!(status, 404);
}

#[test]
fn delete_returns_conflict_json_for_referenced_files_and_honors_force() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "index.md",
        "# Index\n\n![pic](Assets/photo.png)\n",
    );
    let server = TestServer::start(dir.path());
    let (status, report) = upload(&server, Some("photo.png"), "image/png", b"photo");
    assert_eq!(status, 201, "upload: {report}");
    let (status, orphan) = upload(&server, Some("orphan.png"), "image/png", b"orphan");
    assert_eq!(status, 201, "orphan: {orphan}");

    let (status, conflict) = server.call("DELETE", "/api/attachments/Assets/photo.png", None);
    assert_eq!(status, 409, "conflict: {conflict}");
    assert_eq!(conflict["path"], "Assets/photo.png");
    assert_eq!(conflict["referenced_by"], serde_json::json!(["index.md"]));
    assert!(
        conflict["message"]
            .as_str()
            .unwrap()
            .contains("referenced by 1 note"),
        "{conflict}"
    );
    assert!(dir.path().join("Assets/photo.png").is_file());

    let (status, forced) = server.call(
        "DELETE",
        "/api/attachments/Assets/photo.png?force=true",
        None,
    );
    assert_eq!(status, 200, "forced: {forced}");
    assert_eq!(forced["path"], "Assets/photo.png");
    assert_eq!(forced["deleted"], true);
    assert!(!dir.path().join("Assets/photo.png").exists());

    let (status, deleted) = server.call("DELETE", "/api/attachments/Assets/orphan.png", None);
    assert_eq!(status, 200, "orphan delete: {deleted}");
    assert_eq!(deleted["deleted"], true);

    let (status, _) = server.call("DELETE", "/api/attachments/index.md", None);
    assert_eq!(status, 400);
    assert!(dir.path().join("index.md").is_file());
    let (status, _) = server.call("DELETE", "/api/attachments/Assets/missing.png", None);
    assert_eq!(status, 404);
}

#[test]
fn asset_responses_include_csp_sandbox_and_nosniff() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "Assets/evil.html", "<script>alert(1)</script>");
    let server = TestServer::start(dir.path());
    let (status, headers, _) =
        http_request_raw(server.port, "GET", "/api/asset/Assets/evil.html", None, b"");
    assert_eq!(status, 200, "headers: {headers}");
    assert!(
        headers.contains("content-security-policy: default-src 'none'; sandbox"),
        "{headers}"
    );
    assert!(
        headers.contains("x-content-type-options: nosniff"),
        "{headers}"
    );
}

#[test]
fn cleanup_orphans_requires_confirm_true() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "index.md", "# Index\n");
    write_file(dir.path(), "Assets/orphan.png", "orphan");
    let server = TestServer::start(dir.path());

    let (status, missing) = server.call("POST", "/api/attachments/cleanup-orphans", None);
    assert_eq!(status, 400, "missing confirm: {missing}");
    assert!(dir.path().join("Assets/orphan.png").is_file());

    let (status, false_confirm) = server.call(
        "POST",
        "/api/attachments/cleanup-orphans?confirm=false",
        None,
    );
    assert_eq!(status, 400, "confirm=false: {false_confirm}");
    assert!(dir.path().join("Assets/orphan.png").is_file());

    let (status, cleanup) = server.call(
        "POST",
        "/api/attachments/cleanup-orphans?confirm=true",
        None,
    );
    assert_eq!(status, 200, "confirm=true: {cleanup}");
    assert_eq!(cleanup["removed"], serde_json::json!(["Assets/orphan.png"]));
    assert!(!dir.path().join("Assets/orphan.png").exists());
}
