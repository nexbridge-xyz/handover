//! Source-code escrow.
//!
//! A vendor encrypts each release of its software and splits the key among
//! custodians, sealing one share to each. This contract holds the agreement:
//! it stores the sealed shares, pays the vendor when enough custodians have
//! confirmed theirs, and decides when the shares may go to the customer.
//!
//! The contract cannot open anything and cannot stop custodians who collude.
//! It records when they are meant to act, and pays them for it.
#![no_std]

mod storage;
#[cfg(test)]
mod test;
mod types;

use soroban_sdk::{
    contract, contractevent, contractimpl, token::TokenClient, Address, Bytes, BytesN, Env, Vec,
};

pub use types::*;

pub const MAX_CUSTODIANS: u32 = 7;
/// A sealed share takes 1,169 bytes in the format of `src/envelope.ts`.
pub const MAX_SEALED_BYTES: u32 = 2_048;
pub const MAX_TEXT_BYTES: u32 = 256;

#[contractevent]
pub struct Opened {
    #[topic]
    pub id: u32,
    #[topic]
    pub vendor: Address,
    #[topic]
    pub customer: Address,
}

#[contractevent]
pub struct Deposited {
    #[topic]
    pub id: u32,
    pub number: u32,
    pub archive_hash: BytesN<32>,
}

/// Enough custodians hold a working share of this deposit.
#[contractevent]
pub struct Protected {
    #[topic]
    pub id: u32,
    pub number: u32,
    /// What the vendor was paid for it.
    pub paid: i128,
}

#[contractevent]
pub struct ReleaseRequested {
    #[topic]
    pub id: u32,
    /// The release opens then unless the vendor checks in first.
    pub opens_at: u64,
}

#[contractevent]
pub struct ReleaseCancelled {
    #[topic]
    pub id: u32,
}

#[contractevent]
pub struct ReleaseOrdered {
    #[topic]
    pub id: u32,
}

#[contractevent]
pub struct HandedOver {
    #[topic]
    pub id: u32,
    #[topic]
    pub custodian: Address,
}

#[contractevent]
pub struct Closed {
    #[topic]
    pub id: u32,
}

#[contract]
pub struct Handover;

#[contractimpl]
impl Handover {
    /// Publishes or replaces the key that others seal shares to.
    pub fn publish_key(env: Env, owner: Address, key: EncryptionKey) {
        owner.require_auth();
        storage::set_encryption_key(&env, &owner, &key);
    }

    /// The customer opens an agreement and pays in `funds` for maintenance,
    /// plus the custodians' fees for a release. The vendor accepts by making
    /// the first deposit. Returns the agreement's number.
    pub fn open(env: Env, terms: Terms, funds: i128) -> Result<u32, Error> {
        terms.customer.require_auth();
        check_terms(&terms)?;
        if funds < 0 {
            return Err(Error::InvalidAmount);
        }
        let release_reserve = terms.release_cost()?;
        let total = funds
            .checked_add(release_reserve)
            .ok_or(Error::InvalidAmount)?;
        let id = storage::next_agreement_id(&env);
        let agreement = Agreement {
            funds,
            reserved: 0,
            release_reserve,
            last_paid_at: 0,
            last_check_in: env.ledger().timestamp(),
            deposits: 0,
            protected: 0,
            requested_at: 0,
            ordered: false,
            closed: false,
            handed_over: Vec::new(&env),
            terms,
        };
        storage::set_agreement(&env, id, &agreement);
        let terms = &agreement.terms;
        Opened {
            id,
            vendor: terms.vendor.clone(),
            customer: terms.customer.clone(),
        }
        .publish(&env);
        pay_in(&env, terms, &terms.customer, total);
        Ok(id)
    }

    /// Adds money for later maintenance fees.
    pub fn fund(env: Env, from: Address, id: u32, amount: i128) -> Result<(), Error> {
        from.require_auth();
        let mut agreement = active(&env, id)?;
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        agreement.funds = agreement
            .funds
            .checked_add(amount)
            .ok_or(Error::InvalidAmount)?;
        storage::set_agreement(&env, id, &agreement);
        pay_in(&env, &agreement.terms, &from, amount);
        Ok(())
    }

