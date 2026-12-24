//! Pure, zero-dependency template variable expansion and date helpers.

use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// Broken-down local date-time used for template variables.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TemplateDateTime {
    pub year: i32,
    pub month: u8,
    pub day: u8,
    pub hour: u8,
    pub minute: u8,
    pub second: u8,
}

impl Default for TemplateDateTime {
    fn default() -> Self {
        Self::from_ymd_hms(1970, 1, 1, 0, 0, 0)
    }
}

impl TemplateDateTime {
    /// Build a date-time from explicit calendar fields.
    pub fn from_ymd_hms(year: i32, month: u8, day: u8, hour: u8, minute: u8, second: u8) -> Self {
        Self {
            year,
            month,
            day,
            hour,
            minute,
            second,
        }
    }

    /// Convert a system time plus a UTC offset in minutes into local calendar fields.
    pub fn from_system_time_offset(time: SystemTime, offset_minutes: i32) -> Self {
        let seconds = match time.duration_since(UNIX_EPOCH) {
            Ok(duration) => i64::try_from(duration.as_secs()).unwrap_or(i64::MAX),
            Err(err) => -i64::try_from(err.duration().as_secs()).unwrap_or(i64::MAX),
        };
        let shifted = seconds.saturating_add(i64::from(offset_minutes) * 60);
        let days = shifted.div_euclid(86_400);
        let of_day = shifted.rem_euclid(86_400);
        let (year, month, day) = civil_from_days(days);
        Self {
            year: i32::try_from(year).unwrap_or(i32::MAX),
            month: u8::try_from(month).unwrap_or(1),
            day: u8::try_from(day).unwrap_or(1),
            hour: u8::try_from(of_day / 3600).unwrap_or(0),
            minute: u8::try_from((of_day % 3600) / 60).unwrap_or(0),
            second: u8::try_from(of_day % 60).unwrap_or(0),
        }
    }
}

/// Template weekday locale.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TemplateLocale {
    #[default]
    En,
    Zh,
}

/// Values available to template variable expansion.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VarValues {
    pub now: TemplateDateTime,
    pub locale: TemplateLocale,
    pub title: Option<String>,
    pub filename: Option<String>,
    pub folder: Option<String>,
    pub clipboard: Option<String>,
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

fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if month <= 2 { year + 1 } else { year };
    (year, month, day)
}

fn is_leap_year(year: i32) -> bool {
    (year % 4 == 0 && year % 100 != 0) || year % 400 == 0
}

fn days_in_month(year: i32, month: u8) -> u8 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if is_leap_year(year) => 29,
        2 => 28,
        _ => 30,
    }
}

/// Shift a date-time by `amount` units: `d` days, `w` weeks, `m` months or `y` years.
pub fn add_offset(dt: TemplateDateTime, amount: i32, unit: char) -> TemplateDateTime {
    match unit {
        'd' | 'w' => {
            let days = i64::from(amount) * if unit == 'w' { 7 } else { 1 };
            let shifted =
                days_from_civil(i64::from(dt.year), i64::from(dt.month), i64::from(dt.day))
                    .saturating_add(days);
            let (year, month, day) = civil_from_days(shifted);
            TemplateDateTime {
                year: i32::try_from(year).unwrap_or(dt.year),
                month: u8::try_from(month).unwrap_or(dt.month),
                day: u8::try_from(day).unwrap_or(dt.day),
                ..dt
            }
        }
        'm' => {
            let total = i64::from(dt.year) * 12 + i64::from(dt.month) - 1 + i64::from(amount);
            let year = i32::try_from(total.div_euclid(12)).unwrap_or(dt.year);
            let month = u8::try_from(total.rem_euclid(12) + 1).unwrap_or(dt.month);
            let day = dt.day.min(days_in_month(year, month));
            TemplateDateTime {
                year,
                month,
                day,
                ..dt
            }
        }
        'y' => {
            let year = dt.year.saturating_add(amount);
            let day = dt.day.min(days_in_month(year, dt.month));
            TemplateDateTime { year, day, ..dt }
        }
        _ => dt,
    }
}

/// ISO 8601 week number (1..=53) for a Gregorian calendar date.
pub fn iso_week(year: i32, month: u8, day: u8) -> u8 {
    let days = days_from_civil(i64::from(year), i64::from(month), i64::from(day));
    let weekday = (days + 3).rem_euclid(7) + 1;
    let thursday = days + (4 - weekday);
    let (iso_year, _, _) = civil_from_days(thursday);
    let jan4 = days_from_civil(iso_year, 1, 4);
    let jan4_weekday = (jan4 + 3).rem_euclid(7) + 1;
    let week1_monday = jan4 - (jan4_weekday - 1);
    let week = (thursday - week1_monday) / 7 + 1;
    u8::try_from(week.clamp(1, 53)).unwrap_or(1)
}

/// Localized weekday name for a Gregorian calendar date.
pub fn weekday_name(year: i32, month: u8, day: u8, locale: TemplateLocale) -> &'static str {
    let days = days_from_civil(i64::from(year), i64::from(month), i64::from(day));
    let index = (days + 3).rem_euclid(7) as usize;
    match locale {
        TemplateLocale::En => [
            "Monday",
            "Tuesday",
            "Wednesday",
            "Thursday",
            "Friday",
            "Saturday",
            "Sunday",
        ][index],
        TemplateLocale::Zh => [
            "星期一",
            "星期二",
            "星期三",
            "星期四",
            "星期五",
            "星期六",
            "星期日",
        ][index],
    }
}

