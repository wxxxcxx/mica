//! Minimal HTTP client for talking to a running `mica serve` instance.

use std::fmt;
use std::io::{Read, Write};
use std::net::{Ipv6Addr, TcpStream, ToSocketAddrs};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde::Serialize;
use serde::de::DeserializeOwned;

use crate::commands::CommandError;

#[path = "client_url.rs"]
mod url;
#[cfg(test)]
use url::authority_host;
use url::{parse_authority, plaintext_transport_sensitive, validate_no_control};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const IO_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_RESPONSE_SIZE: usize = 64 * 1024 * 1024;

static MULTIPART_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Blocking HTTP/1.1 client bound to one Mica server base URL.
#[derive(Clone)]
pub struct RemoteClient {
    base_url: String,
    host_header: String,
    address: String,
    base_path: String,
    token: Option<String>,
}

impl fmt::Debug for RemoteClient {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("RemoteClient")
            .field("base_url", &self.base_url)
            .field("host_header", &self.host_header)
            .field("address", &self.address)
            .field("base_path", &self.base_path)
            .field("token", &self.token.as_ref().map(|_| "***".to_owned()))
            .finish()
    }
}

impl RemoteClient {
    /// Build a client from an `http://host[:port][/base]` URL and optional bearer token.
    pub fn new(url: &str, token: Option<String>) -> Result<Self, CommandError> {
        let trimmed = url.trim();
        validate_no_control("server URL", trimmed)?;
        let rest = trimmed.strip_prefix("http://").ok_or_else(|| {
            CommandError::usage(format!(
                "unsupported server URL (expected http://host:port): {trimmed}"
            ))
        })?;
        let (authority, base_path) = match rest.split_once('/') {
            Some((authority, base)) => {
                let base = base.trim_end_matches('/');
                let path = if base.is_empty() {
                    String::new()
                } else {
                    format!("/{base}")
                };
                (authority, path)
            }
            None => (rest, String::new()),
        };
        validate_no_control("Host", authority)?;
        validate_no_control("base path", &base_path)?;
        if authority.is_empty() {
            return Err(CommandError::usage(format!(
                "invalid server URL (expected http://host:port): {trimmed}"
            )));
        }
        if authority.contains('@') {
            return Err(CommandError::usage(
                "server URL must not contain userinfo (user@host is not supported)",
            ));
        }
        let (host, port, host_header) = parse_authority(authority, trimmed)?;
        let address = match host.parse::<Ipv6Addr>() {
            Ok(_) => format!("[{host}]:{port}"),
            Err(_) => format!("{host}:{port}"),
        };
        let token = token.filter(|value| !value.trim().is_empty());
        if let Some(token) = &token {
            validate_no_control("API token", token)?;
        }
        if plaintext_transport_sensitive(&host) {
            eprintln!(
                "mica: warning: sending API token over plaintext HTTP to {authority}; \
                 use a loopback or Tailscale address or terminate TLS in front of the server"
            );
        }
        Ok(Self {
            base_url: trimmed.to_owned(),
            host_header,
            address,
            base_path,
            token,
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
        let payload = body.unwrap_or_default().as_bytes();
        let content_type = body.is_some().then_some("application/json");
        self.request_raw(method, path, content_type, payload)
    }

    /// Send multipart/form-data with one or more uploaded files.
    pub fn post_multipart(
        &self,
        path: &str,
        files: &[(String, String, Vec<u8>)],
    ) -> Result<String, CommandError> {
        if files.is_empty() {
            return Err(CommandError::usage(
                "multipart upload requires at least one file",
            ));
        }
        let counter = MULTIPART_COUNTER.fetch_add(1, Ordering::Relaxed);
        let boundary = format!("----MicaBoundary{counter:016x}");
        let mut body = Vec::new();
        for (filename, content_type, bytes) in files {
            let safe_name = filename.replace(['\r', '\n', '"'], "_").replace('\\', "_");
            body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
            body.extend_from_slice(
                format!(
                    "Content-Disposition: form-data; name=\"file\"; filename=\"{safe_name}\"\r\n"
                )
                .as_bytes(),
            );
            body.extend_from_slice(format!("Content-Type: {content_type}\r\n\r\n").as_bytes());
            body.extend_from_slice(bytes);
            body.extend_from_slice(b"\r\n");
        }
        body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
        let content_type = format!("multipart/form-data; boundary={boundary}");
        self.request_raw("POST", path, Some(&content_type), &body)
    }

    fn request_raw(
        &self,
        method: &str,
        path: &str,
        content_type: Option<&str>,
        payload: &[u8],
    ) -> Result<String, CommandError> {
        validate_no_control("HTTP method", method)?;
        validate_no_control("request path", path)?;
        validate_no_control("Host", &self.host_header)?;
        if let Some(token) = &self.token {
            validate_no_control("API token", token)?;
        }
        if let Some(content_type) = content_type {
            validate_no_control("Content-Type", content_type)?;
        }
        let full_path = format!("{}{}", self.base_path, path);
        validate_no_control("request path", &full_path)?;
        let mut stream = self.connect()?;
        stream
            .set_read_timeout(Some(IO_TIMEOUT))
            .map_err(|err| CommandError::unavailable(format!("cannot set read timeout: {err}")))?;
        stream
            .set_write_timeout(Some(IO_TIMEOUT))
            .map_err(|err| CommandError::unavailable(format!("cannot set write timeout: {err}")))?;
        let mut head = format!(
            "{method} {full_path} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n",
            self.host_header
        );
        if let Some(token) = &self.token {
            head.push_str(&format!("Authorization: Bearer {token}\r\n"));
        }
        if let Some(content_type) = content_type {
            head.push_str(&format!("Content-Type: {content_type}\r\n"));
        }
        head.push_str(&format!("Content-Length: {}\r\n\r\n", payload.len()));
        stream
            .write_all(head.as_bytes())
            .and_then(|()| stream.write_all(payload))
            .map_err(|err| CommandError::unavailable(format!("cannot send request: {err}")))?;
        let raw = read_limited(&mut stream, MAX_RESPONSE_SIZE)
            .map_err(|err| CommandError::unavailable(format!("cannot read response: {err}")))?;
        parse_response(&raw)
    }

    fn connect(&self) -> Result<TcpStream, CommandError> {
        let addrs = self.address.to_socket_addrs().map_err(|err| {
            CommandError::unavailable(format!("cannot resolve {}: {err}", self.base_url))
        })?;
        let mut last_error = None;
        for addr in addrs {
            match TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT) {
                Ok(stream) => return Ok(stream),
                Err(err) => last_error = Some(err),
            }
        }
        Err(CommandError::unavailable(format!(
            "cannot connect to {}: {}",
            self.base_url,
            last_error
                .map(|err| err.to_string())
                .unwrap_or_else(|| "no addresses resolved".to_owned())
        )))
    }
}

fn parse_json<Resp: DeserializeOwned>(text: &str) -> Result<Resp, CommandError> {
    serde_json::from_str(text)
        .map_err(|err| CommandError::unavailable(format!("cannot parse server response: {err}")))
}

fn read_limited<R: Read>(reader: &mut R, limit: usize) -> std::io::Result<Vec<u8>> {
    let mut out = Vec::new();
    let mut buffer = [0u8; 8192];
    loop {
        let read = reader.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        if out.len().saturating_add(read) > limit {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                format!("response exceeds {limit} bytes"),
            ));
        }
        out.extend_from_slice(&buffer[..read]);
    }
    Ok(out)
}

