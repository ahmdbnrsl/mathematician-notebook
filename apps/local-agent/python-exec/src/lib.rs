#![cfg(all(windows, feature = "manual-python"))]
#[allow(dead_code)]
#[path = "../../src/execution_admission.rs"]
mod execution_admission;
mod manual;
mod python_spike;
mod review;
use execution_admission::binding::sha256;
#[allow(dead_code, unused_imports)]
#[path = "../../src/subprocess/mod.rs"]
mod subprocess;
pub use manual::execute;
pub mod staging;
pub use manual::{Control, review_snapshot};
#[cfg(test)]
mod tests;

pub fn available() -> bool {
    python_spike::runtime().is_ok()
}
