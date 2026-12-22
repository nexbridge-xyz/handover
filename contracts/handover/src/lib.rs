//! Source-code escrow.
//!
//! A vendor's build server encrypts each release of the vendor's software and
//! splits the key between the customer and a group of custodians. This contract
//! holds the agreement: it stores the sealed parts of the key, pays the vendor
//! when enough custodians have confirmed a deposit, decides when the custodians
//! may hand over their shares, and pays them for genuine ones.
//!
//! The contract cannot open anything, and it cannot stop custodians from giving
//! their shares away early. All of them together still lack the customer's part.
#![no_std]

mod storage;
#[cfg(test)]
mod test;
mod types;

use soroban_sdk::{
    contract, contractevent, contractimpl, token::TokenClient, vec, xdr::ToXdr, Address, Bytes,
    BytesN, Env, String, Vec,
};

pub use types::*;

pub const MAX_CUSTODIANS: u32 = 7;
/// A sealed share takes 1,201 bytes in the format of `src/envelope.ts`.
pub const MAX_SEALED_BYTES: u32 = 2_048;
pub const MAX_TEXT_BYTES: u32 = 256;
/// FIPS 204 context string: a signature made for anything else does not count.
const PROFILE_CONTEXT: &[u8] = b"handover/profile/v1";

#[contractevent]
pub struct ProfileChanged {
    #[topic]
    pub owner: Address,
    pub revision: u32,
}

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
pub struct Accepted {
    #[topic]
    pub id: u32,
}

#[contractevent]
pub struct Deposited {
    #[topic]
    pub id: u32,
    pub number: u32,
    pub archive_hash: BytesN<32>,
}

/// Enough custodians have confirmed this deposit.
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
    pub number: u32,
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
    pub number: u32,
}

#[contractevent]
pub struct VersionRequested {
    #[topic]
    pub id: u32,
    pub number: u32,
}

#[contractevent]
pub struct HandedOver {
    #[topic]
    pub id: u32,
    #[topic]
    pub custodian: Address,
    pub number: u32,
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
    /// Publishes the keys of an address for the first time.
    pub fn publish_profile(env: Env, owner: Address, profile: Profile) -> Result<(), Error> {
        owner.require_auth();
        if storage::profile(&env, &owner).is_some() {
            return Err(Error::AlreadyDone);
        }
        save_profile(&env, &owner, 1, &profile)
    }

    /// Replaces the keys of an address. Besides the account, the signing key of
    /// the current profile must sign, because whoever can change an encryption
    /// key can read what is sealed to it from then on. That signature is
    /// ML-DSA-65, so breaking the account's elliptic curve is not enough.
    pub fn replace_profile(
        env: Env,
        owner: Address,
        profile: Profile,
        signature: Signature,
    ) -> Result<(), Error> {
        owner.require_auth();
        let current = storage::profile(&env, &owner).ok_or(Error::NoProfile)?;
        env.crypto().ml_dsa_65_verify(
            &current.signing_key,
            &profile_message(&env, &owner, &profile),
            &signature,
            &Bytes::from_slice(&env, PROFILE_CONTEXT),
        );
        save_profile(&env, &owner, current.revision + 1, &profile)
    }

