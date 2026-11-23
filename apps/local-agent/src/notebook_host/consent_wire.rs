//! Private fixed-size, lockstep stream protocol shared by the two Windows programs.
use std::io::{self, Read, Write};

pub(crate) type Id = [u8; 16];
pub(crate) const NONE: Id = [0; 16];
const SIZE: usize = 46;
pub(crate) const WIRE_BYTES: u32 = SIZE as u32 + 2;
pub(crate) fn invalid() -> io::Error {
    io::Error::other("invalid native consent channel")
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u8)]
pub(crate) enum Kind {
    Hello = 1,
    Poll,
    Approve,
    Deny,
    Idle,
    Pending,
    Approved,
    Denied,
    Expired,
    Claimed,
    Rejected,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct Frame {
    pub kind: Kind,
    pub seq: u64,
    pub instance: Id,
    pub id: Id,
    pub ms: u32,
}
impl Frame {
    fn valid(self) -> bool {
        use Kind::*;
        let has_request = !matches!(self.kind, Hello | Poll | Idle);
        self.instance != NONE
            && (self.seq == 0) == (self.kind == Hello)
            && (self.id != NONE) == has_request
            && if matches!(self.kind, Pending | Approved) {
                (1..=60000).contains(&self.ms)
            } else {
                self.ms == 0
            }
    }
    pub fn read(mut input: impl Read) -> io::Result<Self> {
        let mut length = [0; 2];
        input.read_exact(&mut length)?;
        if u16::from_be_bytes(length) as usize != SIZE {
            return Err(invalid());
        }
        let mut bytes = [0; SIZE];
        input.read_exact(&mut bytes)?;
        let kinds = [
            Kind::Hello,
            Kind::Poll,
            Kind::Approve,
            Kind::Deny,
            Kind::Idle,
            Kind::Pending,
            Kind::Approved,
            Kind::Denied,
            Kind::Expired,
            Kind::Claimed,
            Kind::Rejected,
        ];
        if bytes[0] != 1 {
            return Err(invalid());
        }
        let kind = *kinds
            .get(usize::from(bytes[1].checked_sub(1).ok_or_else(invalid)?))
            .ok_or_else(invalid)?;
        // Offsets are fixed by version 1 and checked by the fixed array size.
        let frame = Self {
            kind,
            seq: u64::from_be_bytes(bytes[2..10].try_into().unwrap()),
            instance: bytes[10..26].try_into().unwrap(),
            id: bytes[26..42].try_into().unwrap(),
            ms: u32::from_be_bytes(bytes[42..46].try_into().unwrap()),
        };
        if frame.valid() {
            Ok(frame)
        } else {
            Err(invalid())
        }
    }
    pub fn write(self, mut output: impl Write) -> io::Result<()> {
        if !self.valid() {
            return Err(invalid());
        }
        let mut bytes = [0; WIRE_BYTES as usize];
        bytes[..2].copy_from_slice(&(SIZE as u16).to_be_bytes());
        bytes[2] = 1;
        bytes[3] = self.kind as u8;
        bytes[4..12].copy_from_slice(&self.seq.to_be_bytes());
        bytes[12..28].copy_from_slice(&self.instance);
        bytes[28..44].copy_from_slice(&self.id);
        bytes[44..].copy_from_slice(&self.ms.to_be_bytes());
        output.write_all(&bytes)
    }
    pub fn command(self, instance: Id, seq: u64) -> io::Result<()> {
        if self.instance == instance
            && self.seq == seq
            && matches!(self.kind, Kind::Poll | Kind::Approve | Kind::Deny)
        {
            Ok(())
        } else {
            Err(invalid())
        }
    }
    pub fn reply_to(self, cmd: Self) -> io::Result<()> {
        use Kind::*;
        let allowed = match cmd.kind {
            Poll => matches!(
                self.kind,
                Idle | Pending | Approved | Denied | Expired | Claimed | Rejected
            ),
            Approve => matches!(self.kind, Approved | Rejected),
            Deny => matches!(self.kind, Denied | Rejected),
            _ => false,
        };
        if allowed
            && self.seq == cmd.seq
            && self.instance == cmd.instance
            && (cmd.kind == Poll || self.id == cmd.id)
        {
            Ok(())
        } else {
            Err(invalid())
        }
    }
}
pub(crate) fn public_code(id: Id) -> String {
    id.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_strict_frames() {
        let hello = Frame {
            kind: Kind::Hello,
            seq: 0,
            instance: [1; 16],
            id: NONE,
            ms: 0,
        };
        let mut bytes = Vec::new();
        hello.write(&mut bytes).unwrap();
        assert_eq!(Frame::read(&bytes[..]).unwrap(), hello);
        for end in 0..bytes.len() {
            assert!(Frame::read(&bytes[..end]).is_err());
        }
        for (offset, bad) in [
            (0, 255),
            (1, 47),
            (2, 0),
            (3, 255),
            (11, 1),
            (28, 1),
            (47, 1),
        ] {
            let mut corrupt = bytes.clone();
            corrupt[offset] = bad;
            assert!(Frame::read(&corrupt[..]).is_err());
        }
    }
    #[test]
    fn reject_replay_and_misbound_replies() {
        let cmd = Frame {
            kind: Kind::Approve,
            seq: 2,
            instance: [1; 16],
            id: [2; 16],
            ms: 0,
        };
        assert!(cmd.command([3; 16], 2).is_err());
        assert!(cmd.command(cmd.instance, 1).is_err());
        let reply = Frame {
            kind: Kind::Approved,
            ms: 500,
            ..cmd
        };
        assert!(reply.reply_to(cmd).is_ok());
        assert!(cmd.reply_to(reply).is_err());
        assert!(
            Frame {
                id: [3; 16],
                ..reply
            }
            .reply_to(cmd)
            .is_err()
        );
    }
}