    /// The vendor deposits a release. `number` must be the next deposit number,
    /// because the shares are sealed to it. `shares` follow the order of the
    /// custodians in the terms. If a fee is due and the money is there, it is
    /// set aside until the custodians confirm. Also counts as a check-in.
    pub fn deposit(
        env: Env,
        id: u32,
        number: u32,
        release: Release,
        shares: Vec<SealedShare>,
    ) -> Result<(), Error> {
        let mut agreement = active(&env, id)?;
        agreement.terms.vendor.require_auth();
        if number != agreement.deposits + 1 {
            return Err(Error::WrongDeposit);
        }
        if release.version.is_empty()
            || release.version.len() > MAX_TEXT_BYTES
            || release.archive_uri.len() > MAX_TEXT_BYTES
        {
            return Err(Error::InvalidRelease);
        }
        let custodians = &agreement.terms.custodians;
        if shares.len() != custodians.len() {
            return Err(Error::InvalidShares);
        }
        for (custodian, share) in custodians.iter().zip(shares.iter()) {
            check_sealed(&env, &custodian, &share.key_id, &share.sealed)?;
        }

        let now = env.ledger().timestamp();
        let cost = agreement.terms.deposit_cost()?;
        let due = agreement.last_paid_at == 0
            || now >= agreement.last_paid_at + agreement.terms.fee_every;
        if agreement.reserved == 0 && due && agreement.funds >= cost {
            agreement.funds -= cost;
            agreement.reserved = cost;
        }
        agreement.deposits = number;
        record_check_in(&env, id, &mut agreement);
        storage::set_agreement(&env, id, &agreement);
        Deposited {
            id,
            number,
            archive_hash: release.archive_hash.clone(),
        }
        .publish(&env);
        let deposit = Deposit {
            release,
            shares,
            confirmed: Vec::new(&env),
            deposited_at: now,
        };
        storage::set_deposit(&env, id, number, &deposit);
        Ok(())
    }

    /// A custodian states that it opened its share of the latest deposit, that
    /// the share matches its commitment, and that the archive matches its hash.
    /// The confirmation that completes the threshold pays the vendor and the
    /// custodians who confirmed.
    pub fn confirm(env: Env, custodian: Address, id: u32, number: u32) -> Result<(), Error> {
        custodian.require_auth();
        let mut agreement = active(&env, id)?;
        check_custodian(&agreement.terms, &custodian)?;
        if number == 0 || number != agreement.deposits {
            return Err(Error::WrongDeposit);
        }
        let mut deposit = storage::deposit(&env, id, number).ok_or(Error::WrongDeposit)?;
        if deposit.confirmed.contains(&custodian) {
            return Err(Error::AlreadyDone);
        }
        deposit.confirmed.push_back(custodian);
        storage::set_deposit(&env, id, number, &deposit);
        if deposit.confirmed.len() != agreement.terms.threshold {
            return Ok(());
        }

        let is_paid = agreement.reserved > 0;
        agreement.protected = number;
        if is_paid {
            agreement.reserved = 0;
            agreement.last_paid_at = env.ledger().timestamp();
        }
        storage::set_agreement(&env, id, &agreement);
        let terms = &agreement.terms;
        let paid = if is_paid { terms.vendor_fee } else { 0 };
        Protected { id, number, paid }.publish(&env);
        if is_paid {
            pay_out(&env, terms, &terms.vendor, paid);
            for custodian in deposit.confirmed.iter() {
                pay_out(&env, terms, &custodian, terms.custodian_fee);
            }
        }
        Ok(())
    }

    /// The vendor shows that it is still there. Cancels a pending request.
    pub fn check_in(env: Env, id: u32) -> Result<(), Error> {
        let mut agreement = active(&env, id)?;
        agreement.terms.vendor.require_auth();
        record_check_in(&env, id, &mut agreement);
        storage::set_agreement(&env, id, &agreement);
        storage::keep_deposit(&env, id, agreement.protected);
        Ok(())
    }

