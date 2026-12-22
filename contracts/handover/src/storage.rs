//! Entries are extended to about 60 days whenever they are written with less
//! than about 30 days left (at five seconds a ledger). Entries that run out are
//! archived, not lost: the network restores them when they are next used.
use soroban_sdk::{contracttype, Address, Bytes, Env};

use crate::types::{Agreement, Deposit, Profile};

pub const TTL_THRESHOLD: u32 = 518_400;
pub const TTL_EXTEND_TO: u32 = 1_036_800;

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    /// Number of the last agreement. Lives with the contract instance.
    AgreementCount,
    Profile(Address),
    Agreement(u32),
    /// Agreement, deposit.
    Deposit(u32, u32),
    /// Agreement, deposit, custodian.
    HandedShare(u32, u32, Address),
}

macro_rules! persistent_entry {
    ($get:ident, $set:ident, $value:ty, |$($arg:ident: $arg_type:ty),+| $key:expr) => {
        pub fn $get(env: &Env, $($arg: $arg_type),+) -> Option<$value> {
            env.storage().persistent().get(&$key)
        }

        pub fn $set(env: &Env, $($arg: $arg_type),+, value: &$value) {
            let key = $key;
            env.storage().persistent().set(&key, value);
            extend(env, &key);
        }
    };
}

persistent_entry!(profile, set_profile, Profile, |owner: &Address| {
    DataKey::Profile(owner.clone())
});
persistent_entry!(agreement, set_agreement, Agreement, |id: u32| {
    DataKey::Agreement(id)
});
persistent_entry!(deposit, set_deposit, Deposit, |id: u32, number: u32| {
    DataKey::Deposit(id, number)
});
persistent_entry!(
    handed_share,
    set_handed_share,
    Bytes,
    |id: u32, number: u32, custodian: &Address| {
        DataKey::HandedShare(id, number, custodian.clone())
    }
);

pub fn next_agreement_id(env: &Env) -> u32 {
    let instance = env.storage().instance();
    let id = instance.get(&DataKey::AgreementCount).unwrap_or(0) + 1;
    instance.set(&DataKey::AgreementCount, &id);
    instance.extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    id
}

/// Extends the life of a deposit, if there is one with this number.
pub fn keep_deposit(env: &Env, id: u32, number: u32) {
    let key = DataKey::Deposit(id, number);
    if env.storage().persistent().has(&key) {
        extend(env, &key);
    }
}

fn extend(env: &Env, key: &DataKey) {
    env.storage()
        .persistent()
        .extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND_TO);
}
