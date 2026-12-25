//! Query-string parsing helpers shared by note and search endpoints.

use mica_core::strip_tag_prefix;

fn normalize_tag(raw: &str) -> Option<String> {
    let tag = strip_tag_prefix(raw.trim());
    (!tag.is_empty()).then(|| tag.to_owned())
}

pub(super) fn query_tags(raw: &str) -> Vec<String> {
    let mut tags = Vec::new();
    for pair in raw.split('&') {
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        let key = decode_query_component(key);
        let value = decode_query_component(value);
        if key == "tag" || key == "tags" {
            for part in value.split(',') {
                if let Some(tag) = normalize_tag(part) {
                    tags.push(tag);
                }
            }
        }
    }
    tags
}

fn decode_query_component(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'+' => {
                out.push(b' ');
                index += 1;
            }
            b'%' if index + 2 < bytes.len() => {
                let hex = |byte: u8| match byte {
                    b'0'..=b'9' => Some(byte - b'0'),
                    b'a'..=b'f' => Some(byte - b'a' + 10),
                    b'A'..=b'F' => Some(byte - b'A' + 10),
                    _ => None,
                };
                if let (Some(high), Some(low)) = (hex(bytes[index + 1]), hex(bytes[index + 2])) {
                    out.push((high << 4) | low);
                    index += 3;
                } else {
                    out.push(bytes[index]);
                    index += 1;
                }
            }
            byte => {
                out.push(byte);
                index += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}
