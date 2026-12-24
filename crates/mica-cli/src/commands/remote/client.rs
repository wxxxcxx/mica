//! Minimal HTTP client for talking to a running `mica serve` instance.

use std::io::{Read, Write};
use std::net::{IpAddr, TcpStream};
use std::time::Duration;

use serde::Serialize;
use serde::de::DeserializeOwned;

use crate::commands::CommandError;

const HTTP_TIMEOUT: Duration = Duration::from_secs(60);

/// Blocking HTTP/1.1 client bound to one Mica server base URL.
#[derive(Debug, Clone)]
pub struct RemoteClient {
    base_url: String,
    host_header: String,
    address: String,
    base_path: String,
    token: Option<String>,
}

impl RemoteClient {
    /// Build a client from an `http://host[:port][/base]` URL and optional bearer token.
    pub fn new(url: &str, token: Option<String>) -> Result<Self, CommandError> {
        let trimmed = url.trim();
        let rest = trimmed.strip_prefix("http://").ok_or_else(|| {
            CommandError::failure(format!(
                "unsupported server URL (expected http://host:port): {trimmed}"
            ))
        })?;
        let rest = rest.trim_end_matches('/');
        let (authority, base_path) = match rest.split_once('/') {
            Some((authority, base)) => (authority, format!("/{}", base.trim_end_matches('/'))),
            None => (rest, String::new()),
        };
        if authority.is_empty() || authority.starts_with(':') {
            return Err(CommandError::failure(format!(
                "invalid server URL (expected http://host:port): {trimmed}"
            )));
        }
        let address = if authority.contains(':') {
            authority.to_owned()
        } else {
            format!("{authority}:80")
        };
        let base_path = if base_path == "/" {
            String::new()
        } else {
            base_path
        };
        let host = authority_host(authority);
        if plaintext_transport_sensitive(host) {
            eprintln!(
                "mica: warning: sending API token over plaintext HTTP to {authority}; \
                 use a loopback or Tailscale address or terminate TLS in front of the server"
            );
        }
        Ok(Self {
            base_url: trimmed.to_owned(),
            host_header: authority.to_owned(),
            address,
            base_path,
            token: token.filter(|value| !value.trim().is_empty()),
        })
    }

    /// Send `GET path` and return the response body after checking the status code.
    pub fn get(&self, path: &str) -> Result<String, CommandError> {
        self.request_text("GET", path, None)
    }

    /// Send `POST path` with an optional text body.
    pub fn post(&self, path: &str, body: Option<&str>) -> Result<String, CommandError> {
        self.request_text("POST", path, body)
    }

    /// Send `PUT path` with an optional text body.
    #[allow(dead_code)] // Kept for full HTTP verb coverage even though no CLI command maps to PUT.
    pub fn put(&self, path: &str, body: Option<&str>) -> Result<String, CommandError> {
        self.request_text("PUT", path, body)
    }

    /// Send `PATCH path` with an optional text body.
    pub fn patch(&self, path: &str, body: Option<&str>) -> Result<String, CommandError> {
        self.request_text("PATCH", path, body)
    }

    /// Send `DELETE path`.
    pub fn delete(&self, path: &str) -> Result<String, CommandError> {
        self.request_text("DELETE", path, None)
    }

    /// Send a request with a JSON body (when present) and parse the JSON response.
    pub fn request_json<Req: Serialize, Resp: DeserializeOwned>(
        &self,
        method: &str,
        path: &str,
        body: Option<&Req>,
    ) -> Result<Resp, CommandError> {
        let payload = match body {
            Some(value) => Some(serde_json::to_string(value).map_err(|err| {
                CommandError::failure(format!("cannot serialize request body: {err}"))
            })?),
            None => None,
        };
        let text = self.request_text(method, path, payload.as_deref())?;
        parse_json(&text)
    }

    /// Send `GET path` and parse the JSON response.
    pub fn get_json<Resp: DeserializeOwned>(&self, path: &str) -> Result<Resp, CommandError> {
        parse_json(&self.get(path)?)
    }

    /// Send `POST path` with a JSON body and parse the JSON response.
    pub fn post_json<Req: Serialize, Resp: DeserializeOwned>(
        &self,
        path: &str,
        body: &Req,
    ) -> Result<Resp, CommandError> {
        let payload = serde_json::to_string(body).map_err(|err| {
            CommandError::failure(format!("cannot serialize request body: {err}"))
        })?;
        parse_json(&self.post(path, Some(&payload))?)
    }

    /// Send `PATCH path` with a JSON body and parse the JSON response.
    pub fn patch_json<Req: Serialize, Resp: DeserializeOwned>(
        &self,
        path: &str,
        body: &Req,
    ) -> Result<Resp, CommandError> {
        let payload = serde_json::to_string(body).map_err(|err| {
            CommandError::failure(format!("cannot serialize request body: {err}"))
        })?;
        parse_json(&self.patch(path, Some(&payload))?)
    }

    /// Send `DELETE path` and parse the JSON response.
    pub fn delete_json<Resp: DeserializeOwned>(&self, path: &str) -> Result<Resp, CommandError> {
        parse_json(&self.delete(path)?)
    }

