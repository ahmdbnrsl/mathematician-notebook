//! Closed HOST-02C rows, shared by the diagnostic adapter and trusted worker.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Row(u8);
impl Row {
    pub(crate) fn parse(value: &str) -> Option<Self> {
        let n = value.strip_prefix('N')?.parse::<u8>().ok()?;
        (n > 0 && n <= 19 && value == format!("N{n:02}")).then_some(Self(n))
    }
    pub(crate) fn number(self) -> u8 {
        self.0
    }
    pub(crate) fn id(self) -> String {
        format!("N{:02}", self.0)
    }
    pub(crate) fn mode(self) -> &'static str {
        match self.0 {
            1 | 15..=17 | 19 => "success",
            2 => "exception",
            3 => "no-ready",
            4 | 18 => "wait",
            5 => "malformed",
            6 => "partial",
            7 => "wrong-id",
            8 => "cancel-reader",
            9 | 14 => "tree-wait",
            10 => "crash",
            11 => "root-exit",
            12 => "stream-flood",
            13 => "control-flood",
            _ => unreachable!(),
        }
    }
}
