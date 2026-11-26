#[cfg(windows)]
pub mod download;
#[cfg(windows)]
pub mod extract;
#[cfg(windows)]
pub mod fs_safety;
#[cfg(windows)]
pub mod gui;
#[cfg(windows)]
pub mod journal;
#[cfg(windows)]
#[path = "../../src/lifecycle_lock.rs"]
pub mod lifecycle_lock;
#[cfg(windows)]
pub mod manifest;
#[cfg(windows)]
pub mod ownership;
#[cfg(windows)]
pub mod transaction;

#[cfg(feature = "test-local-http")]
#[used]
static TEST_LOCAL_HTTP_BUILD_MARKER: &[u8] = b"SIGMATH_TEST_LOCAL_HTTP_BUILD_FORBIDDEN_IN_RELEASE";

#[cfg(all(test, windows))]
mod tests;
