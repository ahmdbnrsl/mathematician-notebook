use super::*;
use codec::{Complete, Decoder, Exception, FRAME_LIMIT, RECORD_LIMIT, Scalar, TOTAL_LIMIT, encode};

const OWNER: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const OTHER: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
fn digests() -> Digests {
    Digests {
        environment_digest: "a".repeat(64),
        worker_digest: "b".repeat(64),
    }
}
fn request(n: u64) -> String {
    format!("{n:032x}")
}
fn clean() -> ExitEvidence {
    ExitEvidence {
        code: Some(0),
        tree_gone: true,
        pipes_closed: true,
    }
}
fn starting() -> (Coordinator, Identity) {
    let mut c = Coordinator::with_instance(1);
    assert_eq!(c.state, State::Ready);
    let init = c.admit(OWNER, &request(1), digests()).unwrap();
    assert_eq!(init.kind, Kind::Init);
    assert_eq!(init.seq, 0);
    (c, init.identity())
}
fn ready(ids: &Identity) -> Message {
    Message::new(ids, 0, Kind::Ready, Payload::Digests(digests()))
}
fn scalar(ids: &Identity) -> Message {
    Message::new(
        ids,
        1,
        Kind::Result,
        Payload::Scalar(Scalar {
            r#type: "integer".into(),
            value: "385".into(),
        }),
    )
}
fn complete(ids: &Identity, outcome: Completion) -> Message {
    Message::new(
        ids,
        2,
        Kind::Complete,
        Payload::Complete(Complete { outcome }),
    )
}
fn idle() -> (Coordinator, Identity) {
    let (mut c, ids) = starting();
    c.receive(ready(&ids)).unwrap();
    (c, ids)
}
fn running() -> (Coordinator, Identity) {
    let (mut c, ids) = idle();
    let m = c.execute(OWNER, &ids.execution_id).unwrap();
    assert_eq!(m.seq, 1);
    (c, ids)
}
fn finishing() -> (Coordinator, Identity) {
    let (mut c, ids) = running();
    c.receive(scalar(&ids)).unwrap();
    c.receive(complete(&ids, Completion::Success)).unwrap();
    (c, ids)
}
fn raw_frame(body: &[u8]) -> Vec<u8> {
    let mut b = (body.len() as u32).to_be_bytes().to_vec();
    b.extend(body);
    b
}
fn decode(bytes: &[u8]) -> codec::Result<Message> {
    let mut d = Decoder::default();
    let (used, m) = d.consume_control(bytes)?;
    assert_eq!(used, bytes.len());
    d.finish()?;
    m.ok_or(Error::Truncated)
}