    /// The customer asks for the source after the vendor missed a check-in.
    /// The vendor has `answer_period` seconds to check in and cancel this.
    pub fn request_release(env: Env, id: u32) -> Result<(), Error> {
        let mut agreement = active(&env, id)?;
        let terms = &agreement.terms;
        terms.customer.require_auth();
        if agreement.protected == 0 {
            return Err(Error::NothingProtected);
        }
        if agreement.requested_at != 0 {
            return Err(Error::AlreadyDone);
        }
        let now = env.ledger().timestamp();
        if now <= agreement.last_check_in + terms.check_in_every {
            return Err(Error::VendorNotOverdue);
        }
        let opens_at = now + terms.answer_period;
        agreement.requested_at = now;
        storage::set_agreement(&env, id, &agreement);
        ReleaseRequested { id, opens_at }.publish(&env);
        Ok(())
    }

    /// The arbiter opens the release at once, for cases that a missed check-in
    /// does not show, such as a bankrupt vendor whose script still checks in.
    pub fn order_release(env: Env, id: u32) -> Result<(), Error> {
        let mut agreement = active(&env, id)?;
        agreement.terms.arbiter.require_auth();
        if agreement.protected == 0 {
            return Err(Error::NothingProtected);
        }
        agreement.ordered = true;
        storage::set_agreement(&env, id, &agreement);
        ReleaseOrdered { id }.publish(&env);
        Ok(())
    }

    /// Once the release is open, a custodian passes on its share of the last
    /// protected deposit, sealed to the customer's key `key_id`. The first ones,
    /// up to the threshold, are paid. A custodian may send its share again, for
    /// example after the customer replaced its key.
    pub fn hand_over(
        env: Env,
        custodian: Address,
        id: u32,
        key_id: BytesN<32>,
        sealed: Bytes,
    ) -> Result<(), Error> {
        custodian.require_auth();
        let mut agreement = storage::agreement(&env, id).ok_or(Error::NoAgreement)?;
        if stage(&env, &agreement) != Stage::Released {
            return Err(Error::ReleaseNotOpen);
        }
        check_custodian(&agreement.terms, &custodian)?;
        check_sealed(&env, &agreement.terms.customer, &key_id, &sealed)?;
        storage::set_handed_share(&env, id, &custodian, &sealed);
        HandedOver {
            id,
            custodian: custodian.clone(),
        }
        .publish(&env);
        if agreement.handed_over.contains(&custodian) {
            return Ok(());
        }
        agreement.handed_over.push_back(custodian.clone());
        let fee = agreement.terms.custodian_fee;
        let is_paid = agreement.handed_over.len() <= agreement.terms.threshold;
        if is_paid {
            agreement.release_reserve -= fee;
        }
        storage::set_agreement(&env, id, &agreement);
        if is_paid {
            pay_out(&env, &agreement.terms, &custodian, fee);
        }
        Ok(())
    }

    /// The customer ends an agreement that was not released and takes back all
    /// the money left in it.
    pub fn close(env: Env, id: u32) -> Result<(), Error> {
        let mut agreement = active(&env, id)?;
        agreement.terms.customer.require_auth();
        let refund = agreement.funds + agreement.reserved + agreement.release_reserve;
        agreement.funds = 0;
        agreement.reserved = 0;
        agreement.release_reserve = 0;
        agreement.closed = true;
        storage::set_agreement(&env, id, &agreement);
        Closed { id }.publish(&env);
        pay_out(&env, &agreement.terms, &agreement.terms.customer, refund);
        Ok(())
    }

    /// The customer takes back unspent maintenance money. After a release that
    /// includes money set aside for a deposit that was never confirmed.
    pub fn withdraw(env: Env, id: u32) -> Result<i128, Error> {
        let mut agreement = storage::agreement(&env, id).ok_or(Error::NoAgreement)?;
        agreement.terms.customer.require_auth();
        let mut amount = agreement.funds;
        agreement.funds = 0;
        if stage(&env, &agreement) == Stage::Released {
            amount += agreement.reserved;
            agreement.reserved = 0;
        }
        storage::set_agreement(&env, id, &agreement);
        pay_out(&env, &agreement.terms, &agreement.terms.customer, amount);
        Ok(amount)
    }

    pub fn encryption_key(env: Env, owner: Address) -> Option<EncryptionKey> {
        storage::encryption_key(&env, &owner)
    }

    pub fn agreement(env: Env, id: u32) -> Option<Agreement> {
        storage::agreement(&env, id)
    }