/// Format a date-time using `YYYY`/`YY`/`MM`/`DD`/`HH`/`mm`/`ss` tokens or strftime `%` codes.
pub fn format_date(dt: TemplateDateTime, fmt: &str) -> String {
    let mut out = String::new();
    let mut rest = fmt;
    while !rest.is_empty() {
        if let Some(after) = rest.strip_prefix('%') {
            let mut chars = after.chars();
            if let Some(code) = chars.next() {
                let next = chars.as_str();
                let rendered = match code {
                    'Y' => Some(format!("{:04}", dt.year)),
                    'y' => Some(format!("{:02}", dt.year.rem_euclid(100))),
                    'm' => Some(format!("{:02}", dt.month)),
                    'd' => Some(format!("{:02}", dt.day)),
                    'H' => Some(format!("{:02}", dt.hour)),
                    'M' => Some(format!("{:02}", dt.minute)),
                    'S' => Some(format!("{:02}", dt.second)),
                    '%' => Some("%".to_owned()),
                    _ => None,
                };
                if let Some(text) = rendered {
                    out.push_str(&text);
                    rest = next;
                } else {
                    out.push('%');
                    rest = after;
                }
                continue;
            }
            out.push('%');
            rest = after;
            continue;
        }
        let mut matched = false;
        for (token, value) in [
            ("YYYY", format!("{:04}", dt.year)),
            ("YY", format!("{:02}", dt.year.rem_euclid(100))),
            ("MM", format!("{:02}", dt.month)),
            ("DD", format!("{:02}", dt.day)),
            ("HH", format!("{:02}", dt.hour)),
            ("mm", format!("{:02}", dt.minute)),
            ("ss", format!("{:02}", dt.second)),
        ] {
            if let Some(next) = rest.strip_prefix(token) {
                out.push_str(&value);
                rest = next;
                matched = true;
                break;
            }
        }
        if !matched {
            let ch = rest.chars().next().unwrap_or_default();
            out.push(ch);
            rest = &rest[ch.len_utf8()..];
        }
    }
    out
}

fn default_date(dt: TemplateDateTime) -> String {
    format!("{:04}-{:02}-{:02}", dt.year, dt.month, dt.day)
}

fn render_date_arg(now: TemplateDateTime, arg: &str) -> Option<String> {
    if !arg.starts_with(['+', '-']) {
        return Some(format_date(now, arg));
    }
    let (offset_part, format_part) = match arg.split_once(':') {
        Some((offset, format)) => (offset, Some(format)),
        None => (arg, None),
    };
    let sign = offset_part.chars().next()?;
    let body = &offset_part[sign.len_utf8()..];
    let digit_len = body.bytes().take_while(u8::is_ascii_digit).count();
    if digit_len == 0 {
        return None;
    }
    let magnitude: i32 = body[..digit_len].parse().ok()?;
    let mut rest = body[digit_len..].chars();
    let unit = rest.next()?;
    if rest.next().is_some() || !matches!(unit, 'd' | 'w' | 'm' | 'y') {
        return None;
    }
    let amount = if sign == '-' { -magnitude } else { magnitude };
    let shifted = add_offset(now, amount, unit);
    match format_part {
        Some(fmt) if !fmt.is_empty() => Some(format_date(shifted, fmt)),
        _ => Some(default_date(shifted)),
    }
}

fn expand_var(inner: &str, vars: &VarValues, out: &mut String, cursor: &mut Option<usize>) -> bool {
    let key = inner.trim();
    let now = vars.now;
    let rendered = match key {
        "date" => Some(default_date(now)),
        "time" => Some(format!("{:02}:{:02}", now.hour, now.minute)),
        "datetime" => Some(format!(
            "{:04}-{:02}-{:02} {:02}:{:02}",
            now.year, now.month, now.day, now.hour, now.minute
        )),
        "weekday" => Some(weekday_name(now.year, now.month, now.day, vars.locale).to_owned()),
        "week" => Some(format!("{}", iso_week(now.year, now.month, now.day))),
        "title" => Some(vars.title.clone().unwrap_or_default()),
        "filename" => Some(vars.filename.clone().unwrap_or_default()),
        "folder" => Some(vars.folder.clone().unwrap_or_default()),
        "clipboard" => Some(vars.clipboard.clone().unwrap_or_default()),
        "cursor" => {
            if cursor.is_none() {
                *cursor = Some(out.chars().count());
            }
            Some(String::new())
        }
        other => match other.strip_prefix("date:") {
            Some(arg) => render_date_arg(now, arg),
            None => None,
        },
    };
    if let Some(text) = rendered {
        out.push_str(&text);
        true
    } else {
        false
    }
}

/// Expand `{{...}}` variables in `input`, returning rendered text and the first cursor char offset.
pub fn expand_variables(input: &str, vars: &VarValues) -> (String, Option<usize>) {
    let mut out = String::with_capacity(input.len());
    let mut cursor = None;
    let mut rest = input;
    while let Some(open) = rest.find("{{") {
        out.push_str(&rest[..open]);
        let after_open = &rest[open + 2..];
        let Some(close) = after_open.find("}}") else {
            out.push_str(&rest[open..]);
            return (out, cursor);
        };
        let inner = &after_open[..close];
        if !expand_var(inner, vars, &mut out, &mut cursor) {
            out.push_str("{{");
            out.push_str(inner);
            out.push_str("}}");
        }
        rest = &after_open[close + 2..];
    }
    out.push_str(rest);
    (out, cursor)
}