/// Map a non-2xx HTTP status code to its CLI error category.
pub(crate) fn error_kind_from_http_status(status: u16) -> crate::commands::ErrorKind {
    use crate::commands::ErrorKind;
    match status {
        400 => ErrorKind::Usage,
        401 | 403 => ErrorKind::Auth,
        404 => ErrorKind::NotFound,
        409 => ErrorKind::Conflict,
        500..=599 => ErrorKind::Unavailable,
        _ => ErrorKind::Generic,
    }
}

fn parse_response(raw: &[u8]) -> Result<String, CommandError> {
    let split = raw
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .ok_or_else(|| CommandError::unavailable("malformed HTTP response from server"))?;
    let head = String::from_utf8_lossy(&raw[..split]);
    let status = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or_else(|| CommandError::unavailable("missing HTTP status in server response"))?;
    let body_bytes = &raw[split + 4..];
    let decoded = if head
        .to_ascii_lowercase()
        .contains("transfer-encoding: chunked")
    {
        decode_chunked(body_bytes)?
    } else {
        body_bytes.to_vec()
    };
    if decoded.len() > MAX_RESPONSE_SIZE {
        return Err(CommandError::unavailable(format!(
            "server response exceeds {MAX_RESPONSE_SIZE} bytes"
        )));
    }
    let body = String::from_utf8_lossy(&decoded).into_owned();
    if !(200..300).contains(&status) {
        return Err(CommandError::with_kind(
            error_kind_from_http_status(status),
            format!("server returned {status}: {}", sanitize_terminal(&body)),
        ));
    }
    Ok(body)
}

