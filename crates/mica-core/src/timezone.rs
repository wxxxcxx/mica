//! IANA time zone validation and UTC offset lookup backed by system TZif files.

use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::error::MicaError;
use crate::templates::TemplateLocale;

const ZONEINFO_DIRS: [&str; 3] = [
    "/usr/share/zoneinfo",
    "/usr/lib/zoneinfo",
    "/usr/share/lib/zoneinfo",
];

/// Validate an IANA time zone name such as `Asia/Shanghai` or `UTC`.
pub fn validate_timezone(tz: &str) -> Result<(), MicaError> {
    zoneinfo_path(tz).map(|_| ())
}

/// Parse a vault locale string (`zh-CN`, `zh`, `en`, `en-US`) into a template locale.
pub fn parse_vault_locale(raw: &str) -> Result<TemplateLocale, MicaError> {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.starts_with("zh") {
        Ok(TemplateLocale::Zh)
    } else if lower.starts_with("en") {
        Ok(TemplateLocale::En)
    } else {
        Err(MicaError::InvalidOperation(format!(
            "invalid locale: {raw} (expected zh-CN or en)"
        )))
    }
}

/// Canonical config string for a template locale.
pub fn vault_locale_str(locale: TemplateLocale) -> &'static str {
    match locale {
        TemplateLocale::Zh => "zh-CN",
        TemplateLocale::En => "en",
    }
}

fn zoneinfo_path(tz: &str) -> Result<PathBuf, MicaError> {
    let trimmed = tz.trim();
    if trimmed.is_empty() {
        return Err(invalid_timezone(tz));
    }
    let path = Path::new(trimmed);
    if path.is_absolute() {
        return Err(invalid_timezone(tz));
    }
    let mut safe = true;
    let mut parts = 0usize;
    for component in path.components() {
        match component {
            Component::Normal(part) => {
                parts += 1;
                let text = part.to_string_lossy();
                if text.is_empty() || text.starts_with('.') || text.contains('\\') {
                    safe = false;
                    break;
                }
            }
            _ => {
                safe = false;
                break;
            }
        }
    }
    if !safe || parts == 0 {
        return Err(invalid_timezone(tz));
    }
    for base in ZONEINFO_DIRS {
        let candidate = Path::new(base).join(trimmed);
        if candidate.is_file() {
            return Ok(candidate);
        }
    }
    Err(invalid_timezone(tz))
}

fn invalid_timezone(tz: &str) -> MicaError {
    MicaError::InvalidOperation(format!(
        "invalid timezone: {tz} (expected an IANA name like Asia/Shanghai)"
    ))
}

/// Look up the UTC offset in minutes for `tz` at a UTC Unix timestamp in seconds.
pub fn timezone_offset_minutes_at(tz: &str, unix_seconds: i64) -> Result<i32, MicaError> {
    let path = zoneinfo_path(tz)?;
    let data = fs::read(&path).map_err(|source| MicaError::Io { path, source })?;
    parse_tzif_offset(&data, unix_seconds).ok_or_else(|| invalid_timezone(tz))
}

/// Look up the UTC offset in minutes for `tz` at a system time.
pub fn timezone_offset_minutes(tz: &str, time: SystemTime) -> Result<i32, MicaError> {
    timezone_offset_minutes_at(tz, system_time_seconds(time))
}

fn system_time_seconds(time: SystemTime) -> i64 {
    match time.duration_since(UNIX_EPOCH) {
        Ok(duration) => i64::try_from(duration.as_secs()).unwrap_or(i64::MAX),
        Err(err) => -i64::try_from(err.duration().as_secs()).unwrap_or(i64::MAX),
    }
}