    pub fn stage(env: Env, id: u32) -> Option<Stage> {
        storage::agreement(&env, id).map(|agreement| stage(&env, &agreement))
    }

    pub fn get_deposit(env: Env, id: u32, number: u32) -> Option<Deposit> {
        storage::deposit(&env, id, number)
    }

    /// The share a custodian passed on, sealed to the customer.
    pub fn handed_share(env: Env, id: u32, custodian: Address) -> Option<Bytes> {
        storage::handed_share(&env, id, &custodian)
    }
}

fn stage(env: &Env, agreement: &Agreement) -> Stage {
    let opens_at = agreement.requested_at + agreement.terms.answer_period;
    if agreement.closed {
        Stage::Closed
    } else if agreement.ordered
        || (agreement.requested_at != 0 && env.ledger().timestamp() >= opens_at)
    {
        Stage::Released
    } else if agreement.requested_at != 0 {
        Stage::ReleaseRequested
    } else if agreement.protected != 0 {
        Stage::Protected
    } else {
        Stage::AwaitingDeposit
    }
}

/// Loads an agreement that is neither closed nor released.
fn active(env: &Env, id: u32) -> Result<Agreement, Error> {
    let agreement = storage::agreement(env, id).ok_or(Error::NoAgreement)?;
    match stage(env, &agreement) {
        Stage::Closed => Err(Error::AgreementClosed),
        Stage::Released => Err(Error::AlreadyReleased),
        _ => Ok(agreement),
    }
}

fn record_check_in(env: &Env, id: u32, agreement: &mut Agreement) {
    agreement.last_check_in = env.ledger().timestamp();
    if agreement.requested_at != 0 {
        agreement.requested_at = 0;
        ReleaseCancelled { id }.publish(env);
    }
}

fn check_terms(terms: &Terms) -> Result<(), Error> {
    let custodians = &terms.custodians;
    let has_duplicate = custodians
        .iter()
        .enumerate()
        .any(|(i, custodian)| custodians.last_index_of(&custodian) != Some(i as u32));
    let is_party = custodians.contains(&terms.vendor) || custodians.contains(&terms.customer);
    // One custodian alone must never be able to open the archive.
    let bad_threshold = terms.threshold < 2 || terms.threshold > custodians.len();
    if custodians.len() > MAX_CUSTODIANS || has_duplicate || is_party || bad_threshold {
        return Err(Error::InvalidCustodians);
    }
    if terms.vendor == terms.customer
        || terms.arbiter == terms.vendor
        || terms.arbiter == terms.customer
    {
        return Err(Error::InvalidParties);
    }
    if terms.vendor_fee < 0 || terms.custodian_fee < 0 {
        return Err(Error::InvalidAmount);
    }
    let periods = [terms.fee_every, terms.check_in_every, terms.answer_period];
    if periods.iter().any(|&p| p == 0 || p > MAX_PERIOD) {
        return Err(Error::InvalidPeriod);
    }
    Ok(())
}

fn check_custodian(terms: &Terms, address: &Address) -> Result<(), Error> {
    if terms.custodians.contains(address) {
        Ok(())
    } else {
        Err(Error::NotACustodian)
    }
}

/// Checks that something was sealed to the key its reader has now.
fn check_sealed(
    env: &Env,
    reader: &Address,
    key_id: &BytesN<32>,
    sealed: &Bytes,
) -> Result<(), Error> {
    if sealed.is_empty() || sealed.len() > MAX_SEALED_BYTES {
        return Err(Error::InvalidShares);
    }
    let key = storage::encryption_key(env, reader).ok_or(Error::NoEncryptionKey)?;
    if env.crypto().sha256(key.as_ref()).to_bytes() != *key_id {
        return Err(Error::KeyReplaced);
    }
    Ok(())
}

fn pay_in(env: &Env, terms: &Terms, from: &Address, amount: i128) {
    if amount > 0 {
        let contract = env.current_contract_address();
        TokenClient::new(env, &terms.token).transfer(from, &contract, &amount);
    }
}

fn pay_out(env: &Env, terms: &Terms, to: &Address, amount: i128) {
    if amount > 0 {
        let contract = env.current_contract_address();
        TokenClient::new(env, &terms.token).transfer(&contract, to, &amount);
    }
}
