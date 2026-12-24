//! Zero-dependency RFC 7578 `multipart/form-data` parser for attachment uploads.

use super::ApiError;

/// One uploaded file part extracted from a multipart body.
pub(super) struct MultipartFile {
    pub filename: Option<String>,
    pub content_type: Option<String>,
    pub bytes: Vec<u8>,
}

struct RawPart {
    name: Option<String>,
    filename: Option<String>,
    content_type: Option<String>,
    bytes: Vec<u8>,
}

/// Parse every file part from a `multipart/form-data` request body.
pub(super) fn parse_multipart_files(
    content_type: &str,
    body: &[u8],
) -> Result<Vec<MultipartFile>, ApiError> {
    let boundary = extract_boundary(content_type)?;
    let delimiter = format!("--{boundary}");
    let starts = find_occurrences(body, delimiter.as_bytes());
    if starts.is_empty() {
        return Err(ApiError::bad_request(
            "multipart boundary not found in body",
        ));
    }
    let mut parts = Vec::new();
    for (index, start) in starts.iter().enumerate() {
        let seg_start = start + delimiter.len();
        let seg_end = starts.get(index + 1).copied().unwrap_or(body.len());
        let slice = &body[seg_start..seg_end];
        if slice.starts_with(b"--") {
            break;
        }
        let slice = strip_line_break_edges(slice);
        let Some(part) = parse_part(slice)? else {
            continue;
        };
        parts.push(part);
    }
    let files: Vec<MultipartFile> = parts
        .into_iter()
        .filter(|part| part.filename.is_some() || part.name.as_deref() == Some("file"))
        .map(|part| MultipartFile {
            filename: part.filename,
            content_type: part.content_type,
            bytes: part.bytes,
        })
        .collect();
    if files.is_empty() {
        return Err(ApiError::bad_request("multipart body has no file part"));
    }
    Ok(files)
}

fn extract_boundary(content_type: &str) -> Result<String, ApiError> {
    let mut segments = content_type.split(';');
    let mime = segments.next().unwrap_or_default().trim();
    if !mime.eq_ignore_ascii_case("multipart/form-data") {
        return Err(ApiError::bad_request(
            "expected Content-Type: multipart/form-data",
        ));
    }
    for segment in segments {
        let Some((key, value)) = segment.trim().split_once('=') else {
            continue;
        };
        if !key.trim().eq_ignore_ascii_case("boundary") {
            continue;
        }
        let boundary = value.trim().trim_matches('"');
        if !boundary.is_empty() {
            return Ok(boundary.to_owned());
        }
    }
    Err(ApiError::bad_request("multipart boundary is missing"))
}

/// Find boundary delimiters anchored at the body start or after a line break.
fn find_occurrences(haystack: &[u8], needle: &[u8]) -> Vec<usize> {
    let mut starts = Vec::new();
    if needle.is_empty() {
        return starts;
    }
    let mut cursor = 0;
    while cursor + needle.len() <= haystack.len() {
        match haystack[cursor..]
            .windows(needle.len())
            .position(|window| window == needle)
        {
            Some(offset) => {
                let position = cursor + offset;
                cursor = position + needle.len();
                if position == 0 || haystack[position - 1] == b'\n' {
                    starts.push(position);
                }
            }
            None => break,
        }
    }
    starts
}

fn strip_line_break_edges(mut slice: &[u8]) -> &[u8] {
    if let Some(rest) = slice.strip_prefix(b"\r\n") {
        slice = rest;
    } else if let Some(rest) = slice.strip_prefix(b"\n") {
        slice = rest;
    }
    if let Some(rest) = slice.strip_suffix(b"\r\n") {
        slice = rest;
    } else if let Some(rest) = slice.strip_suffix(b"\n") {
        slice = rest;
    }
    slice
}

fn parse_part(slice: &[u8]) -> Result<Option<RawPart>, ApiError> {
    let Some((headers_bytes, body)) = split_headers(slice) else {
        return Err(ApiError::bad_request("malformed multipart part"));
    };
    let headers = String::from_utf8_lossy(headers_bytes);
    let mut name = None;
    let mut filename = None;
    let mut filename_star = None;
    let mut content_type = None;
    for line in headers.lines() {
        let line = line.trim_end_matches('\r');
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let key = key.trim().to_ascii_lowercase();
        let value = value.trim();
        if key == "content-disposition" {
            for (param, raw) in parse_params(value) {
                match param.as_str() {
                    "name" => name = Some(raw),
                    "filename" => filename = Some(raw),
                    "filename*" => filename_star = decode_ext_value(&raw),
                    _ => {}
                }
            }
        } else if key == "content-type" {
            content_type = Some(value.to_owned());
        }
    }
    let filename = filename_star.or(filename);
    if filename.is_none() && name.as_deref() != Some("file") {
        return Ok(None);
    }
    Ok(Some(RawPart {
        name,
        filename,
        content_type,
        bytes: body.to_vec(),
    }))
}

fn split_headers(slice: &[u8]) -> Option<(&[u8], &[u8])> {
    if let Some(index) = find_subslice(slice, b"\r\n\r\n") {
        return Some((&slice[..index], &slice[index + 4..]));
    }
    if let Some(index) = find_subslice(slice, b"\n\n") {
        return Some((&slice[..index], &slice[index + 2..]));
    }
    None
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

/// Parse `key=value; key="quoted"` header parameters into lowercase-keyed pairs.
fn parse_params(raw: &str) -> Vec<(String, String)> {
    let mut params = Vec::new();
    let mut rest = raw.split_once(';').map(|(_, tail)| tail).unwrap_or("");
    loop {
        rest = rest.trim_start_matches([';', ' ', '\t']);
        if rest.is_empty() {
            break;
        }
        let Some((key, tail)) = rest.split_once('=') else {
            break;
        };
        let key = key.trim().to_ascii_lowercase();
        let tail = tail.trim_start();
        let (value, next) = if let Some(quoted) = tail.strip_prefix('"') {
            match quoted.find('"') {
                Some(end) => (quoted[..end].to_owned(), &quoted[end + 1..]),
                None => (quoted.to_owned(), ""),
            }
        } else {
            match tail.find(';') {
                Some(end) => (tail[..end].trim().to_owned(), &tail[end..]),
                None => (tail.trim().to_owned(), ""),
            }
        };
        params.push((key, value));
        rest = next;
    }
    params
}

fn decode_ext_value(raw: &str) -> Option<String> {
    let (charset, rest) = raw.split_once('\'')?;
    if !charset.eq_ignore_ascii_case("utf-8") {
        return None;
    }
    let (_, encoded) = rest.split_once('\'')?;
    let bytes = percent_decode_bytes(encoded);
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

fn percent_decode_bytes(raw: &str) -> Vec<u8> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let high = hex_value(bytes[index + 1]);
            let low = hex_value(bytes[index + 2]);
            if let (Some(high), Some(low)) = (high, low) {
                out.push((high << 4) | low);
                index += 3;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    out
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}
