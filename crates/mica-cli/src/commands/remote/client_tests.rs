//! Unit tests for the remote HTTP client URL parsing and response handling.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use super::*;

fn chunk(payload: &[u8]) -> Vec<u8> {
    let mut raw = format!("{:x}\r\n", payload.len()).into_bytes();
    raw.extend_from_slice(payload);
    raw.extend_from_slice(b"\r\n");
    raw
}

#[test]
fn decode_chunked_reassembles_multibyte_utf8_across_boundaries() {
    let text = "héllo 世界";
    let bytes = text.as_bytes();
    let mut raw = chunk(&bytes[..2]);
    raw.extend_from_slice(&chunk(&bytes[2..8]));
    raw.extend_from_slice(&chunk(&bytes[8..]));
    raw.extend_from_slice(b"0\r\n\r\n");
    let decoded = decode_chunked(&raw).unwrap();
    assert_eq!(String::from_utf8(decoded).unwrap(), text);
}

#[test]
fn parse_response_handles_chunked_utf8_and_status_errors() {
    let body = "{\"title\":\"世界\"}";
    let bytes = body.as_bytes();
    let mut raw =
        b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Type: application/json\r\n\r\n"
            .to_vec();
    raw.extend_from_slice(&chunk(&bytes[..5]));
    raw.extend_from_slice(&chunk(&bytes[5..]));
    raw.extend_from_slice(b"0\r\n\r\n");
    assert_eq!(parse_response(&raw).unwrap(), body);

    let failure =
        b"HTTP/1.1 404 Not Found\r\nContent-Length: 9\r\n\r\n\x1b[31mnot found\x1b[0m".to_vec();
    let err = parse_response(&failure).unwrap_err();
    assert_eq!(err.exit_code(), 3);
    assert!(err.message().contains("server returned 404"));
    assert!(!err.message().contains('\u{1b}'), "{}", err.message());
}

#[test]
fn http_status_maps_to_error_kind() {
    use crate::commands::ErrorKind;
    let cases = [
        (400, ErrorKind::Usage),
        (401, ErrorKind::Auth),
        (403, ErrorKind::Auth),
        (404, ErrorKind::NotFound),
        (409, ErrorKind::Conflict),
        (500, ErrorKind::Unavailable),
        (503, ErrorKind::Unavailable),
        (418, ErrorKind::Generic),
    ];
    for (status, expected) in cases {
        assert_eq!(
            error_kind_from_http_status(status),
            expected,
            "status {status}"
        );
    }
}

#[test]
fn chunked_malformed_responses_are_errors() {
    for raw in [
        b"not hex\r\nabc\r\n0\r\n\r\n".as_slice(),
        b"5\r\nab".as_slice(),
        b"2\r\nabcd\r\n0\r\n\r\n".as_slice(),
        b"2\r\nabX\r\n0\r\n\r\n".as_slice(),
        b"2\r\nab\r\n".as_slice(),
    ] {
        assert!(decode_chunked(raw).is_err(), "raw={raw:?}");
    }
}

#[test]
fn plaintext_warning_skips_loopback_and_tailscale() {
    assert!(!plaintext_transport_sensitive("127.0.0.1"));
    assert!(!plaintext_transport_sensitive("localhost"));
    assert!(!plaintext_transport_sensitive("::1"));
    assert!(!plaintext_transport_sensitive("100.64.0.1"));
    assert!(!plaintext_transport_sensitive("100.127.255.254"));
    assert!(plaintext_transport_sensitive("100.63.0.1"));
    assert!(plaintext_transport_sensitive("100.128.0.1"));
    assert!(plaintext_transport_sensitive("192.168.1.10"));
    assert!(plaintext_transport_sensitive("notes.example"));
    assert_eq!(authority_host("[::1]:7717"), "::1");
    assert_eq!(authority_host("127.0.0.1:7717"), "127.0.0.1");
}

#[test]
fn new_rejects_unsupported_urls_and_normalizes_base_paths() {
    let err = RemoteClient::new("https://127.0.0.1:3999", None).unwrap_err();
    assert!(err.message().contains("unsupported server URL"));
    assert!(RemoteClient::new("http://", None).is_err());

    let client = RemoteClient::new("http://127.0.0.1:7717/base/", Some("tok".to_owned())).unwrap();
    assert_eq!(client.address, "127.0.0.1:7717");
    assert_eq!(client.host_header, "127.0.0.1:7717");
    assert_eq!(client.base_path, "/base");
    let plain = RemoteClient::new("http://localhost", None).unwrap();
    assert_eq!(plain.address, "localhost:80");
}

#[test]
fn new_supports_ipv6_and_rejects_userinfo_and_crlf() {
    let with_port = RemoteClient::new("http://[::1]:7717/base", None).unwrap();
    assert_eq!(with_port.address, "[::1]:7717");
    assert_eq!(with_port.host_header, "[::1]:7717");
    assert_eq!(with_port.base_path, "/base");
    let no_port = RemoteClient::new("http://[::1]", None).unwrap();
    assert_eq!(no_port.address, "[::1]:80");
    assert!(RemoteClient::new("http://user:pass@127.0.0.1:7717", None).is_err());
    assert!(RemoteClient::new("http://::1:7717", None).is_err());

    assert!(RemoteClient::new("http://127.0.0.1\r\nX: y", None).is_err());
    let client = RemoteClient::new("http://127.0.0.1:7717", None).unwrap();
    assert!(client.get("/ok\r\nX: y").is_err());
    assert!(RemoteClient::new("http://127.0.0.1:7717", Some("bad\ntoken".to_owned())).is_err());
}

#[test]
fn debug_redacts_token() {
    let client =
        RemoteClient::new("http://127.0.0.1:7717", Some("super-secret".to_owned())).unwrap();
    let debug = format!("{client:?}");
    assert!(!debug.contains("super-secret"), "{debug}");
    assert!(debug.contains("***"), "{debug}");
}

#[test]
fn read_limited_enforces_maximum_size() {
    let mut reader = std::io::Cursor::new(vec![b'x'; 20]);
    let err = read_limited(&mut reader, 10).unwrap_err();
    assert!(err.to_string().contains("exceeds"));
}
