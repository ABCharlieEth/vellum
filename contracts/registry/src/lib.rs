//! Vellum registry: an open list of viewers.
//!
//! A viewer is anyone an account holder may want to show their confidential
//! balance and payments to: an accountant, a tax adviser, a compliance desk,
//! or the holder themself. A viewer enrolls a public viewing key here and
//! gets a number. A holder names that number when registering an account,
//! and from then on that viewer, and nobody else, can read the account.
//!
//! Three rules, all enforced here:
//!
//! - Anyone can enroll. There is no manager who decides who may be a viewer.
//! - A key can never be changed or removed. A holder's choice of viewer
//!   cannot be redirected to somebody else later, by anyone.
//! - The contract has no admin and cannot be upgraded.
//!
//! The confidential token reads keys through `get_key`, the interface of
//! OpenZeppelin's auditor registry, so this contract can stand in for it.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, Address,
    BytesN, Env, String,
};
use stellar_confidential::auditor::storage as keys;

const DAY: u32 = 17_280;
const KEEP_BELOW: u32 = 30 * DAY;
const KEEP_FOR: u32 = 120 * DAY;
const MAX_NAME: u32 = 48;

#[contracttype]
enum Key {
    Count,
    Viewer(u32),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Viewer {
    /// The account that enrolled the key. Shown to holders, grants no power.
    pub owner: Address,
    /// A short label chosen by the viewer.
    pub name: String,
    /// The public viewing key, a point on the Grumpkin curve.
    pub key: BytesN<64>,
    pub enrolled_ledger: u32,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    NotFound = 1,
    BadName = 2,
}

#[contractevent]
pub struct Enrolled {
    #[topic]
    pub id: u32,
    #[topic]
    pub owner: Address,
    pub name: String,
    pub key: BytesN<64>,
}

#[contract]
pub struct Registry;

#[contractimpl]
impl Registry {
    /// Enroll a viewing key and get its number. The key must be a valid,
    /// non-identity curve point, or the call fails.
    pub fn enroll(e: &Env, owner: Address, name: String, key: BytesN<64>) -> u32 {
        owner.require_auth();
        if name.len() == 0 || name.len() > MAX_NAME {
            panic_with_error!(e, Error::BadName);
        }
        let id: u32 = e.storage().instance().get(&Key::Count).unwrap_or(0);
        e.storage().instance().set(&Key::Count, &(id + 1));

        // Validates the point and stores it where `get_key` reads it.
        keys::register_key(e, id, &key);
        let slot = keys::AuditorStorageKey::Key(id);
        e.storage()
            .persistent()
            .extend_ttl(&slot, KEEP_BELOW, KEEP_FOR);

        let viewer = Viewer {
            owner: owner.clone(),
            name: name.clone(),
            key: key.clone(),
            enrolled_ledger: e.ledger().sequence(),
        };
        e.storage().persistent().set(&Key::Viewer(id), &viewer);
        e.storage()
            .persistent()
            .extend_ttl(&Key::Viewer(id), KEEP_BELOW, KEEP_FOR);
        e.storage().instance().extend_ttl(KEEP_BELOW, KEEP_FOR);
        Enrolled {
            id,
            owner,
            name,
            key,
        }
        .publish(e);
        id
    }

    /// The viewing key of viewer `auditor_id`. Called by the token on every
    /// registration, transfer and withdrawal.
    pub fn get_key(e: &Env, auditor_id: u32) -> BytesN<64> {
        keys::get_key(e, auditor_id)
    }

    pub fn viewer(e: &Env, id: u32) -> Viewer {
        match e.storage().persistent().get(&Key::Viewer(id)) {
            Some(v) => v,
            None => panic_with_error!(e, Error::NotFound),
        }
    }

    /// How many viewers are enrolled. Their numbers run from 0 to this minus one.
    pub fn count(e: &Env) -> u32 {
        e.storage().instance().get(&Key::Count).unwrap_or(0)
    }
}

#[cfg(test)]
mod test;
