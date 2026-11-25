use super::*;
use serde::Deserialize;
use serde_json::{Value, json};
use sigmath_python_run::{Control, Engine, review_snapshot, staging::Stage};
use std::{
    collections::BTreeMap,
    sync::OnceLock,
    thread::{self, JoinHandle},
};
const CAP: &str = "/host/execution/capabilities";
const PREP: &str = "/host/execution/python/prepare";
const STATUS: &str = "/host/execution/python/status";
const CANCEL: &str = "/host/execution/python/cancel";
const LEAN_CAP: &str = "/host/execution/lean/capabilities";
const LEAN_PREP: &str = "/host/execution/lean/prepare";
const LEAN_STATUS: &str = "/host/execution/lean/status";
const LEAN_CANCEL: &str = "/host/execution/lean/cancel";
pub(crate) fn route(path: &str) -> bool {
    matches!(
        path,
        CAP | PREP | STATUS | CANCEL | LEAN_CAP | LEAN_PREP | LEAN_STATUS | LEAN_CANCEL
    )
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Version {
    version: u8,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Key {
    version: u8,
    host_epoch: String,
    request_id: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Prepare {
    version: u8,
    host_epoch: String,
    request_id: String,
    notebook_id: String,
    notebook_revision: u64,
    cell_id: String,
    source: String,
    source_sha256: String,
}
fn identifier(s: &str) -> bool {
    (1..=128).contains(&s.len())
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
}
fn reply(status: StatusCode, body: Value) -> Response<Full<Bytes>> {
    match serde_json::to_vec(&body) {
        Ok(bytes) if bytes.len() <= 819200 => response(status, bytes, "application/json"),
        _ => failure("internal_error"),
    }
}
fn err(status: StatusCode, code: &str) -> Response<Full<Bytes>> {
    reply(status, json!({"version":1,"code":code}))
}
#[derive(Default)]
struct Book {
    owner: String,
    active: Option<String>,
    records: BTreeMap<String, Value>,
    languages: BTreeMap<String, Engine>,
    quarantined: bool,
}
#[derive(Default)]
pub(crate) struct Transport {
    book: Arc<Mutex<Book>>,
    worker: Mutex<Option<JoinHandle<()>>>,
    available: OnceLock<bool>,
    lean_available: OnceLock<bool>,
}
struct Lease {
    engine: Engine,
    book: Arc<Mutex<Book>>,
    pairing: Arc<Mutex<Pairing>>,
    owner: String,
    id: String,
    expires: Instant,
}
impl Lease {
    fn check(&self, dispatch: Option<&mut dyn FnMut()>) -> bool {
        // Global lock order matches HTTP handling. Rotation/revoke, cancellation and start serialize here.
        let Ok(mut p) = self.pairing.lock() else {
            return false;
        };
        let now = Instant::now();
        p.expire(now);
        if !p.session.as_ref().is_some_and(|s| s.id == self.owner) {
            return false;
        }
        let Ok(mut b) = self.book.lock() else {
            return false;
        };
        if b.owner != self.owner
            || b.active.as_ref() != Some(&self.id)
            || b.languages.get(&self.id) != Some(&self.engine)
        {
            return false;
        }
        let r = b.records.get_mut(&self.id).unwrap();
        if r["state"] == "running" {
            return dispatch.is_none();
        }
        if r["state"] != "awaiting_review" || now >= self.expires {
            return false;
        }
        if let Some(start) = dispatch {
            r["state"] = json!("running");
            start();
        }
        true
    }
    fn finish(&self, input: Prepare, epoch: String) {
        let started = Instant::now();
        let result = Stage::new(input.source.as_bytes()).map(|stage| {
            let r = review_snapshot(
                &stage,
                &epoch,
                &self.id,
                &input.source_sha256,
                self,
                self.engine,
            );
            (r, stage.clean().is_ok())
        });
        let mut book = self.book.lock().unwrap();
        let (r, clean) = result.unwrap_or_else(|_| (json!({"state":"stage_failed"}), true));
        let reason = r["state"].as_str().unwrap_or("internal_error");
        let state = match reason {
            _ if !clean => "failed",
            "completed" | "lean_error" | "python_error" | "timed_out" | "output_limit"
            | "cancelled" => reason,
            "not_approved" => "denied",
            "cpu_limit" => "resource_limit",
            _ => "failed",
        };
        let stream = |key: &str| json!({"encoding":if r[key]["encoding"]=="hex"{"hex"}else{"utf8"},"data":r[key]["data"].as_str().unwrap_or("")});
        let record = book.records.get_mut(&self.id).unwrap();
        let reason = if reason == "cancelled"
            && record["state"] == "awaiting_review"
            && Instant::now() >= self.expires
        {
            "review_expired"
        } else {
            reason
        };
        record["state"] = json!(state);
        record["reason"] = json!(if !clean {
            "staging_cleanup_failed"
        } else {
            reason
        });
        record["runtime"] = r["validated_runtime"].clone();
        record["duration_ms"] = json!(started.elapsed().as_millis() as u64);
        for key in ["exit_code", "cleanup_confirmed", "pipes_closed"] {
            record[key] = r[key].clone();
        }
        record["stdout"] = stream("stdout");
        record["stderr"] = stream("stderr");
        book.quarantined = !clean || reason == "cleanup_unconfirmed";
        book.active = None;
    }
}
impl Control for Lease {
    fn live(&self) -> bool {
        self.check(None)
    }
    fn dispatch(&self, start: &mut dyn FnMut()) -> bool {
        self.check(Some(start))
    }
}
impl Transport {
    pub(crate) fn settle(&self) {
        if let Some(t) = self.worker.lock().unwrap().take() {
            let _ = t.join();
        }
    }
    pub(crate) fn handle(
        &self,
        path: &str,
        body: &[u8],
        epoch: &str,
        owner: &str,
        pairing: &Arc<Mutex<Pairing>>,
    ) -> Response<Full<Bytes>> {
        let engine = if path.starts_with("/host/execution/lean/") {
            Engine::Lean
        } else {
            Engine::Python
        };
        if matches!(path, CAP | LEAN_CAP) {
            if !serde_json::from_slice::<Version>(body).is_ok_and(|v| v.version == 1) {
                return failure("invalid_request");
            }
            if engine == Engine::Lean {
                return reply(
                    StatusCode::OK,
                    json!({"version":1,"host_epoch":epoch,"lean_available":*self.lean_available.get_or_init(sigmath_python_run::lean_available)&&!self.book.lock().unwrap().quarantined}),
                );
            }
            return reply(
                StatusCode::OK,
                json!({"version":1,"host_epoch":epoch,"python_available":*self.available.get_or_init(sigmath_python_run::available) && !self.book.lock().unwrap().quarantined}),
            );
        }
        let mut b = self.book.lock().unwrap();
        if matches!(path, PREP | LEAN_PREP) {
            let Ok(i) = serde_json::from_slice::<Prepare>(body) else {
                return failure("invalid_request");
            };
            if i.version != 1
                || !hex(&i.request_id, 32)
                || !identifier(&i.notebook_id)
                || !identifier(&i.cell_id)
                || !(1..=9007199254740991).contains(&i.notebook_revision)
                || i.source.len() > 8192
                || !hex(&i.source_sha256, 64)
            {
                return failure("invalid_request");
            }
            if i.host_epoch != epoch {
                return err(StatusCode::CONFLICT, "stale_epoch");
            }
            if windows::digest(i.source.as_bytes())
                .ok()
                .map(|v| assets::hex(&v))
                .as_deref()
                != Some(&i.source_sha256)
            {
                return failure("digest_mismatch");
            }
            if b.quarantined {
                return err(StatusCode::SERVICE_UNAVAILABLE, "cleanup_unconfirmed");
            }
            if b.owner == owner && b.records.contains_key(&i.request_id) {
                return err(StatusCode::CONFLICT, "duplicate_request");
            }
            if b.active.is_some() {
                return err(StatusCode::CONFLICT, "busy");
            }
            if b.owner != owner {
                b.records.clear();
                b.languages.clear();
                b.owner = owner.to_owned();
            }
            if b.records.len() >= 32 {
                return err(StatusCode::TOO_MANY_REQUESTS, "session_history_full");
            }
            let id = i.request_id.clone();
            let record = json!({"version":1,"host_epoch":epoch,"request_id":id,"cell_id":i.cell_id,"notebook_id":i.notebook_id,"notebook_revision":i.notebook_revision,"source_sha256":i.source_sha256,"state":"awaiting_review"});
            let lease = Lease {
                engine,
                book: self.book.clone(),
                pairing: pairing.clone(),
                id: id.clone(),
                owner: owner.to_owned(),
                expires: Instant::now() + Duration::from_secs(60),
            };
            let epoch = epoch.to_owned();
            match thread::Builder::new()
                .name("native-python-review".into())
                .spawn(move || lease.finish(i, epoch))
            {
                Ok(t) => *self.worker.lock().unwrap() = Some(t),
                Err(_) => return failure("internal_error"),
            }
            b.languages.insert(id.clone(), engine);
            b.active = Some(id.clone());
            b.records.insert(id, record.clone());
            return reply(StatusCode::ACCEPTED, record);
        }
        let Ok(k) = serde_json::from_slice::<Key>(body) else {
            return failure("invalid_request");
        };
        if k.version != 1 || !hex(&k.request_id, 32) {
            return failure("invalid_request");
        }
        if k.host_epoch != epoch {
            return err(StatusCode::CONFLICT, "stale_epoch");
        }
        let active = b.active.as_ref() == Some(&k.request_id);
        if b.owner != owner || b.languages.get(&k.request_id) != Some(&engine) {
            return err(StatusCode::NOT_FOUND, "unknown_request");
        }
        let Some(r) = b.records.get_mut(&k.request_id) else {
            return err(StatusCode::NOT_FOUND, "unknown_request");
        };
        if matches!(path, CANCEL | LEAN_CANCEL) && active {
            r["state"] = json!("cancel_requested")
        }
        reply(StatusCode::OK, r.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn pending() -> Lease {
        let owner = "session-a".to_owned();
        let id = "owned-request".to_owned();
        let expires = Instant::now() + Duration::from_secs(60);
        let pairing = Pairing {
            session: Some(Session {
                id: owner.clone(),
                secret: Capability("test".into()),
                deadline: expires,
            }),
            ..Default::default()
        };
        let book = Book {
            owner: owner.clone(),
            active: Some(id.clone()),
            languages: BTreeMap::from([(id.clone(), Engine::Python)]),
            records: BTreeMap::from([(id.clone(), json!({"state":"awaiting_review"}))]),
            ..Default::default()
        };
        Lease {
            engine: Engine::Python,
            owner,
            id,
            expires,
            book: Arc::new(Mutex::new(book)),
            pairing: Arc::new(Mutex::new(pairing)),
        }
    }
    #[test]
    fn reservation_serializes_with_session_rotation_and_revocation() {
        let lease = pending();
        lease.pairing.lock().unwrap().session.as_mut().unwrap().id = "session-b".into();
        assert!(!lease.dispatch(&mut || panic!("rotated session dispatched")));
        let lease = pending();
        let mut launches = 0;
        assert!(lease.dispatch(&mut || launches += 1));
        assert!(lease.live());
        assert!(!lease.dispatch(&mut || launches += 1));
        assert_eq!(launches, 1);
        lease.pairing.lock().unwrap().session = None;
        assert!(!lease.live());
    }
    #[test]
    fn expired_or_cancelled_pending_review_cannot_reserve() {
        let mut lease = pending();
        lease.expires = Instant::now();
        assert!(!lease.dispatch(&mut || panic!("expired review dispatched")));
        let lease = pending();
        lease
            .book
            .lock()
            .unwrap()
            .records
            .get_mut(&lease.id)
            .unwrap()["state"] = json!("cancel_requested");
        assert!(!lease.dispatch(&mut || panic!("cancelled review dispatched")));
    }
}
