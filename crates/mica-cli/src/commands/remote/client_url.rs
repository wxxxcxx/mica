//! URL parsing and header validation helpers for the remote HTTP client.

use std::net::{IpAddr, Ipv6Addr};

use crate::commands::CommandError;

pub(crate) fn validate_no_control(label: &str, value: &str) -> Result<(), CommandError> {
    if value
        .chars()
        .any(|ch| ch == '\r' || ch == '\n' || ch.is_control())
    {
        return Err(CommandError::failure(format!(
            "invalid {label}: must not contain CR, LF or control characters"
        )));
    }
    Ok(())
}

pub(crate) fn parse_port(raw: &str, url: &str) -> Result<u16, CommandError> {
    if raw.is_empty() || !raw.chars().all(|ch| ch.is_ascii_digit()) {
        return Err(CommandError::failure(format!(
            "invalid port in server URL: {url}"
        )));
    }
    let port = raw
        .parse::<u16>()
        .map_err(|_| CommandError::failure(format!("invalid port in server URL: {url}")))?;
    if port == 0 {
        return Err(CommandError::failure(format!(
            "invalid port in server URL: {url}"
        )));
    }
    Ok(port)
}

pub(crate) fn parse_authority(
    authority: &str,
    url: &str,
) -> Result<(String, u16, String), CommandError> {
    if let Some(rest) = authority.strip_prefix('[') {
        let Some((host, after)) = rest.split_once(']') else {
            return Err(CommandError::failure(format!(
                "invalid IPv6 host in server URL: {url}"
            )));
        };
        if host.parse::<Ipv6Addr>().is_err() {
            return Err(CommandError::failure(format!(
                "invalid IPv6 host in server URL: {url}"
            )));
        }
        let port = if after.is_empty() {
            80
        } else if let Some(raw_port) = after.strip_prefix(':') {
            parse_port(raw_port, url)?
        } else {
            return Err(CommandError::failure(format!(
                "invalid server URL authority: {authority}"
            )));
        };
        return Ok((host.to_owned(), port, authority.to_owned()));
    }
    if authority.matches(':').count() > 1 {
        return Err(CommandError::failure(format!(
            "IPv6 hosts must be enclosed in brackets: {url}"
        )));
    }
    let (host, port) = match authority.split_once(':') {
        Some((host, raw_port)) => (host, parse_port(raw_port, url)?),
        None => (authority, 80),
    };
    if host.is_empty() || host.chars().any(char::is_whitespace) {
        return Err(CommandError::failure(format!(
            "invalid server URL (expected http://host:port): {url}"
        )));
    }
    Ok((host.to_owned(), port, authority.to_owned()))
}

#[cfg(test)]
pub(crate) fn authority_host(authority: &str) -> &str {
    if let Some(rest) = authority.strip_prefix('[') {
        return rest.split(']').next().unwrap_or(rest);
    }
    authority.split(':').next().unwrap_or(authority)
}

pub(crate) fn plaintext_transport_sensitive(host: &str) -> bool {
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
