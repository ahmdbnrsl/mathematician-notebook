#[path = "../src/execution_admission.rs"]
mod execution_admission;
use execution_admission::*;

#[cfg(all(windows, feature = "notebook-host"))]
#[path = "binding/cases.rs"]
mod binding_cases;

const SHA: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const INPUTS: &[Input<'static>] = &[Input {
    cell: "parent",
    revision: 1,
}];
fn intent<'a>(request: &'a str, cell: &'a str) -> Intent<'a> {
    Intent {
        request,
        host: "host-a",
        target: Cell {
            owner: "guest-1",
            notebook: "Notebook_1",
            cell,
            revision: 1,
            sha256: SHA,
            language: Language::Python,
            dependency_sha256: [0; 32],
            inputs: INPUTS,
        },
        trigger: Trigger::Manual,
        units: 1,
    }
}
fn context(i: Intent<'_>) -> Context<'_> {
    Context {
        host: i.host,
        authenticated_owner: Some(i.target.owner),
        reviewed_manual_intent: Some(i),
        current: i.target,
        available: Some(i.target.language),
    }
}
fn refused(i: Intent<'_>, reason: Denial) {
    let mut a = Admission::default();
    assert_eq!(a.prepare(i, &context(i)), Err(reason));
    assert_eq!(a.state(i.request), Some(State::Rejected(reason)));
    assert_eq!(a.prepare(i, &context(i)), Err(Denial::Duplicate));
    assert_eq!(a.reserve(i.request, &context(i)), Err(Denial::WrongState));
    assert_eq!(a.state(i.request), Some(State::Rejected(reason)));
}
#[test]
fn both_languages_reserve_only_after_manual_review() {
    for lang in [Language::Python, Language::Lean] {
        let mut i = intent("request", "cell-1");
        i.target.language = lang;
        let mut a = Admission::default();
        a.prepare(i, &context(i)).unwrap();
        assert_eq!(a.state(i.request), Some(State::Prepared(i)));
        a.reserve(i.request, &context(i)).unwrap();
        assert_eq!(a.state(i.request), Some(State::Reserved(i)));
        assert_eq!(a.reserve(i.request, &context(i)), Err(Denial::WrongState));
    }
}
#[test]
fn ids_are_bounded_metadata_and_reject_command_path_and_environment_syntax() {
    let long = "x".repeat(65);
    for bad in [
        "",
        "../a",
        "C:\\demo",
        "run --flag",
        "PATH=x",
        "$(cmd)",
        "a\0b",
        &long,
    ] {
        let mut i = intent("req", bad);
        refused(i, Denial::InvalidId);
        i.target.cell = "cell";
        i.target.notebook = bad;
        refused(i, Denial::InvalidId);
        let i = intent(bad, "cell");
        let mut a = Admission::default();
        assert_eq!(a.prepare(i, &context(i)), Err(Denial::InvalidId));
        assert_eq!(a.state(bad), None);
    }
    let max = "a".repeat(64);
    let i = intent(&max, &max);
    Admission::default().prepare(i, &context(i)).unwrap();
}
#[test]
fn invalid_digest_and_revision_are_terminal() {
    let mut i = intent("req", "cell");
    i.target.revision = 0;
    refused(i, Denial::InvalidRevision);
    i.target.revision = u64::MAX;
    for bad in ["", "a", &"X".repeat(64), &"A".repeat(64)] {
        let mut r = i;
        r.target.sha256 = bad;
        refused(r, Denial::InvalidDigest)
    }
    Admission::default().prepare(i, &context(i)).unwrap();
}
#[test]
fn dependencies_must_be_unique_canonical_and_bounded() {
    let i = intent("req", "cell");
    let names: Vec<_> = (0..=MAX_INPUTS).map(|n| format!("p{n:02}")).collect();
    let all: Vec<_> = names
        .iter()
        .map(|n| Input {
            cell: n,
            revision: 1,
        })
        .collect();
    let mut r = i;
    r.target.inputs = &all[..MAX_INPUTS];
    Admission::default().prepare(r, &context(r)).unwrap();
    for bad in [
        &all[..],
        &[INPUTS[0], INPUTS[0]],
        &[all[1], all[0]],
        &[Input {
            cell: "cell",
            revision: 1,
        }],
        &[Input {
            cell: "p",
            revision: 0,
        }],
    ] {
        let mut r = i;
        r.target.inputs = bad;
        refused(r, Denial::InvalidInputs)
    }
}
#[test]
fn automatic_events_never_prepare() {
    for trigger in [
        Trigger::Open,
        Trigger::Import,
        Trigger::Sync,
        Trigger::Collaboration,
        Trigger::Edit,
        Trigger::DependencyChange,
        Trigger::AutomaticRetry,
    ] {
        let mut i = intent("req", "cell");
        i.trigger = trigger;
        refused(i, Denial::Automatic)
    }
}
#[test]
fn consent_is_scoped_and_cannot_supply_authentication_or_availability() {
    let i = intent("req", "cell");
    let baseline = context(i);
    for (observed, reason) in [
        (
            Context {
                authenticated_owner: None,
                ..context(i)
            },
            Denial::Unauthenticated,
        ),
        (
            Context {
                authenticated_owner: Some("other"),
                ..context(i)
            },
            Denial::Unauthenticated,
        ),
        (
            Context {
                reviewed_manual_intent: None,
                ..context(i)
            },
            Denial::NoConsent,
        ),
        (
            Context {
                reviewed_manual_intent: Some(intent("other", "cell")),
                ..context(i)
            },
            Denial::NoConsent,
        ),
        (
            Context {
                reviewed_manual_intent: Some(Intent { units: 2, ..i }),
                ..context(i)
            },
            Denial::NoConsent,
        ),
        (
            Context {
                available: Some(Language::Lean),
                ..context(i)
            },
            Denial::Unavailable,
        ),
        (
            Context {
                available: None,
                ..context(i)
            },
            Denial::Unavailable,
        ),
    ] {
        assert_eq!(Admission::default().prepare(i, &observed), Err(reason));
    }
    for current in [
        Cell {
            notebook: "other",
            ..i.target
        },
        Cell {
            cell: "other",
            ..i.target
        },
        Cell {
            owner: "other",
            ..i.target
        },
    ] {
        let observed = Context {
            current,
            ..baseline
        };
        assert_eq!(
            Admission::default().prepare(i, &observed),
            Err(Denial::WrongTarget)
        );
    }
}

#[test]
fn prepare_and_final_admission_check_source_and_full_input_set() {
    let original = intent("req", "cell");
    for current in [
        Cell {
            revision: 2,
            ..original.target
        },
        Cell {
            sha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            ..original.target
        },
        Cell {
            inputs: &[],
            ..original.target
        },
        Cell {
            inputs: &[Input {
                cell: "parent",
                revision: 2,
            }],
            ..original.target
        },
        Cell {
            language: Language::Lean,
            ..original.target
        },
    ] {
        let changed = Context {
            current,
            ..context(original)
        };
        assert_eq!(
            Admission::default().prepare(original, &changed),
            Err(Denial::Stale)
        );
        let mut admission = Admission::default();
        admission.prepare(original, &context(original)).unwrap();
        assert_eq!(
            admission.reserve(original.request, &changed),
            Err(Denial::Stale)
        );
        assert_eq!(
            admission.state(original.request),
            Some(State::Stale(Denial::Stale))
        );
        assert_eq!(
            admission.prepare(original, &context(original)),
            Err(Denial::Duplicate)
        );
    }
}

#[test]
fn final_admission_rechecks_consent_and_runtime() {
    let i = intent("req", "cell");
    for why in [Denial::NoConsent, Denial::Unavailable] {
        let mut a = Admission::default();
        let mut ctx = context(i);
        a.prepare(i, &ctx).unwrap();
        if why == Denial::NoConsent {
            ctx.reviewed_manual_intent = None
        } else {
            ctx.available = None
        }
        assert_eq!(a.reserve(i.request, &ctx), Err(why));
        assert_eq!(a.state(i.request), Some(State::Rejected(why)));
    }
}
#[test]
fn cancellation_before_or_after_reservation_cannot_reactivate() {
    for reserve in [false, true] {
        let mut a = Admission::default();
        let i = intent("req", "cell");
        a.prepare(i, &context(i)).unwrap();
        let mut foreign = context(i);
        foreign.authenticated_owner = Some("other");
        assert_eq!(a.reserve(i.request, &foreign), Err(Denial::Unauthenticated));
        if reserve {
            a.reserve(i.request, &context(i)).unwrap()
        }
        let state = a.state(i.request);
        assert_eq!(
            a.cancel(i.request, Some("other")),
            Err(Denial::Unauthenticated)
        );
        assert_eq!(a.state(i.request), state);
        a.cancel(i.request, Some("guest-1")).unwrap();
        assert_eq!(a.reserve(i.request, &context(i)), Err(Denial::WrongState));
        assert_eq!(a.prepare(i, &context(i)), Err(Denial::Duplicate));
        assert_eq!(a.state(i.request), Some(State::Cancelled));
    }
}
#[test]
fn edits_invalidate_only_the_target_and_release_its_reservation() {
    let mut a = Admission::default();
    let i = intent("req", "cell");
    let j = intent("two", "other");
    a.prepare(i, &context(i)).unwrap();
    a.reserve(i.request, &context(i)).unwrap();
    a.prepare(j, &context(j)).unwrap();
    let mut updated = i.target;
    updated.inputs = &[];
    a.changed(updated).unwrap();
    a.changed(i.target).unwrap();
    assert_eq!(a.state(i.request), Some(State::Stale(Denial::Stale)));
    assert_eq!(a.state(j.request), Some(State::Prepared(j)));
    let mut k = intent("fresh", "cell");
    k.target = updated;
    a.prepare(k, &context(k)).unwrap();
    assert_eq!(a.state(k.request), Some(State::Prepared(k)));
}
#[test]
fn final_reservation_rechecks_contention_and_budget_without_overflow() {
    for same in [true, false] {
        let mut a = Admission::default();
        let mut i = intent("req", "cell");
        i.units = 1024;
        let j = intent("two", if same { "cell" } else { "other" });
        a.prepare(i, &context(i)).unwrap();
        a.prepare(j, &context(j)).unwrap();
        a.reserve(i.request, &context(i)).unwrap();
        assert_eq!(
            a.reserve(j.request, &context(j)),
            Err(if same { Denial::Busy } else { Denial::Budget })
        );
        let mut k = intent("three", "third");
        k.units = u64::MAX;
        assert_eq!(a.prepare(k, &context(k)), Err(Denial::Budget));
        assert_eq!(a.state(i.request), Some(State::Reserved(i)));
    }
    for units in [0, 1025] {
        let mut i = intent("bad", "cell");
        i.units = units;
        refused(i, Denial::Budget)
    }
}
#[test]
fn concurrency_and_request_history_have_hard_model_bounds() {
    let mut a = Admission::default();
    for (id, cell) in [("1", "a"), ("2", "b")] {
        let i = intent(id, cell);
        a.prepare(i, &context(i)).unwrap();
        a.reserve(id, &context(i)).unwrap()
    }
    let i = intent("3", "c");
    assert_eq!(a.prepare(i, &context(i)), Err(Denial::Busy));
    let ids: Vec<_> = (0..=MAX_REQUESTS).map(|v| v.to_string()).collect();
    let mut a = Admission::default();
    for id in &ids[..MAX_REQUESTS] {
        let i = intent(id, "a");
        a.prepare(i, &context(i)).unwrap();
        a.cancel(id, Some("guest-1")).unwrap()
    }
    let i = intent(ids.last().unwrap(), "a");
    assert_eq!(a.prepare(i, &context(i)), Err(Denial::Capacity));
    assert_eq!(a.state(i.request), None);
    assert_eq!(a.cancel("absent", None), Err(Denial::Unknown));
}
