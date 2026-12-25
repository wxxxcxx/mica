//! Rate limiter shared by login and bearer-token authentication.

use std::collections::HashMap;
use std::net::IpAddr;
use std::time::{Duration, Instant};

pub(crate) struct LoginLimiter {
    records: HashMap<IpAddr, LoginRecord>,
    max_failures: u32,
    lock_duration: Duration,
}

struct LoginRecord {
    failures: u32,
    locked_until: Option<Instant>,
}

impl LoginLimiter {
    pub(crate) fn new(max_failures: u32, lock_duration: Duration) -> Self {
        Self {
            records: HashMap::new(),
            max_failures,
            lock_duration,
        }
    }

    pub(crate) fn is_locked(&mut self, ip: IpAddr, now: Instant) -> bool {
        let Some(record) = self.records.get_mut(&ip) else {
            return false;
        };
        if let Some(until) = record.locked_until {
            if now < until {
                return true;
            }
            record.locked_until = None;
            record.failures = 0;
        }
        false
    }

    pub(crate) fn record_failure(&mut self, ip: IpAddr, now: Instant) {
        let record = self.records.entry(ip).or_insert(LoginRecord {
            failures: 0,
            locked_until: None,
        });
        if record.locked_until.is_some_and(|until| now >= until) {
            record.failures = 0;
            record.locked_until = None;
        }
        record.failures = record.failures.saturating_add(1);
        if record.failures >= self.max_failures {
            record.locked_until = Some(now + self.lock_duration);
        }
    }

    pub(crate) fn record_success(&mut self, ip: IpAddr) {
        self.records.remove(&ip);
    }
}