    /// Send a raw HTTP/1.1 request and return the response body text.
    pub fn request_text(
        &self,
        method: &str,
        path: &str,
        body: Option<&str>,
    ) -> Result<String, CommandError> {
        let mut stream = TcpStream::connect(&self.address).map_err(|err| {
            CommandError::failure(format!("cannot connect to {}: {err}", self.base_url))
        })?;
        stream
            .set_read_timeout(Some(HTTP_TIMEOUT))
            .map_err(|err| CommandError::failure(format!("cannot set read timeout: {err}")))?;
        stream
            .set_write_timeout(Some(HTTP_TIMEOUT))
            .map_err(|err| CommandError::failure(format!("cannot set write timeout: {err}")))?;
        let full_path = format!("{}{}", self.base_path, path);
        let payload = body.unwrap_or_default();
        let mut head = format!(
            "{method} {full_path} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n",
            self.host_header
        );
        if let Some(token) = &self.token {
            head.push_str(&format!("Authorization: Bearer {token}\r\n"));
        }
        if body.is_some() {
            head.push_str("Content-Type: application/json\r\n");
        }
        head.push_str(&format!("Content-Length: {}\r\n\r\n", payload.len()));
        stream
            .write_all(head.as_bytes())
            .and_then(|()| stream.write_all(payload.as_bytes()))
            .map_err(|err| CommandError::failure(format!("cannot send request: {err}")))?;
        let mut raw = Vec::new();
        stream
            .read_to_end(&mut raw)
            .map_err(|err| CommandError::failure(format!("cannot read response: {err}")))?;
        parse_response(&raw)
    }
}

fn authority_host(authority: &str) -> &str {
    if let Some(rest) = authority.strip_prefix('[') {
        return rest.split(']').next().unwrap_or(rest);
    }
    authority.split(':').next().unwrap_or(authority)
}

fn plaintext_transport_sensitive(host: &str) -> bool {
    if host.eq_ignore_ascii_case("localhost") {
        return false;
    }
    let Ok(ip) = host.parse::<IpAddr>() else {
        return true;
    };
    if ip.is_loopback() {
        return false;
    }
    if let IpAddr::V4(v4) = ip {
        let octets = v4.octets();
        if octets[0] == 100 && (64..=127).contains(&octets[1]) {
            return false;
        }
    }
    true
}

fn parse_json<Resp: DeserializeOwned>(text: &str) -> Result<Resp, CommandError> {
    serde_json::from_str(text)
        .map_err(|err| CommandError::failure(format!("cannot parse server response: {err}")))
}

fn parse_response(raw: &[u8]) -> Result<String, CommandError> {
    let split = raw
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .ok_or_else(|| CommandError::failure("malformed HTTP response from server"))?;
    let head = String::from_utf8_lossy(&raw[..split]);
    let status = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or_else(|| CommandError::failure("missing HTTP status in server response"))?;
    let body_bytes = &raw[split + 4..];
    let decoded = if head
        .to_ascii_lowercase()
        .contains("transfer-encoding: chunked")
    {
        decode_chunked(body_bytes)
    } else {
        body_bytes.to_vec()
    };
    let body = String::from_utf8_lossy(&decoded).into_owned();
    if !(200..300).contains(&status) {
        return Err(CommandError::failure(format!(
            "server returned {status}: {}",
            body.trim()
        )));
    }
    Ok(body)
}

/// Decode an HTTP/1.1 chunked body without slicing string data by arbitrary offsets.
fn decode_chunked(raw: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut rest = raw;
    while let Some(split) = rest.windows(2).position(|window| window == b"\r\n") {
        let size_line = String::from_utf8_lossy(&rest[..split]);
        let size_text = size_line.split(';').next().unwrap_or_default().trim();
        let Ok(size) = usize::from_str_radix(size_text, 16) else {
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

#[cfg(test)]
mod tests {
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
        // Splitting inside the two-byte `é` and the three-byte `世` exercises byte-safe slicing.
        let mut raw = chunk(&bytes[..2]);
        raw.extend_from_slice(&chunk(&bytes[2..8]));
        raw.extend_from_slice(&chunk(&bytes[8..]));
        raw.extend_from_slice(b"0\r\n\r\n");
        let decoded = decode_chunked(&raw);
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

        let failure = b"HTTP/1.1 404 Not Found\r\nContent-Length: 9\r\n\r\nnot found".to_vec();
        let err = parse_response(&failure).unwrap_err();
        assert!(
            err.message().contains("server returned 404"),
            "{}",
            err.message()
        );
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

        let client =
            RemoteClient::new("http://127.0.0.1:7717/base/", Some("tok".to_owned())).unwrap();
        assert_eq!(client.address, "127.0.0.1:7717");
        assert_eq!(client.host_header, "127.0.0.1:7717");
        assert_eq!(client.base_path, "/base");
        let plain = RemoteClient::new("http://localhost", None).unwrap();
        assert_eq!(plain.address, "localhost:80");
    }
}
