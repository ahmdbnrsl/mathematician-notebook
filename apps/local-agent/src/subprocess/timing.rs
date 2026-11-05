//! Diagnostic observations only; never used for resource enforcement.
use std::time::{Duration, Instant};
pub(crate) struct Span {
    label: &'static str,
    started: Instant,
    enabled: bool,
}
impl Span {
    pub(crate) fn new(label: &'static str, enabled: bool) -> Self {
        Self {
            label,
            started: Instant::now(),
            enabled,
        }
    }
}
fn elapsed(start: Instant, end: Instant) -> Option<Duration> {
    end.checked_duration_since(start)
}
impl Drop for Span {
    fn drop(&mut self) {
        if self.enabled {
            eprintln!(
                "diagnostic_timing phase={} elapsed_us={:?}",
                self.label,
                elapsed(self.started, Instant::now()).map(|d| d.as_micros())
            );
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn synthetic_monotonic_intervals() {
        let start = Instant::now();
        assert_eq!(elapsed(start, start), Some(Duration::ZERO));
        assert_eq!(
            elapsed(start, start + Duration::from_millis(123)),
            Some(Duration::from_millis(123))
        );
        assert_eq!(elapsed(start + Duration::from_millis(1), start), None);
        let _disabled = Span::new("synthetic", false);
    }
}