#[test]
fn synthetic_worker_round_trip_requires_cleanup_before_success() {
    let (mut c, ids) = starting();
    // Dedicated in-memory control stream. No process or stdout/stderr capture exists.
    for (index, m) in [
        ready(&ids),
        scalar(&ids),
        complete(&ids, Completion::Success),
    ]
    .iter()
    .enumerate()
    {
        for b in encode(m).unwrap() {
            assert_eq!(c.receive_control(&[b]), Ok(1));
        }
        if index == 0 {
            assert_eq!(c.state, State::Idle);
            c.execute(OWNER, &ids.execution_id).unwrap();
        }
    }
    assert_eq!(c.state, State::Stopping);
    assert_eq!(c.acknowledge(OWNER, &ids.execution_id), Err(Error::Order));
    assert_eq!(c.exited(clean()), Ok(Outcome::Success));
    assert_eq!(c.state, State::Completed);
    assert_eq!(
        c.acknowledge(OWNER, &ids.execution_id),
        Ok(Outcome::Success)
    );
    assert_eq!(c.state, State::Ready);
    assert!(c.active.is_none());
}
#[test]
fn malformed_or_truncated_control_cannot_commit_provisional_success() {
    for bytes in [
        raw_frame(b"not json"),
        vec![0, 0],
        raw_frame(b"{}"),
        vec![255; 4],
    ] {
        let (mut c, ids) = finishing();
        let _ = c.receive_control(&bytes);
        assert_eq!(c.exited(clean()), Ok(Outcome::ProtocolFailure));
        assert_eq!(c.state, State::Failed);
        assert_eq!(
            c.receive_control(&encode(&scalar(&ids)).unwrap()),
            Err(Error::Order)
        );
        assert_eq!(
            c.active.as_ref().unwrap().terminal,
            Some(Outcome::ProtocolFailure)
        );
    }
}
#[test]
fn control_errors_preserve_cancellation_but_never_override_cleanup_failure() {
    let (mut c, ids) = running();
    c.cancel(OWNER, &ids.execution_id, CancelReason::User)
        .unwrap();
    assert_eq!(c.receive_control(&raw_frame(b"{}")), Err(Error::Invalid));
    assert_eq!(c.exited(clean()), Ok(Outcome::Cancelled));
    let (mut c, _) = running();
    assert_eq!(c.receive_control(&raw_frame(b"{}")), Err(Error::Invalid));
    assert_eq!(
        c.exited(ExitEvidence {
            pipes_closed: false,
            ..clean()
        }),
        Ok(Outcome::CleanupFailed)
    );
    assert!(c.quarantined);
}
#[test]
fn ownership_conflicts_and_duplicates_do_not_mutate_admission() {
    let (mut c, ids) = starting();
    assert_eq!(
        c.admit(OWNER, &request(1), digests()),
        Err(Error::Duplicate)
    );
    assert_eq!(c.admit(OTHER, &request(2), digests()), Err(Error::Busy));
    assert_eq!(c.execute(OTHER, &ids.execution_id), Err(Error::Owner));
    assert_eq!(
        c.cancel(OWNER, &request(99), CancelReason::User),
        Err(Error::Owner)
    );
    assert_eq!(c.acknowledge(OTHER, &ids.execution_id), Err(Error::Owner));
    assert_eq!(c.state, State::Starting);
    c.cancel(OWNER, &ids.execution_id, CancelReason::User)
        .unwrap();
    c.exited(clean()).unwrap();
    c.acknowledge(OWNER, &ids.execution_id).unwrap();
    assert_eq!(
        c.admit(OWNER, &request(1), digests()),
        Err(Error::Duplicate)
    );
    let new = c.admit(OTHER, &request(1), digests()).unwrap();
    assert_ne!(new.execution_id, ids.execution_id);
    assert_ne!(new.kernel_id, ids.kernel_id);
}
#[test]
fn admission_is_bounded_and_ids_never_reuse_within_instance() {
    let mut c = Coordinator::with_instance(1);
    let mut ids = BTreeSet::new();
    for n in 0..64 {
        let m = c.admit(OWNER, &request(n), digests()).unwrap();
        assert!(ids.insert(m.execution_id.clone()));
        assert!(ids.insert(m.kernel_id.clone()));
        c.startup_failed().unwrap();
        c.exited(ExitEvidence {
            code: None,
            ..clean()
        })
        .unwrap();
        c.acknowledge(OWNER, &m.execution_id).unwrap();
    }
    assert_eq!(c.admit(OWNER, &request(64), digests()), Err(Error::Limit));
    assert_eq!(c.seen.len(), 64);
    let mut other = Coordinator::with_instance(2);
    assert!(
        !ids.contains(
            &other
                .admit(OWNER, &request(0), digests())
                .unwrap()
                .execution_id
        )
    );
    let mut exhausted = Coordinator::with_instance(1);
    exhausted.next = u64::MAX;
    assert_eq!(
        exhausted.admit(OWNER, &request(0), digests()),
        Err(Error::Limit)
    );
    assert!(exhausted.active.is_none());
}
#[test]
fn invalid_identifiers_and_digests_do_not_consume_requests() {
    let mut c = Coordinator::with_instance(1);
    assert_eq!(c.admit("", &request(1), digests()), Err(Error::Invalid));
    assert_eq!(
        c.admit(OWNER, "F0000000000000000000000000000000", digests()),
        Err(Error::Invalid)
    );
    assert_eq!(
        c.admit(
            OWNER,
            &request(1),
            Digests {
                worker_digest: "z".repeat(64),
                ..digests()
            }
        ),
        Err(Error::Invalid)
    );
    assert_eq!(c.state, State::Ready);
    assert!(c.seen.is_empty());
}
#[test]
fn invalid_host_transitions_are_rejected() {
    let (mut c, ids) = starting();
    assert_eq!(c.execute(OWNER, &ids.execution_id), Err(Error::Order));
    assert_eq!(c.acknowledge(OWNER, &ids.execution_id), Err(Error::Order));
    c.receive(ready(&ids)).unwrap();
    assert_eq!(c.startup_failed(), Err(Error::Order));
    c.execute(OWNER, &ids.execution_id).unwrap();
    assert_eq!(c.execute(OWNER, &ids.execution_id), Err(Error::Order));
    assert_eq!(c.state, State::Running);
}
#[test]
fn cancellation_is_idempotent_from_every_live_stage() {
    for (mut c, ids) in [starting(), idle(), running(), finishing()] {
        let cancel = c
            .cancel(OWNER, &ids.execution_id, CancelReason::User)
            .unwrap()
            .unwrap();
        assert_eq!(decode(&encode(&cancel).unwrap()).unwrap(), cancel);
        assert_eq!(c.state, State::Stopping);
        assert_eq!(
            c.cancel(OWNER, &ids.execution_id, CancelReason::User),
            Ok(None)
        );
        assert_eq!(c.exited(clean()), Ok(Outcome::Cancelled));
        assert_eq!(c.state, State::Stopped);
        assert_eq!(
            c.cancel(OWNER, &ids.execution_id, CancelReason::User),
            Ok(None)
        );
        assert_eq!(
            c.active.as_ref().unwrap().terminal,
            Some(Outcome::Cancelled)
        );
    }
}
#[test]
fn cancellation_and_commit_race_has_single_winner() {
    let (mut c, ids) = running();
    c.cancel(OWNER, &ids.execution_id, CancelReason::User)
        .unwrap();
    assert!(c.receive(scalar(&ids)).is_err());
    assert!(c.receive(complete(&ids, Completion::Success)).is_err());
    assert_eq!(c.exited(clean()), Ok(Outcome::Cancelled));
    let (mut c, ids) = finishing();
    assert_eq!(c.exited(clean()), Ok(Outcome::Success));
    assert_eq!(
        c.cancel(OWNER, &ids.execution_id, CancelReason::User),
        Ok(None)
    );
    assert!(c.receive(complete(&ids, Completion::Success)).is_err());
    assert_eq!(c.exited(clean()), Err(Error::Order));
    assert_eq!(c.active.unwrap().terminal, Some(Outcome::Success));
}
#[test]
fn shutdown_cancels_pending_work_and_permanently_closes_admission() {
    for (mut c, ids) in [starting(), idle(), running(), finishing()] {
        let message = c.shutdown().unwrap().unwrap();
        assert_eq!(
            message.payload,
            Payload::Cancel(Cancel {
                reason: CancelReason::Shutdown
            })
        );
        assert_eq!(c.shutdown(), Ok(None));
        assert_eq!(c.admit(OTHER, &request(8), digests()), Err(Error::Closed));
        assert_eq!(c.exited(clean()), Ok(Outcome::Cancelled));
        c.acknowledge(OWNER, &ids.execution_id).unwrap();
        assert_eq!(c.state, State::Stopped);
        assert_eq!(c.admit(OWNER, &request(9), digests()), Err(Error::Closed));
    }
    let mut c = Coordinator::with_instance(1);
    assert_eq!(c.shutdown(), Ok(None));
    assert_eq!(c.state, State::Stopped);
    let (mut c, _) = finishing();
    c.exited(clean()).unwrap();
    assert_eq!(c.shutdown(), Ok(None));
    assert_eq!(c.state, State::Completed);
}
#[test]
fn worker_failure_startup_failure_and_unexpected_exit_are_distinct() {
    let (mut c, ids) = running();
    let exception = Message::new(
        &ids,
        1,
        Kind::Exception,
        Payload::Exception(Exception {
            name: "SyntheticFailure".into(),
            message: "fixed failure".into(),
            traceback: "synthetic".into(),
        }),
    );
    c.receive(decode(&encode(&exception).unwrap()).unwrap())
        .unwrap();
    c.receive(complete(&ids, Completion::Error)).unwrap();
    assert_eq!(
        c.exited(ExitEvidence {
            code: Some(1),
            ..clean()
        }),
        Ok(Outcome::WorkerFailure)
    );
    let (mut c, _) = starting();
    c.startup_failed().unwrap();
    assert_eq!(
        c.exited(ExitEvidence {
            code: None,
            ..clean()
        }),
        Ok(Outcome::StartupFailure)
    );
    for (mut c, _) in [starting(), idle(), running()] {
        assert_eq!(c.exited(clean()), Ok(Outcome::Crashed));
    }
    let (mut c, _) = finishing();
    assert_eq!(
        c.exited(ExitEvidence {
            code: Some(1),
            ..clean()
        }),
        Ok(Outcome::Crashed)
    );
}
#[test]
fn cleanup_failure_quarantines_admission_even_after_root_exit() {
    for evidence in [
        ExitEvidence {
            tree_gone: false,
            ..clean()
        },
        ExitEvidence {
            pipes_closed: false,
            ..clean()
        },
        ExitEvidence {
            code: None,
            ..clean()
        },
    ] {
        let (mut c, ids) = finishing();
        assert_eq!(c.exited(evidence), Ok(Outcome::CleanupFailed));
        assert_eq!(c.state, State::Failed);
        assert_eq!(c.acknowledge(OWNER, &ids.execution_id), Err(Error::Closed));
        assert_eq!(c.admit(OWNER, &request(2), digests()), Err(Error::Closed));
        assert_eq!(c.exited(clean()), Err(Error::Order));
    }
}
#[test]
fn cancellation_does_not_hide_recorded_failure() {
    let (mut c, ids) = starting();
    c.startup_failed().unwrap();
    assert_eq!(
        c.cancel(OWNER, &ids.execution_id, CancelReason::User),
        Ok(None)
    );
    assert_eq!(
        c.exited(ExitEvidence {
            code: None,
            ..clean()
        }),
        Ok(Outcome::StartupFailure)
    );
    let (mut c, ids) = running();
    assert!(c.receive(ready(&ids)).is_err());
    assert_eq!(
        c.cancel(OWNER, &ids.execution_id, CancelReason::User),
        Ok(None)
    );
    assert_eq!(c.exited(clean()), Ok(Outcome::ProtocolFailure));
}
#[test]
fn every_response_identity_and_sequence_must_match() {
    for field in 0..5 {
        let (mut c, ids) = starting();
        let mut m = ready(&ids);
        match field {
            0 => m.request_id = request(77),
            1 => m.execution_id = request(77),
            2 => m.kernel_id = request(77),
            3 => m.seq = 1,
            _ => {
                m.payload = Payload::Digests(Digests {
                    worker_digest: "c".repeat(64),
                    ..digests()
                })
            }
        }
        assert!(c.receive(m).is_err());
        assert_eq!(c.state, State::Stopping);
        assert_eq!(c.exited(clean()), Ok(Outcome::ProtocolFailure));
    }
}
#[test]
fn missing_duplicate_and_wrong_order_results_never_succeed() {
    for case in 0..6 {
        let (mut c, ids) = running();
        let invalid = match case {
            0 => complete(&ids, Completion::Success),
            1 => ready(&ids),
            2 => {
                let mut m = scalar(&ids);
                m.payload = Payload::Scalar(Scalar {
                    r#type: "integer".into(),
                    value: "386".into(),
                });
                m
            }
            3 => {
                c.receive(scalar(&ids)).unwrap();
                scalar(&ids)
            }
            4 => {
                c.receive(scalar(&ids)).unwrap();
                complete(&ids, Completion::Error)
            }
            _ => {
                c.receive(scalar(&ids)).unwrap();
                c.receive(complete(&ids, Completion::Success)).unwrap();
                let mut m = complete(&ids, Completion::Success);
                m.seq = 3;
                m
            }
        };
        assert!(c.receive(invalid).is_err());
        assert_eq!(c.exited(clean()), Ok(Outcome::ProtocolFailure));
    }
}
#[test]
fn codec_round_trips_every_fixed_message_kind() {
    let (_, ids) = starting();
    let messages = [
        Message::new(&ids, 0, Kind::Init, Payload::Digests(digests())),
        ready(&ids),
        Message::new(
            &ids,
            1,
            Kind::Execute,
            Payload::Fixture(Fixture {
                fixture: FixtureName::SumSquares,
            }),
        ),
        scalar(&ids),
        Message::new(
            &ids,
            1,
            Kind::Exception,
            Payload::Exception(Exception {
                name: "E".into(),
                message: "quote \" \\ and Unicode λ".into(),
                traceback: "line\n".into(),
            }),
        ),
        complete(&ids, Completion::Success),
        Message::new(
            &ids,
            2,
            Kind::Cancel,
            Payload::Cancel(Cancel {
                reason: CancelReason::User,
            }),
        ),
    ];
    for m in messages {
        assert_eq!(decode(&encode(&m).unwrap()).unwrap(), m);
    }
}
#[test]
fn all_frame_splits_and_coalesced_boundaries_are_equivalent() {
    let (_, ids) = starting();
    let expected = ready(&ids);
    let bytes = encode(&expected).unwrap();
    for split in 0..bytes.len() {
        let mut d = Decoder::default();
        let (n, m) = d.consume_control(&bytes[..split]).unwrap();
        assert_eq!(n, split);
        assert!(m.is_none());
        let (n, m) = d.consume_control(&bytes[split..]).unwrap();
        assert_eq!(n, bytes.len() - split);
        assert_eq!(m, Some(expected.clone()));
        d.finish().unwrap();
    }
    let mut two = bytes.clone();
    two.extend(&bytes);
    let mut d = Decoder::default();
    let (n, m) = d.consume_control(&two).unwrap();
    assert_eq!(n, bytes.len());
    assert_eq!(m, Some(expected.clone()));
    assert_eq!(
        d.consume_control(&two[n..]).unwrap(),
        (bytes.len(), Some(expected))
    );
    d.finish().unwrap();
}
#[test]
fn eof_at_every_partial_boundary_is_truncated_and_poisoned() {
    let (_, ids) = starting();
    let bytes = encode(&ready(&ids)).unwrap();
    for end in 1..bytes.len() {
        let mut d = Decoder::default();
        assert!(d.consume_control(&bytes[..end]).unwrap().1.is_none());
        assert_eq!(d.finish(), Err(Error::Truncated));
        assert_eq!(d.consume_control(&bytes), Err(Error::Closed));
    }
    let mut empty = Decoder::default();
    assert_eq!(empty.finish(), Ok(()));
    assert_eq!(empty.consume_control(&bytes), Err(Error::Closed));
}
#[test]
fn malformed_json_schema_utf8_and_duplicates_fail_closed() {
    let (_, ids) = starting();
    let original = serde_json::to_string(&ready(&ids)).unwrap();
    let cases = vec![
        original.replace("python-exec/1", "python-exec/2"),
        original.replace("\"ready\"", "\"unknown\""),
        original.replace("\"seq\":0", "\"seq\":true"),
        original.replace("\"seq\":0", "\"seq\":-1"),
        original.replace("\"seq\":0", "\"seq\":32"),
        original.replace("\"seq\":0", "\"seq\":0,\"seq\":0"),
        original.replace("\"seq\":0", "\"seq\":0,\"s\\u0065q\":0"),
        original.replace("\"seq\":0,", ""),
        original.replace("\"seq\":0", "\"seq\":0,\"extra\":1"),
        original.replace("\"payload\":{", "\"payload\":{\"worker_digest\":\"bad\","),
        original.replace("\"payload\":{", "\"payload\":{\"extra\":0,"),
        original.clone() + "{}",
        "{".into(),
        "null".into(),
        "[[[[[[[[[0]]]]]]]]]".into(),
    ];
    for case in cases {
        let mut d = Decoder::default();
        assert!(
            d.consume_control(&raw_frame(case.as_bytes())).is_err(),
            "accepted malformed fixture"
        );
        assert_eq!(
            d.consume_control(&encode(&ready(&ids)).unwrap()),
            Err(Error::Closed)
        );
    }
    assert!(decode(&raw_frame(&[0xff])).is_err());
}
#[test]
fn scalar_range_canonical_form_and_payload_kind_are_strict() {
    let (_, ids) = starting();
    for value in ["0", "-1", "9223372036854775807", "-9223372036854775808"] {
        let mut m = scalar(&ids);
        m.payload = Payload::Scalar(Scalar {
            r#type: "integer".into(),
            value: value.into(),
        });
        assert!(decode(&encode(&m).unwrap()).is_ok());
    }
    for value in [
        "01",
        "-0",
        "+1",
        "1.0",
        "9223372036854775808",
        "-9223372036854775809",
        " 1",
        "NaN",
    ] {
        let mut m = scalar(&ids);
        m.payload = Payload::Scalar(Scalar {
            r#type: "integer".into(),
            value: value.into(),
        });
        assert_eq!(encode(&m), Err(Error::Invalid));
    }
    let mut m = scalar(&ids);
    m.kind = Kind::Ready;
    assert_eq!(encode(&m), Err(Error::Invalid));
    let mut m = ready(&ids);
    m.request_id = "A".repeat(32);
    assert_eq!(encode(&m), Err(Error::Invalid));
    let wire = serde_json::to_string(&scalar(&ids)).unwrap();
    assert!(decode(&raw_frame(wire.replace("\"385\"", "385").as_bytes())).is_err());
}
#[test]
fn declared_lengths_reject_before_body_and_never_resynchronize() {
    for len in [0, FRAME_LIMIT as u32 + 1, u32::MAX] {
        let mut d = Decoder::default();
        assert_eq!(d.consume_control(&len.to_be_bytes()), Err(Error::Limit));
        assert_eq!(d.finish(), Err(Error::Closed));
    }
    let (_, ids) = starting();
    let bytes = encode(&ready(&ids)).unwrap();
    let mut d = Decoder::default();
    d.consume_control(&bytes).unwrap();
    assert_eq!(d.consume_control(&[0, 0, 0, 0]), Err(Error::Limit));
}
#[test]
fn stream_byte_and_record_caps_include_headers() {
    let (_, ids) = starting();
    let mut body = serde_json::to_vec(&ready(&ids)).unwrap();
    body.resize(FRAME_LIMIT - 4, b' ');
    let bytes = raw_frame(&body);
    assert_eq!(bytes.len(), FRAME_LIMIT);
    let mut d = Decoder::default();
    for _ in 0..TOTAL_LIMIT / FRAME_LIMIT {
        assert!(d.consume_control(&bytes).unwrap().1.is_some());
    }
    assert_eq!(d.consume_control(&[0]), Err(Error::Limit));
    let bytes = encode(&scalar(&ids)).unwrap();
    assert!(bytes.len() * usize::from(RECORD_LIMIT) < TOTAL_LIMIT);
    let mut d = Decoder::default();
    for _ in 0..RECORD_LIMIT {
        d.consume_control(&bytes).unwrap();
    }
    assert_eq!(d.consume_control(&bytes), Err(Error::Limit));
    let mut body = serde_json::to_vec(&ready(&ids)).unwrap();
    body.resize(FRAME_LIMIT, b' ');
    assert!(decode(&raw_frame(&body)).is_ok());
}
#[test]
fn bounded_encoder_rejects_escaped_payload_overflow() {
    let (_, ids) = starting();
    let m = Message::new(
        &ids,
        1,
        Kind::Exception,
        Payload::Exception(Exception {
            name: "E".into(),
            message: "\0".repeat(512),
            traceback: "\0".repeat(1024),
        }),
    );
    assert_eq!(encode(&m), Err(Error::Limit));
    let m = Message::new(
        &ids,
        1,
        Kind::Exception,
        Payload::Exception(Exception {
            name: "E".into(),
            message: "x".repeat(513),
            traceback: "".into(),
        }),
    );
    assert_eq!(encode(&m), Err(Error::Invalid));
}
