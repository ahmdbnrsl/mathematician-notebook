//! The pinned diagnostic package does not declare the experimental manifest's feature.
#![allow(unexpected_cfgs)]
use super::*;
#[cfg(feature = "execution-transport")]
#[path = "../../execution-host/src/transport.rs"]
mod enabled;
#[cfg(feature = "execution-transport")]
pub(super) use enabled::{Transport, route};
#[cfg(not(feature = "execution-transport"))]
pub(super) fn route(_: &str) -> bool {
    false
}
#[cfg(not(feature = "execution-transport"))]
#[derive(Default)]
pub(super) struct Transport;
#[cfg(not(feature = "execution-transport"))]
impl Transport {
    pub(super) fn settle(&self) {}
    pub(super) fn handle(
        &self,
        _: &str,
        _: &[u8],
        _: &str,
        _: &str,
        _: &Arc<Mutex<Pairing>>,
    ) -> Response<Full<Bytes>> {
        failure("invalid_request")
    }
}