    /// The customer proposes an agreement. It pays in `funds` for fees, plus the
    /// custodians' fees for a release. Returns the agreement's number.
    pub fn open(env: Env, terms: Terms, funds: i128) -> Result<u32, Error> {
        terms.customer.require_auth();
        check_terms(&env, &terms)?;
        if funds < 0 {
            return Err(Error::InvalidAmount);
        }
        let release_reserve = terms.release_cost()?;
        let total = funds
            .checked_add(release_reserve)
            .ok_or(Error::InvalidAmount)?;
        let id = storage::next_agreement_id(&env);
        let agreement = Agreement {
            accepted: false,
            closed: false,
            funds,
            release_reserve,
            last_paid_at: 0,
            last_check_in: 0,
            deposits: 0,
            protected: 0,
            requested: 0,
            requested_at: 0,
            ordered: false,
            paid_for_release: Vec::new(&env),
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

    /// The vendor accepts an agreement. It repeats the terms, so that they are
    /// part of what it signs. Its first check-in is due `check_in_every` later.
    pub fn accept(env: Env, id: u32, terms: Terms) -> Result<(), Error> {
        let mut agreement = load(&env, id)?;
        agreement.terms.vendor.require_auth();
        match stage(&env, &agreement) {
            Stage::Proposed => {}
            Stage::Ended => return Err(Error::AgreementEnded),
            _ => return Err(Error::AlreadyDone),
        }
        if terms != agreement.terms {
            return Err(Error::DifferentTerms);
        }
        agreement.accepted = true;
        agreement.last_check_in = env.ledger().timestamp();
        storage::set_agreement(&env, id, &agreement);
        Accepted { id }.publish(&env);
        Ok(())
    }

    /// Adds money for fees.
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

    /// Records a release that the vendor's build server encrypted and sealed. The
    /// custodian that passes it on has checked it, so this is its confirmation
    /// too. Returns the deposit's number.
    pub fn deposit(
        env: Env,
        custodian: Address,
        id: u32,
        release: Release,
        shares: Vec<Share>,
        customer_part: Sealed,
    ) -> Result<u32, Error> {
        custodian.require_auth();
        let mut agreement = active(&env, id)?;
        let terms = &agreement.terms;
        position_of(terms, &custodian)?;
        check_text(&release.version)?;
        // Two custodians may pass on the same release at the same time. Comparing
        // only the archive would let one of them block it with a spoiled copy.
        let latest = storage::deposit(&env, id, agreement.deposits);
        let is_repeated = latest.is_some_and(|latest| {
            latest.release == release
                && latest.shares == shares
                && latest.customer_part == customer_part
        });
        if is_repeated {
            return Err(Error::AlreadyDone);
        }
        if shares.len() != terms.custodians.len() {
            return Err(Error::InvalidShares);
        }
        for (reader, share) in terms.custodians.iter().zip(shares.iter()) {
            check_sealed(&env, &reader, &share.sealed)?;
        }
        check_sealed(&env, &terms.customer, &customer_part)?;

        agreement.deposits += 1;
        let number = agreement.deposits;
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
            customer_part,
            confirmed: vec![&env, custodian],
            deposited_at: env.ledger().timestamp(),
        };
        storage::set_deposit(&env, id, number, &deposit);
        Ok(number)
    }

    /// A custodian states that the evidence of this deposit is genuine and
    /// matches it, that its own share opens and matches its commitment, and that
    /// it keeps the archive. The confirmation that completes the threshold
    /// protects the deposit, and pays the vendor and the custodians who confirmed
    /// if a fee is due.
    pub fn confirm(env: Env, custodian: Address, id: u32, number: u32) -> Result<(), Error> {
        custodian.require_auth();
        let mut agreement = active(&env, id)?;
        position_of(&agreement.terms, &custodian)?;
        let mut deposit = storage::deposit(&env, id, number).ok_or(Error::WrongDeposit)?;
        if deposit.confirmed.contains(&custodian) {
            return Err(Error::AlreadyDone);
        }
        deposit.confirmed.push_back(custodian);
        storage::set_deposit(&env, id, number, &deposit);
        if deposit.confirmed.len() == agreement.terms.threshold {
            agreement.protected = agreement.protected.max(number);
            let paid = pay_for_deposit(&env, &mut agreement, &deposit.confirmed)?;
            storage::set_agreement(&env, id, &agreement);
            Protected { id, number, paid }.publish(&env);
        }
        Ok(())
    }

    /// The vendor shows that it is still there. Cancels a pending request.
    pub fn check_in(env: Env, id: u32) -> Result<(), Error> {
        let mut agreement = active(&env, id)?;
        agreement.terms.vendor.require_auth();
        agreement.last_check_in = env.ledger().timestamp();
        if agreement.requested_at != 0 {
            agreement.requested = 0;
            agreement.requested_at = 0;
            ReleaseCancelled { id }.publish(&env);
        }
        storage::set_agreement(&env, id, &agreement);
        storage::keep_deposit(&env, id, agreement.protected);
        Ok(())
    }

    /// The customer asks for the source of a protected deposit after the vendor
    /// missed a check-in. The vendor has `answer_period` seconds to check in and
    /// cancel this.
    pub fn request_release(env: Env, id: u32, number: u32) -> Result<(), Error> {
        let mut agreement = active(&env, id)?;
        let terms = &agreement.terms;
        terms.customer.require_auth();
        if agreement.requested_at != 0 {
            return Err(Error::AlreadyDone);
        }
        check_protected(&env, id, number, terms)?;
        let now = env.ledger().timestamp();
        if now <= agreement.last_check_in + terms.check_in_every {
            return Err(Error::VendorNotOverdue);
        }
        agreement.requested = number;
        agreement.requested_at = now;
        storage::set_agreement(&env, id, &agreement);
        ReleaseRequested {
            id,
            number,
            opens_at: opens_at(&agreement),
        }
        .publish(&env);
        Ok(())
    }

    /// The arbiter opens the release at once, for cases that a missed check-in
    /// does not show, such as a bankrupt vendor whose script still checks in.
    pub fn order_release(env: Env, id: u32, number: u32) -> Result<(), Error> {
        let mut agreement = active(&env, id)?;
        agreement.terms.arbiter.require_auth();
        check_protected(&env, id, number, &agreement.terms)?;
        agreement.ordered = true;
        agreement.requested = number;
        storage::set_agreement(&env, id, &agreement);
        ReleaseOrdered { id, number }.publish(&env);
        Ok(())
    }

    /// Once the release is open, the customer may ask for another protected
    /// deposit as well, for example the version that it still runs.
    pub fn request_version(env: Env, id: u32, number: u32) -> Result<(), Error> {
        let mut agreement = load(&env, id)?;
        agreement.terms.customer.require_auth();
        if stage(&env, &agreement) != Stage::Released {
            return Err(Error::ReleaseNotOpen);
        }
        check_protected(&env, id, number, &agreement.terms)?;
        agreement.requested = number;
        storage::set_agreement(&env, id, &agreement);
        VersionRequested { id, number }.publish(&env);
        Ok(())
    }

    /// Once the release is open, a custodian publishes its share of the deposit
    /// that the customer wants. The contract compares it with the commitment, so
    /// that a wrong share is worth nothing. The source stays secret, because it
    /// also takes the customer's part to open it. The first custodians, up to
    /// the threshold, are paid.
    pub fn hand_over(
        env: Env,
        custodian: Address,
        id: u32,
        number: u32,
        share: Bytes,
    ) -> Result<(), Error> {
        custodian.require_auth();
        let mut agreement = load(&env, id)?;
        if stage(&env, &agreement) != Stage::Released {
            return Err(Error::ReleaseNotOpen);
        }
        let terms = &agreement.terms;
        let position = position_of(terms, &custodian)?;
        if number != agreement.requested {
            return Err(Error::WrongDeposit);
        }
        let deposit = storage::deposit(&env, id, number).ok_or(Error::WrongDeposit)?;
        let promised = deposit.shares.get(position).ok_or(Error::WrongShare)?;
        if env.crypto().sha256(&share).to_bytes() != promised.commitment {
            return Err(Error::WrongShare);
        }
        storage::set_handed_share(&env, id, number, &custodian, &share);
        HandedOver {
            id,
            custodian: custodian.clone(),
            number,
        }
        .publish(&env);
        let fee = terms.custodian_fee;
        let is_unpaid = agreement.paid_for_release.len() < terms.threshold
            && !agreement.paid_for_release.contains(&custodian);
        if is_unpaid && pay(&env, terms, &custodian, fee) {
            agreement.release_reserve -= fee;
            agreement.paid_for_release.push_back(custodian);
            storage::set_agreement(&env, id, &agreement);
        }
        Ok(())
    }

    /// The customer ends an agreement and takes back all the money left in it.
    /// After a release this has to wait until the end date, because the money
    /// includes the custodians' fees for the release.
    pub fn close(env: Env, id: u32) -> Result<(), Error> {
        let mut agreement = load(&env, id)?;
        agreement.terms.customer.require_auth();
        if agreement.closed {
            return Err(Error::AlreadyDone);
        }
        let has_ended = env.ledger().timestamp() >= agreement.terms.ends_at;
        if stage(&env, &agreement) == Stage::Released && !has_ended {
            return Err(Error::AlreadyReleased);
        }
        let refund = agreement.funds + agreement.release_reserve;
        agreement.funds = 0;
        agreement.release_reserve = 0;
        agreement.closed = true;
        storage::set_agreement(&env, id, &agreement);
        Closed { id }.publish(&env);
        refund_customer(&env, &agreement.terms, refund);
        Ok(())
    }

    /// The customer takes back the money for fees that was not spent.
    pub fn withdraw(env: Env, id: u32) -> Result<i128, Error> {
        let mut agreement = load(&env, id)?;
        agreement.terms.customer.require_auth();
        let amount = agreement.funds;
        agreement.funds = 0;
        storage::set_agreement(&env, id, &agreement);
        refund_customer(&env, &agreement.terms, amount);
        Ok(amount)
    }

    pub fn profile(env: Env, owner: Address) -> Option<Profile> {
        storage::profile(&env, &owner)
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

    /// The share that a custodian handed over.
    pub fn handed_share(env: Env, id: u32, number: u32, custodian: Address) -> Option<Bytes> {
        storage::handed_share(&env, id, number, &custodian)
    }
}

/// What the current signing key signs to replace a profile: the XDR of the
/// network, this contract, the owner and the new profile with its revision, so
/// the signature is good for one change in one place.
fn profile_message(env: &Env, owner: &Address, profile: &Profile) -> Bytes {
    let contract = env.current_contract_address();
    let network = env.ledger().network_id();
    (network, contract, owner.clone(), profile.clone()).to_xdr(env)
}

fn save_profile(env: &Env, owner: &Address, revision: u32, profile: &Profile) -> Result<(), Error> {
    if profile.revision != revision {
        return Err(Error::WrongRevision);
    }
    if profile.service.len() > MAX_TEXT_BYTES {
        return Err(Error::InvalidText);
    }
    storage::set_profile(env, owner, profile);
    ProfileChanged {
        owner: owner.clone(),
        revision,
    }
    .publish(env);
    Ok(())
}

fn stage(env: &Env, agreement: &Agreement) -> Stage {
    let now = env.ledger().timestamp();
    let is_requested = agreement.requested_at != 0;
    if agreement.closed {
        Stage::Ended
    } else if agreement.ordered || (is_requested && now >= opens_at(agreement)) {
        Stage::Released
    } else if is_requested {
        Stage::ReleaseRequested
    } else if now >= agreement.terms.ends_at {
        Stage::Ended
    } else if !agreement.accepted {
        Stage::Proposed
    } else if agreement.protected == 0 {
        Stage::AwaitingDeposit
    } else {
        Stage::Protected
    }
}

/// When a pending request opens the release.
fn opens_at(agreement: &Agreement) -> u64 {
    agreement.requested_at + agreement.terms.answer_period
}

fn load(env: &Env, id: u32) -> Result<Agreement, Error> {
    storage::agreement(env, id).ok_or(Error::NoAgreement)
}

/// Loads an agreement that the vendor accepted and that has neither ended nor
/// been released.
fn active(env: &Env, id: u32) -> Result<Agreement, Error> {
    let agreement = load(env, id)?;
    match stage(env, &agreement) {
        Stage::Proposed => Err(Error::NotAccepted),
        Stage::Released => Err(Error::AlreadyReleased),
        Stage::Ended => Err(Error::AgreementEnded),
        _ => Ok(agreement),
    }
}

fn check_terms(env: &Env, terms: &Terms) -> Result<(), Error> {
    let custodians = &terms.custodians;
    let has_duplicate = custodians
        .iter()
        .enumerate()
        .any(|(i, custodian)| custodians.last_index_of(&custodian) != Some(i as u32));
    let is_party = custodians.contains(&terms.vendor) || custodians.contains(&terms.customer);
    // One custodian and the customer must never be enough to open a deposit.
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
    check_text(&terms.origin.workflow)?;
    if terms.vendor_fee < 0 || terms.custodian_fee < 0 {
        return Err(Error::InvalidAmount);
    }
    terms.deposit_cost()?;
    let periods = [terms.fee_every, terms.check_in_every, terms.answer_period];
    let has_ended = terms.ends_at <= env.ledger().timestamp();
    if has_ended || periods.iter().any(|&p| p == 0 || p > MAX_PERIOD) {
        return Err(Error::InvalidPeriod);
    }
    Ok(())
}

fn check_text(text: &String) -> Result<(), Error> {
    if text.is_empty() || text.len() > MAX_TEXT_BYTES {
        return Err(Error::InvalidText);
    }
    Ok(())
}

/// Position of a custodian in the terms, and of its share in every deposit.
fn position_of(terms: &Terms, custodian: &Address) -> Result<u32, Error> {
    let position = terms.custodians.first_index_of(custodian);
    position.ok_or(Error::NotACustodian)
}

fn check_protected(env: &Env, id: u32, number: u32, terms: &Terms) -> Result<(), Error> {
    let deposit = storage::deposit(env, id, number).ok_or(Error::WrongDeposit)?;
    if deposit.confirmed.len() < terms.threshold {
        return Err(Error::NotProtected);
    }
    Ok(())
}

/// Checks that something was sealed to the key that its reader has now.
fn check_sealed(env: &Env, reader: &Address, sealed: &Sealed) -> Result<(), Error> {
    if sealed.data.is_empty() || sealed.data.len() > MAX_SEALED_BYTES {
        return Err(Error::InvalidShares);
    }
    let key = storage::profile(env, reader)
        .ok_or(Error::NoProfile)?
        .encryption_key;
    if env.crypto().sha256(key.as_ref()).to_bytes() != sealed.key_id {
        return Err(Error::KeyReplaced);
    }
    Ok(())
}

/// Pays for a protected deposit if a fee is due and the money is there. Returns
/// what the vendor received.
fn pay_for_deposit(
    env: &Env,
    agreement: &mut Agreement,
    confirmed: &Vec<Address>,
) -> Result<i128, Error> {
    let terms = &agreement.terms;
    let now = env.ledger().timestamp();
    let is_due = agreement.last_paid_at == 0 || now >= agreement.last_paid_at + terms.fee_every;
    if !is_due || agreement.funds < terms.deposit_cost()? {
        return Ok(0);
    }
    agreement.last_paid_at = now;
    for custodian in confirmed.iter() {
        if pay(env, terms, &custodian, terms.custodian_fee) {
            agreement.funds -= terms.custodian_fee;
        }
    }
    if !pay(env, terms, &terms.vendor, terms.vendor_fee) {
        return Ok(0);
    }
    agreement.funds -= terms.vendor_fee;
    Ok(terms.vendor_fee)
}

/// Pays a fee. An account that cannot receive the token must not hold up the
/// others, so a failed payment only returns false, and the money stays here.
fn pay(env: &Env, terms: &Terms, to: &Address, amount: i128) -> bool {
    let contract = env.current_contract_address();
    let token = TokenClient::new(env, &terms.token);
    amount == 0 || matches!(token.try_transfer(&contract, to, &amount), Ok(Ok(())))
}

fn refund_customer(env: &Env, terms: &Terms, amount: i128) {
    if amount > 0 {
        let contract = env.current_contract_address();
        TokenClient::new(env, &terms.token).transfer(&contract, &terms.customer, &amount);
    }
}

fn pay_in(env: &Env, terms: &Terms, from: &Address, amount: i128) {
    if amount > 0 {
        let contract = env.current_contract_address();
        TokenClient::new(env, &terms.token).transfer(from, &contract, &amount);
    }
}
