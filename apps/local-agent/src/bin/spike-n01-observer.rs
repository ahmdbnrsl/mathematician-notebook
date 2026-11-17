#[cfg(windows)]
fn main() {
    std::process::exit(notebook_local_agent::fixed_n01_observer());
}

#[cfg(not(windows))]
fn main() {
    std::process::exit(64);
}