fn parse_tzif_offset(data: &[u8], unix_seconds: i64) -> Option<i32> {
    if data.len() < 44 || &data[..4] != b"TZif" {
        return None;
    }
    let version = data[4];
    let counts = |offset: usize| -> Option<[usize; 6]> {
        let mut out = [0usize; 6];
        for (index, slot) in out.iter_mut().enumerate() {
            let start = offset + 20 + index * 4;
            let raw = data.get(start..start + 4)?;
            *slot = u32::from_be_bytes([raw[0], raw[1], raw[2], raw[3]]) as usize;
        }
        Some(out)
    };
    let first = counts(0)?;
    let (block_pos, time_size) = if version == b'2' || version == b'3' || version == b'4' {
        let first_size = block_size(&first, 4)?;
        let second_header = 44 + first_size;
        if data.get(second_header..second_header + 4)? != b"TZif" {
            return None;
        }
        (second_header, 8)
    } else {
        (0, 4)
    };
    let counts = counts(block_pos)?;
    let body_start = block_pos + 44;
    let timecnt = counts[3];
    let typecnt = counts[4];
    if typecnt == 0 {
        return None;
    }
    let transitions_bytes = timecnt.checked_mul(time_size)?;
    let type_indices_start = body_start.checked_add(transitions_bytes)?;
    let types_start = type_indices_start.checked_add(timecnt)?;
    let info_end = types_start.checked_add(typecnt.checked_mul(6)?)?;
    if info_end > data.len() {
        return None;
    }
    let mut transitions = Vec::with_capacity(timecnt);
    for index in 0..timecnt {
        let start = body_start + index * time_size;
        let ts = if time_size == 8 {
            let raw: [u8; 8] = data.get(start..start + 8)?.try_into().ok()?;
            i64::from_be_bytes(raw)
        } else {
            let raw: [u8; 4] = data.get(start..start + 4)?.try_into().ok()?;
            i64::from(i32::from_be_bytes(raw))
        };
        let type_index = usize::from(*data.get(type_indices_start + index)?);
        if type_index >= typecnt {
            return None;
        }
        transitions.push((ts, type_index));
    }
    let mut offsets = Vec::with_capacity(typecnt);
    let mut is_dst = Vec::with_capacity(typecnt);
    for index in 0..typecnt {
        let start = types_start + index * 6;
        let raw: [u8; 4] = data.get(start..start + 4)?.try_into().ok()?;
        offsets.push(i32::from_be_bytes(raw) / 60);
        is_dst.push(*data.get(start + 4)? != 0);
    }
    let offset_for = |type_index: usize| offsets.get(type_index).copied();
    if transitions.is_empty() {
        return offset_for(0);
    }
    let position = transitions.partition_point(|(ts, _)| *ts <= unix_seconds);
    if position == 0 {
        let standard = is_dst.iter().position(|dst| !*dst).unwrap_or(0);
        return offset_for(standard);
    }
    offset_for(transitions[position - 1].1)
}

fn block_size(counts: &[usize; 6], time_size: usize) -> Option<usize> {
    let [isutcnt, isstdcnt, leapcnt, timecnt, typecnt, charcnt] = *counts;
    let mut size = timecnt.checked_mul(time_size)?;
    size = size.checked_add(timecnt)?;
    size = size.checked_add(typecnt.checked_mul(6)?)?;
    size = size.checked_add(charcnt)?;
    size = size.checked_add(leapcnt.checked_mul(time_size + 4)?)?;
    size = size.checked_add(isstdcnt)?;
    size = size.checked_add(isutcnt)?;
    Some(size)
}

