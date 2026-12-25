//! Integration tests for documented CLI exit-code categories.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use std::io::{Read, Write};
use std::net::TcpListener;
use std::process::Output;
use std::thread;

use common::{TestServer, dir_str, mica, mica_with_env, run, stderr, write_file};
use tempfile::TempDir;

fn assert_exit(output: &Output, code: u8) {
    assert_eq!(
        output.status.code(),
        Some(i32::from(code)),
        "stdout={}\nstderr={}",
        String::from_utf8_lossy(&output.stdout),
        stderr(output)
    );
    let text = stderr(output);
    assert!(
        text.starts_with("mica: "),
        "stderr must keep the `mica: ` prefix: {text}"
    );
}

#[test]
fn local_usage_error_after_clap_exits_two() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "note.md", "# Note\n");
    let output = mica(&["edit", "note.md", dir_str(&dir)]);
    assert_exit(&output, 2);
    assert!(
        stderr(&output).contains("no edits requested"),
        "stderr: {}",
        stderr(&output)
    );
}

#[test]
fn local_not_found_exits_three() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "note.md", "# Note\n");
    let output = mica(&["show", "missing.md", dir_str(&dir)]);
    assert_exit(&output, 3);
    assert!(
        stderr(&output).contains("note not found"),
        "stderr: {}",
        stderr(&output)
    );
}

#[test]
fn local_conflicts_exit_four() {
    let dir = TempDir::new().unwrap();
    run(&["new", "Same", dir_str(&dir)]);
    let duplicate = mica(&["new", "Same", dir_str(&dir)]);
    assert_exit(&duplicate, 4);
    assert!(
        stderr(&duplicate).contains("already exists"),
        "stderr: {}",
        stderr(&duplicate)
    );

    let mismatch = mica(&[
        "edit",
        "same.md",
        dir_str(&dir),
        "--append",
        "blocked",
        "--expected-hash",
        "deadbeef",
    ]);
    assert_exit(&mismatch, 4);
    assert!(
        stderr(&mismatch).contains("content hash mismatch"),
        "stderr: {}",
        stderr(&mismatch)
    );
}

#[test]
fn local_unclassified_failure_exits_one() {
    let dir = TempDir::new().unwrap();
    let missing = dir.path().join("missing");
    let output = mica(&["index", missing.to_str().unwrap()]);
    assert_exit(&output, 1);
}

#[test]
fn remote_usage_error_from_http_400_exits_two() {
    let dir = TempDir::new().unwrap();
    let server = TestServer::start_with_env(dir.path(), &[("MICA_API_TOKEN", "tok")]);
    let url = format!("http://127.0.0.1:{}", server.port);
    let output = mica_with_env(
        &["--server", &url, "new", "Bad", "--path", "notes/orphan.txt"],
        &[("MICA_API_TOKEN", "tok")],
    );
    assert_exit(&output, 2);
    assert!(
        stderr(&output).contains("server returned 400"),
        "stderr: {}",
        stderr(&output)
    );
}

#[test]
fn remote_not_found_and_conflict_exit_three_and_four() {
    let dir = TempDir::new().unwrap();
    let server = TestServer::start_with_env(dir.path(), &[("MICA_API_TOKEN", "tok")]);
    let url = format!("http://127.0.0.1:{}", server.port);
    let envs = [("MICA_API_TOKEN", "tok")];

    let missing = mica_with_env(&["--server", &url, "show", "missing.md"], &envs);
    assert_exit(&missing, 3);
    assert!(
        stderr(&missing).contains("server returned 404"),
        "stderr: {}",
        stderr(&missing)
    );

    let created = mica_with_env(&["--server", &url, "new", "Same", "--json"], &envs);
    assert!(created.status.success());
    let duplicate = mica_with_env(&["--server", &url, "new", "Same"], &envs);
    assert_exit(&duplicate, 4);
    assert!(
        stderr(&duplicate).contains("server returned 409"),
        "stderr: {}",
        stderr(&duplicate)
    );
}

#[test]
fn remote_auth_failures_exit_five() {
    let dir = TempDir::new().unwrap();
    let server = TestServer::start_with_env(dir.path(), &[("MICA_API_TOKEN", "tok")]);
    let url = format!("http://127.0.0.1:{}", server.port);

    let wrong = mica_with_env(&["--server", &url, "tags"], &[("MICA_API_TOKEN", "wrong")]);
    assert_exit(&wrong, 5);
    assert!(
        stderr(&wrong).contains("server returned 401"),
        "stderr: {}",
        stderr(&wrong)
    );

    let missing = mica_with_env(&["--server", &url, "tags"], &[]);
    assert_exit(&missing, 5);
    assert!(
        stderr(&missing).contains("MICA_API_TOKEN environment variable is required"),
        "stderr: {}",
        stderr(&missing)
    );
}

#[test]
fn remote_unreachable_server_exits_six() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    drop(listener);
    let url = format!("http://127.0.0.1:{port}");
    let output = mica_with_env(&["--server", &url, "tags"], &[("MICA_API_TOKEN", "tok")]);
    assert_exit(&output, 6);
    assert!(
        stderr(&output).contains("cannot connect"),
        "stderr: {}",
        stderr(&output)
    );
}

#[test]
fn remote_server_error_exits_six() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    let handle = thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut request = [0u8; 1024];
        let _ = stream.read(&mut request);
        let body = "boom";
        let response = format!(
            "HTTP/1.1 500 Internal Server Error\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        stream.write_all(response.as_bytes()).unwrap();
    });
    let url = format!("http://127.0.0.1:{port}");
    let output = mica_with_env(&["--server", &url, "tags"], &[("MICA_API_TOKEN", "tok")]);
    handle.join().unwrap();
    assert_exit(&output, 6);
    assert!(
        stderr(&output).contains("server returned 500"),
        "stderr: {}",
        stderr(&output)
    );
}
