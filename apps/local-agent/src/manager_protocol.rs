//! Lifecycle-only contract between the two trusted sibling executables.
//! Event values identify handles in the child handle table, never browser credentials.
pub const MANAGED: &str = "--managed-events";
pub const BUNDLE_ERROR: u32 = 21;
pub const PORT_ERROR: u32 = 22;
pub const CONSOLE_ERROR: u32 = 23;
pub const LOCK_BUSY_ERROR: u32 = 24;