/// Convert a UTC ISO 8601 timestamp (`YYYY-MM-DDTHH:MM:SSZ`) into a system time.
pub fn parse_utc_iso(raw: &str) -> Option<SystemTime> {
    let trimmed = raw.trim();
    let date = trimmed.get(..10)?;
    let mut date_parts = date.split('-');
    let year = date_parts.next()?.parse::<i64>().ok()?;
    let month = date_parts.next()?.parse::<i64>().ok()?;
    let day = date_parts.next()?.parse::<i64>().ok()?;
    if date_parts.next().is_some() || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let (hour, minute, second) = match trimmed.get(10..) {
        None => (0i64, 0i64, 0i64),
        Some(rest) => {
            let rest = rest.trim_start_matches(['T', ' ']).trim_end_matches('Z');
            if rest.is_empty() {
                (0, 0, 0)
            } else {
                let mut parts = rest.split(':');
                let hour = parts.next()?.parse::<i64>().ok()?;
                let minute = parts.next()?.parse::<i64>().ok()?;
                let second = parts.next().unwrap_or("0").parse::<i64>().ok()?;
                if !(0..24).contains(&hour)
                    || !(0..60).contains(&minute)
                    || !(0..60).contains(&second)
                {
                    return None;
                }
                (hour, minute, second)
            }
        }
    };
    let days = days_from_civil(year, month, day);
    let secs = days
        .checked_mul(86_400)?
        .checked_add(hour * 3600 + minute * 60 + second)?;
    if secs >= 0 {
        Some(UNIX_EPOCH + std::time::Duration::from_secs(secs as u64))
    } else {
        UNIX_EPOCH.checked_sub(std::time::Duration::from_secs(secs.unsigned_abs()))
    }
}

/// Format a UTC ISO timestamp in a vault time zone using the template date format tokens.
pub fn format_utc_in_timezone(raw: &str, tz: &str, fmt: &str) -> Option<String> {
    let time = parse_utc_iso(raw)?;
    format_system_time_in_timezone(time, tz, fmt).ok()
}

/// Format a system time as local wall clock in `tz` using template date tokens.
pub fn format_system_time_in_timezone(
    time: SystemTime,
    tz: &str,
    fmt: &str,
) -> Result<String, MicaError> {
    let offset = timezone_offset_minutes(tz, time)?;
    let dt = crate::templates::TemplateDateTime::from_system_time_offset(time, offset);
    Ok(crate::templates::format_date(dt, fmt))
}

/// Return the local calendar date (`YYYY-MM-DD`) of a UTC ISO timestamp in `tz`.
pub fn local_date_in_timezone(raw: &str, tz: &str) -> Option<String> {
    format_utc_in_timezone(raw, tz, "YYYY-MM-DD")
}

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = year - i64::from(month <= 2);
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let yoe = year - era * 400;
    let mp = month + if month > 2 { -3 } else { 9 };
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, UNIX_EPOCH};

    use super::{parse_utc_iso, timezone_offset_minutes_at, validate_timezone};

    #[test]
    fn validates_iana_names_and_rejects_traversal() {
        assert!(validate_timezone("UTC").is_ok());
        assert!(validate_timezone("Asia/Shanghai").is_ok());
        assert!(validate_timezone("America/New_York").is_ok());
        assert!(validate_timezone("").is_err());
        assert!(validate_timezone("../etc/passwd").is_err());
        assert!(validate_timezone("/etc/passwd").is_err());
        assert!(validate_timezone("Mars/Olympus").is_err());
    }

    #[test]
    fn computes_offsets_with_daylight_saving() {
        let winter = 1_735_689_600i64; // 2025-01-01T00:00:00Z
        let summer = 1_751_328_000i64; // 2025-07-01T00:00:00Z
        assert_eq!(timezone_offset_minutes_at("UTC", winter).unwrap(), 0);
        assert_eq!(
            timezone_offset_minutes_at("Asia/Shanghai", winter).unwrap(),
            480
        );
        assert_eq!(
            timezone_offset_minutes_at("America/New_York", winter).unwrap(),
            -300
        );
        assert_eq!(
            timezone_offset_minutes_at("America/New_York", summer).unwrap(),
            -240
        );
    }

    #[test]
    fn parses_utc_iso_timestamps() {
        assert_eq!(parse_utc_iso("1970-01-01T00:00:00Z"), Some(UNIX_EPOCH));
        assert_eq!(
            parse_utc_iso("1970-01-01T00:00:01Z"),
            Some(UNIX_EPOCH + Duration::from_secs(1))
        );
        assert!(parse_utc_iso("not-a-date").is_none());
    }
}
