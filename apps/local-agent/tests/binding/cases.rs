use super::execution_admission::{binding::*, *};
use std::sync::{Barrier, Mutex};

fn source(id: &str) -> Source<'_> {
    Source {
        id,
        language: "python",
        revision: 1,
        bytes: id.as_bytes(),
    }
}
fn edge<'a>(id: &'a str, parent: &'a str, child: &'a str) -> Edge<'a> {
    Edge {
        id,
        parent,
        child,
        kind: EdgeKind::Data {
            required_revision: 1,
        },
    }
}
fn cells() -> [Source<'static>; 5] {
    [
        source("x"),
        source("a"),
        Source {
            language: "lean",
            ..source("b")
        },
        Source {
            bytes: b"abc",
            ..source("z")
        },
        Source {
            language: "markdown",
            ..source("prose")
        },
    ]
}
fn edges() -> [Edge<'static>; 5] {
    [
        edge("xa", "x", "a"),
        edge("xb", "x", "b"),
        edge("az", "a", "z"),
        edge("bz", "b", "z"),
        Edge {
            kind: EdgeKind::Reference,
            ..edge("zx", "z", "x")
        },
    ]
}
fn view<'a>(cells: &'a [Source<'a>], edges: &'a [Edge<'a>]) -> Notebook<'a> {
    Notebook {
        host: "host-a",
        owner: "alice",
        notebook: "book",
        cells,
        edges,
    }
}
fn request<'a>(target: Cell<'a>) -> Intent<'a> {
    Intent {
        request: "manual-1",
        host: "host-a",
        target,
        trigger: Trigger::Manual,
        units: 42,
    }
}
fn facts<'a>(i: Intent<'a>, current: Notebook<'a>) -> Context<'a, Notebook<'a>> {
    Context {
        host: "host-a",
        authenticated_owner: Some("alice"),
        reviewed_manual_intent: Some(i),
        current,
        available: Some(i.target.language),
    }
}
fn book<'a>() -> VerifiedAdmission<'a> {
    VerifiedAdmission::new("host-a").unwrap()
}