fn sanitize_terminal(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\u{1b}' {
            match chars.peek() {
                Some('[') => {
                    chars.next();
                    for next in chars.by_ref() {
                        if ('@'..='~').contains(&next) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    chars.next();
                    for next in chars.by_ref() {
                        if next == '\u{7}' {
                            break;
                        }
                    }
                }
                _ => {}
            }
            continue;
        }
        if ch.is_control() {
            if matches!(ch, '\n' | '\r' | '\t') {
                out.push(' ');
            }
            continue;
        }
        out.push(ch);
    }
    out.trim().to_owned()
}

/// Decode an HTTP/1.1 chunked body without slicing string data by arbitrary offsets.
fn decode_chunked(raw: &[u8]) -> Result<Vec<u8>, CommandError> {
    let mut out = Vec::new();
    let mut rest = raw;
    loop {
        let Some(split) = rest.windows(2).position(|window| window == b"\r\n") else {
            return Err(CommandError::unavailable(
                "malformed chunked response: missing chunk size line",
            ));
        };
        let size_line = String::from_utf8_lossy(&rest[..split]);
        let size_text = size_line.split(';').next().unwrap_or_default().trim();
        if size_text.is_empty() || !size_text.chars().all(|ch| ch.is_ascii_hexdigit()) {
            return Err(CommandError::unavailable(format!(
                "malformed chunked response: invalid chunk size `{size_text}`"
            )));
        }
        let size = usize::from_str_radix(size_text, 16).map_err(|_| {
            CommandError::unavailable("malformed chunked response: invalid chunk size")
        })?;
        let start = split + 2;
        if size == 0 {
            let mut tail = &rest[start..];
            if tail.starts_with(b"\r\n") {
                tail = &tail[2..];
            }
            while !tail.is_empty() {
                let Some(end) = tail.windows(2).position(|window| window == b"\r\n") else {
                    return Err(CommandError::unavailable(
                        "malformed chunked response: truncated trailer",
                    ));
                };
                let line = &tail[..end];
                tail = &tail[end + 2..];
                if line.is_empty() {
                    break;
                }
            }
            if !tail.is_empty() {
                return Err(CommandError::unavailable(
                    "malformed chunked response: trailing data after terminator",
                ));
            }
            return Ok(out);
        }
        if rest.len() < start + size + 2 {
            return Err(CommandError::unavailable(
                "malformed chunked response: truncated chunk body",
            ));
        }
        out.extend_from_slice(&rest[start..start + size]);
        if out.len() > MAX_RESPONSE_SIZE {
            return Err(CommandError::unavailable(format!(
                "server response exceeds {MAX_RESPONSE_SIZE} bytes"
            )));
        }
        let after = &rest[start + size..];
        if !after.starts_with(b"\r\n") {
            return Err(CommandError::unavailable(
                "malformed chunked response: missing CRLF after chunk",
            ));
        }
        rest = &after[2..];
    }
}

#[cfg(test)]
#[path = "client_tests.rs"]
mod tests;