#[test]
fn diamond_golden_bytes_are_order_independent_and_references_do_not_schedule() {
    let (mut c, mut e) = (cells(), edges());
    for _ in 0..2 {
        let v = view(&c, &e);
        let b = v.bind("z").unwrap();
        let cell = b.cell();
        assert_eq!(
            cell.sha256,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        let hex: String = cell
            .dependency_sha256
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        assert_eq!(
            hex,
            "8242a6aa80923ddbc7e920dcc9dac97af8eb65bb786ec2c6bb51126a9d3bcfd9"
        );
        assert_eq!(
            cell.inputs,
            &[
                Input {
                    cell: "a",
                    revision: 1
                },
                Input {
                    cell: "b",
                    revision: 1
                }
            ]
        );
        for target in ["b", "z"] {
            let bound = v.bind(target).unwrap();
            let i = request(bound.cell());
            let ctx = facts(i, v);
            let mut a = book();
            a.prepare(i, &ctx).unwrap();
            a.reserve(i.request, &ctx).unwrap();
            assert_eq!(a.state(i.request), Some(State::Reserved(i)));
        }
        c.reverse();
        e[4].parent = "absent";
        e[..4].reverse();
    }
}

#[test]
fn forged_source_fingerprint_or_incomplete_direct_inputs_are_terminal() {
    let (c, e) = (cells(), edges());
    let v = view(&c, &e);
    let b = v.bind("z").unwrap();
    let cell = b.cell();
    for target in [
        Cell {
            sha256: &"0".repeat(64),
            ..cell
        },
        Cell {
            dependency_sha256: [9; 32],
            ..cell
        },
        Cell {
            inputs: &cell.inputs[..1],
            ..cell
        },
    ] {
        let i = request(target);
        let ctx = facts(i, v);
        let mut a = book();
        assert_eq!(a.prepare(i, &ctx), Err(Denial::Stale));
        assert_eq!(a.state(i.request), Some(State::Rejected(Denial::Stale)));
        assert_eq!(a.prepare(i, &ctx), Err(Denial::Duplicate));
        assert_eq!(a.reserve(i.request, &ctx), Err(Denial::WrongState));
    }
}

#[test]
fn reservation_rehashes_root_transitive_bytes_versions_language_and_topology() {
    let (c, e) = (cells(), edges());
    let v = view(&c, &e);
    let b = v.bind("z").unwrap();
    let i = request(b.cell());
    let ctx = facts(i, v);
    for alteration in 0..8 {
        let (mut current, mut links) = (c, e);
        match alteration {
            0 => current[3].bytes = b"abc\r\n",
            1 => current[3].revision += 1,
            2 => current[3].language = "lean",
            3 => current[0].bytes = b"X",
            4 => {
                current[0].revision = 2;
                for link in &mut links[..2] {
                    link.kind = EdgeKind::Data {
                        required_revision: 2,
                    }
                }
            }
            5 => links[1].kind = EdgeKind::Reference,
            6 => links[0].id = "fresh-edge",
            _ => current[0].language = "lean",
        }
        let mut a = book();
        a.prepare(i, &ctx).unwrap();
        assert_eq!(
            a.reserve(i.request, &facts(i, view(&current, &links))),
            Err(Denial::Stale)
        );
        assert_eq!(a.state(i.request), Some(State::Stale(Denial::Stale)));
        assert_eq!(a.reserve(i.request, &ctx), Err(Denial::WrongState));
    }
}

#[test]
fn cycles_missing_inputs_and_unsatisfied_input_revisions_fail_closed() {
    let (c, e) = (cells(), edges());
    let v = view(&c, &e);
    let b = v.bind("z").unwrap();
    let i = request(b.cell());
    for (link, why) in [
        (edge("zx", "z", "x"), SnapshotError::Cycle.into()),
        (
            edge("zx", "absent", "x"),
            SnapshotError::MissingInput.into(),
        ),
        (
            Edge {
                kind: EdgeKind::Data {
                    required_revision: 2,
                },
                ..edge("ab", "a", "b")
            },
            Denial::Stale,
        ),
        (
            Edge {
                kind: EdgeKind::Data {
                    required_revision: 0,
                },
                ..edge("ab", "a", "b")
            },
            Denial::InvalidRevision,
        ),
    ] {
        let mut links = e;
        links[4] = link;
        let mut a = book();
        a.prepare(i, &facts(i, v)).unwrap();
        assert_eq!(a.reserve(i.request, &facts(i, view(&c, &links))), Err(why));
        assert_eq!(a.reserve(i.request, &facts(i, v)), Err(Denial::WrongState));
    }
    assert_eq!(
        v.bind("absent").err(),
        Some(SnapshotError::MissingTarget.into())
    );
}

#[test]
fn duplicate_ids_malformed_metadata_and_unsupported_sources_have_exact_codes() {
    let (c, e) = (cells(), edges());
    for (key, why) in [
        ("a", SnapshotError::DuplicateCell.into()),
        ("../z", Denial::InvalidId),
    ] {
        let mut x = c;
        x[3].id = key;
        assert_eq!(view(&x, &e).bind("z").err(), Some(why));
    }
    for (link, why) in [
        (edge("xa", "x", "z"), SnapshotError::DuplicateEdge.into()),
        (
            edge("extra", "x", "a"),
            SnapshotError::DuplicateInput.into(),
        ),
        (edge("!", "x", "a"), Denial::InvalidId),
    ] {
        let mut links = e;
        links[4] = link;
        assert_eq!(view(&c, &links).bind("z").err(), Some(why));
    }
    for (s, why) in [
        (
            Source {
                revision: 0,
                ..c[0]
            },
            Denial::InvalidRevision,
        ),
        (
            Source {
                language: "plot",
                ..c[0]
            },
            SnapshotError::UnsupportedLanguage.into(),
        ),
        (
            Source {
                bytes: &[255],
                ..c[0]
            },
            SnapshotError::InvalidText.into(),
        ),
    ] {
        let mut x = c;
        x[0] = s;
        assert_eq!(view(&x, &e).bind("z").err(), Some(why));
    }
}

#[test]
fn binding_preserves_utf8_normalization_bom_and_line_endings() {
    let mut seen = std::collections::BTreeSet::new();
    for text in ["é", "e\u{301}", "é\n", "é\r\n", "\u{feff}é", ""] {
        let c = [Source {
            bytes: text.as_bytes(),
            ..source("x")
        }];
        let b = view(&c, &[]).bind("x").unwrap();
        assert!(seen.insert(b.cell().sha256.to_owned()));
    }
}

#[test]
fn host_attribution_owner_notebook_and_review_are_independent() {
    let (c, e) = (cells(), edges());
    let v = view(&c, &e);
    let b = v.bind("z").unwrap();
    let i = request(b.cell());
    for (current, why) in [
        (Notebook { host: "other", ..v }, Denial::WrongHost),
        (
            Notebook {
                owner: "other",
                ..v
            },
            Denial::WrongTarget,
        ),
        (
            Notebook {
                notebook: "other",
                ..v
            },
            Denial::WrongTarget,
        ),
    ] {
        assert_eq!(book().prepare(i, &facts(i, current)), Err(why));
    }
    let mut a = book();
    let ctx = facts(i, v);
    a.prepare(i, &ctx).unwrap();
    assert_eq!(
        a.reserve(
            i.request,
            &Context {
                host: "other",
                ..facts(i, v)
            }
        ),
        Err(Denial::WrongHost)
    );
    assert_eq!(
        a.reserve(
            i.request,
            &Context {
                authenticated_owner: Some("bob"),
                ..facts(i, v)
            }
        ),
        Err(Denial::Unauthenticated)
    );
    assert_eq!(
        a.cancel(i.request, "host-a", Some("bob")),
        Err(Denial::Unauthenticated)
    );
    assert_eq!(
        a.cancel(i.request, "other", Some("alice")),
        Err(Denial::WrongHost)
    );
    for (current, why) in [
        (
            Notebook {
                host: "wrong-epoch",
                ..v
            },
            Denial::WrongHost,
        ),
        (Notebook { owner: "bob", ..v }, Denial::WrongTarget),
        (
            Notebook {
                notebook: "other",
                ..v
            },
            Denial::WrongTarget,
        ),
    ] {
        assert_eq!(a.reserve(i.request, &facts(i, current)), Err(why));
    }
    assert_eq!(a.state(i.request), Some(State::Prepared(i)));
    assert_eq!(
        a.reserve(
            i.request,
            &Context {
                reviewed_manual_intent: Some(Intent { units: 1, ..i }),
                ..facts(i, v)
            }
        ),
        Err(Denial::NoConsent)
    );
    assert_eq!(
        book().prepare(
            Intent {
                host: "another",
                ..i
            },
            &ctx
        ),
        Err(Denial::WrongHost)
    );
    assert_eq!(
        book().prepare(
            i,
            &Context {
                reviewed_manual_intent: None,
                ..facts(i, v)
            }
        ),
        Err(Denial::NoConsent)
    );
    assert_eq!(
        book().prepare(
            i,
            &Context {
                authenticated_owner: None,
                ..facts(i, v)
            }
        ),
        Err(Denial::Unauthenticated)
    );
}

#[test]
fn automatic_origins_including_retry_cannot_mint_manual_consent() {
    let (c, e) = (cells(), edges());
    let v = view(&c, &e);
    let b = v.bind("z").unwrap();
    for trigger in [
        Trigger::Open,
        Trigger::Import,
        Trigger::Sync,
        Trigger::Collaboration,
        Trigger::Edit,
        Trigger::DependencyChange,
        Trigger::AutomaticRetry,
    ] {
        let i = Intent {
            trigger,
            ..request(b.cell())
        };
        let mut a = book();
        assert_eq!(a.prepare(i, &facts(i, v)), Err(Denial::Automatic));
        assert_eq!(a.state(i.request), Some(State::Rejected(Denial::Automatic)));
    }
}

#[test]
fn graph_source_and_fan_in_limits_bound_work() {
    let big = vec![b'x'; MAX_CELL_BYTES + 1];
    let (mut c, e) = (cells(), edges());
    c[0].bytes = &big;
    let limit = Some(SnapshotError::Limit.into());
    assert_eq!(view(&c, &e).bind("z").err(), limit);
    c[0].bytes = &big[..MAX_CELL_BYTES];
    assert!(view(&c, &e).bind("z").is_ok());
    assert_eq!(
        view(&vec![source("x"); MAX_NODES + 1], &[]).bind("x").err(),
        limit
    );
    assert_eq!(view(&c, &vec![e[0]; MAX_EDGES + 1]).bind("z").err(), limit);
    let names: Vec<_> = (0..=MAX_INPUTS).map(|k| format!("p{k}")).collect();
    let mut nodes: Vec<_> = names.iter().map(|n| source(n)).collect();
    nodes.push(source("z"));
    let links: Vec<_> = names.iter().map(|n| edge(n, n, "z")).collect();
    assert_eq!(view(&nodes, &links).bind("z").err(), limit);
    assert!(view(&nodes, &links[..MAX_INPUTS]).bind("z").is_ok());
    for s in &mut nodes {
        s.bytes = &big[..MAX_CELL_BYTES];
    }
    assert!(view(&nodes, &links[..3]).bind("z").is_ok());
    assert_eq!(view(&nodes, &links[..4]).bind("z").err(), limit);
}

#[test]
fn observed_change_invalidates_only_affected_live_entries() {
    let (c, e) = (cells(), edges());
    let v = view(&c, &e);
    let b = v.bind("z").unwrap();
    let i = request(b.cell());
    let other = v.bind("b").unwrap();
    let j = Intent {
        request: "other",
        ..request(other.cell())
    };
    let mut a = book();
    a.prepare(i, &facts(i, v)).unwrap();
    a.reserve(i.request, &facts(i, v)).unwrap();
    a.prepare(j, &facts(j, v)).unwrap();
    let mut edited = c;
    edited[1].bytes = b"new";
    let current = view(&edited, &e);
    assert_eq!(
        a.changed(&Notebook {
            host: "other",
            ..current
        }),
        Err(Denial::WrongHost)
    );
    a.changed(&Notebook {
        owner: "other",
        ..current
    })
    .unwrap();
    a.changed(&Notebook {
        notebook: "other",
        ..current
    })
    .unwrap();
    assert_eq!(a.state(i.request), Some(State::Reserved(i)));
    assert_eq!(a.changed(&current), Ok(1));
    a.changed(&v).unwrap();
    assert_eq!(a.state(i.request), Some(State::Stale(Denial::Stale)));
    assert_eq!(a.prepare(i, &facts(i, v)), Err(Denial::Duplicate));
    a.reserve(j.request, &facts(j, v)).unwrap();
    edited[0].bytes = &[255];
    assert_eq!(a.changed(&view(&edited, &e)), Ok(1));
    assert_eq!(
        a.state(j.request),
        Some(State::Stale(SnapshotError::InvalidText.into()))
    );
}

#[test]
fn checked_aggregate_budget_rejects_u64_overflow() {
    let (c, e) = (cells(), edges());
    let v = view(&c, &e);
    let target = v.bind("z").unwrap();
    let i = request(target.cell());
    let mut a = book();
    a.prepare(i, &facts(i, v)).unwrap();
    a.reserve(i.request, &facts(i, v)).unwrap();
    let b = v.bind("b").unwrap();
    let j = Intent {
        request: "overflow",
        units: u64::MAX,
        ..request(b.cell())
    };
    assert_eq!(a.prepare(j, &facts(j, v)), Err(Denial::Budget));
    assert_eq!(a.state(i.request), Some(State::Reserved(i)));
}

#[test]
fn cancel_reserve_race_is_serial_and_cannot_reactivate() {
    let (c, e) = (cells(), edges());
    let v = view(&c, &e);
    let b = v.bind("z").unwrap();
    let i = request(b.cell());
    let ctx = facts(i, v);
    let mut a = book();
    a.prepare(i, &ctx).unwrap();
    let shared = Mutex::new(a);
    let ready = Barrier::new(2);
    std::thread::scope(|s| {
        let reserve = s.spawn(|| {
            ready.wait();
            shared.lock().unwrap().reserve(i.request, &ctx)
        });
        ready.wait();
        shared
            .lock()
            .unwrap()
            .cancel(i.request, i.host, Some("alice"))
            .unwrap();
        assert!(matches!(
            reserve.join().unwrap(),
            Ok(()) | Err(Denial::WrongState)
        ));
    });
    let mut a = shared.into_inner().unwrap();
    assert_eq!(a.state(i.request), Some(State::Cancelled));
    assert_eq!(a.prepare(i, &ctx), Err(Denial::Duplicate));
    assert_eq!(a.reserve(i.request, &ctx), Err(Denial::WrongState));
}
