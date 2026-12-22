use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    vec, Address, Bytes, BytesN, Env, String, Vec,
};

use crate::*;

const NOW: u64 = 1_800_000_000;
const DAY: u64 = 86_400;
const VENDOR_FEE: i128 = 100;
const CUSTODIAN_FEE: i128 = 5;
/// The customer starts with 1,000 and opens the agreement with 500.
const FUNDS: i128 = 500;
/// Two custodians open the archive.
const RELEASE_RESERVE: i128 = 10;

struct World {
    env: Env,
    client: HandoverClient<'static>,
    token: TokenClient<'static>,
    vendor: Address,
    customer: Address,
    arbiter: Address,
    custodians: Vec<Address>,
}

impl World {
    /// Everyone has published a key. No agreement yet.
    fn new() -> Self {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(NOW);
        let asset = env.register_stellar_asset_contract_v2(Address::generate(&env));
        let customer = Address::generate(&env);
        StellarAssetClient::new(&env, &asset.address()).mint(&customer, &1_000);
        let world = World {
            client: HandoverClient::new(&env, &env.register(Handover, ())),
            token: TokenClient::new(&env, &asset.address()),
            vendor: Address::generate(&env),
            arbiter: Address::generate(&env),
            custodians: vec![
                &env,
                Address::generate(&env),
                Address::generate(&env),
                Address::generate(&env),
            ],
            customer,
            env,
        };
        for custodian in world.custodians.iter() {
            world.client.publish_key(&custodian, &world.key(1));
        }
        world.client.publish_key(&world.customer, &world.key(1));
        world
    }

    /// Agreement 1 is open and funded.
    fn opened() -> Self {
        let world = World::new();
        assert_eq!(world.client.open(&world.terms(), &FUNDS), 1);
        world
    }

    /// Deposit 1 is confirmed by custodians 0 and 1.
    fn protected() -> Self {
        let world = World::opened();
        world.deposit(1);
        world.confirm(0, 1);
        world.confirm(1, 1);
        world
    }

    /// The vendor went silent and did not answer the request.
    fn released() -> Self {
        let world = World::protected();
        world.wait(30 * DAY + 1);
        world.client.request_release(&1);
        world.wait(7 * DAY);
        world
    }

    fn terms(&self) -> Terms {
        Terms {
            vendor: self.vendor.clone(),
            customer: self.customer.clone(),
            arbiter: self.arbiter.clone(),
            custodians: self.custodians.clone(),
            threshold: 2,
            token: self.token.address.clone(),
            vendor_fee: VENDOR_FEE,
            custodian_fee: CUSTODIAN_FEE,
            fee_every: 90 * DAY,
            check_in_every: 30 * DAY,
            answer_period: 7 * DAY,
        }
    }

    fn key(&self, byte: u8) -> EncryptionKey {
        BytesN::from_array(&self.env, &[byte; 1216])
    }

    fn key_id(&self, byte: u8) -> BytesN<32> {
        let key = self.key(byte);
        self.env.crypto().sha256(key.as_ref()).to_bytes()
    }

    fn sealed(&self) -> Bytes {
        Bytes::from_slice(&self.env, &[9; 1_169])
    }

    fn release(&self) -> Release {
        Release {
            version: String::from_str(&self.env, "1.0.0"),
            archive_hash: BytesN::from_array(&self.env, &[7; 32]),
            archive_uri: String::from_str(&self.env, ""),
        }
    }

    fn shares(&self) -> Vec<SealedShare> {
        let share = SealedShare {
            key_id: self.key_id(1),
            commitment: BytesN::from_array(&self.env, &[8; 32]),
            sealed: self.sealed(),
        };
        vec![&self.env, share.clone(), share.clone(), share]
    }

    fn deposit(&self, number: u32) {
        self.client
            .deposit(&1, &number, &self.release(), &self.shares());
    }

    fn custodian(&self, index: u32) -> Address {
        self.custodians.get_unchecked(index)
    }

    fn confirm(&self, custodian: u32, number: u32) {
        self.client.confirm(&self.custodian(custodian), &1, &number);
    }

    fn hand_over(&self, custodian: u32) {
        let custodian = self.custodian(custodian);
        self.client
            .hand_over(&custodian, &1, &self.key_id(1), &self.sealed());
    }

    fn wait(&self, seconds: u64) {
        let now = self.env.ledger().timestamp();
        self.env.ledger().set_timestamp(now + seconds);
    }

    fn agreement(&self) -> Agreement {
        self.client.agreement(&1).unwrap()
    }

    fn stage(&self) -> Stage {
        self.client.stage(&1).unwrap()
    }

    fn balance(&self, of: &Address) -> i128 {
        self.token.balance(of)
    }
}

/// The contract's error from a `try_` call.
macro_rules! error {
    ($call:expr) => {
        $call.err().expect("the call succeeded").unwrap()
    };
}

#[test]
fn opening_takes_the_funds_and_the_release_reserve() {
    let world = World::opened();
    assert_eq!(
        world.balance(&world.customer),
        1_000 - FUNDS - RELEASE_RESERVE
    );
    assert_eq!(world.agreement().funds, FUNDS);
    assert_eq!(world.agreement().release_reserve, RELEASE_RESERVE);
    assert_eq!(world.stage(), Stage::AwaitingDeposit);
    assert_eq!(world.client.open(&world.terms(), &0), 2);
}

#[test]
fn bad_terms_are_refused() {
    let world = World::new();
    let refused = |change: &dyn Fn(&mut Terms)| {
        let mut terms = world.terms();
        change(&mut terms);
        error!(world.client.try_open(&terms, &FUNDS))
    };
    let custodians = Error::InvalidCustodians;
    assert_eq!(refused(&|t| t.threshold = 1), custodians);
    assert_eq!(refused(&|t| t.threshold = 4), custodians);
    assert_eq!(
        refused(&|t| t.custodians.push_back(t.vendor.clone())),
        custodians
    );
    assert_eq!(
        refused(&|t| t.custodians.push_back(t.customer.clone())),
        custodians
    );
    assert_eq!(
        refused(&|t| t.custodians.push_back(t.custodians.get_unchecked(0))),
        custodians
    );
    assert_eq!(
        refused(&|t| {
            for _ in 0..5 {
                t.custodians.push_back(Address::generate(&world.env));
            }
        }),
        custodians
    );
    assert_eq!(
        refused(&|t| t.arbiter = t.vendor.clone()),
        Error::InvalidParties
    );
    assert_eq!(refused(&|t| t.vendor_fee = -1), Error::InvalidAmount);
    assert_eq!(
        refused(&|t| t.custodian_fee = i128::MAX),
        Error::InvalidAmount
    );
    assert_eq!(refused(&|t| t.answer_period = 0), Error::InvalidPeriod);
    assert_eq!(
        refused(&|t| t.check_in_every = u64::MAX),
        Error::InvalidPeriod
    );
    assert_eq!(
        error!(world.client.try_open(&world.terms(), &-1)),
        Error::InvalidAmount
    );
}

#[test]
fn the_vendor_is_paid_when_enough_custodians_confirm() {
    let world = World::opened();
    world.deposit(1);
    assert_eq!(world.agreement().reserved, 110);
    world.confirm(0, 1);
    assert_eq!(world.balance(&world.vendor), 0);
    assert_eq!(world.stage(), Stage::AwaitingDeposit);
    world.confirm(2, 1);
    assert_eq!(world.balance(&world.vendor), VENDOR_FEE);
    assert_eq!(world.balance(&world.custodian(0)), CUSTODIAN_FEE);
    assert_eq!(world.balance(&world.custodian(2)), CUSTODIAN_FEE);
    assert_eq!(world.stage(), Stage::Protected);
    assert_eq!(world.agreement().protected, 1);

    // A later confirmation adds safety but is not paid.
    world.confirm(1, 1);
    assert_eq!(world.balance(&world.custodian(1)), 0);
    assert_eq!(world.agreement().funds, FUNDS - 110);
}

#[test]
fn a_fee_is_paid_once_per_period() {
    let world = World::protected();
    world.deposit(2);
    world.confirm(0, 2);
    world.confirm(1, 2);
    assert_eq!(world.agreement().protected, 2);
    assert_eq!(world.balance(&world.vendor), VENDOR_FEE);

    world.wait(90 * DAY);
    world.deposit(3);
    world.confirm(0, 3);
    world.confirm(1, 3);
    assert_eq!(world.balance(&world.vendor), 2 * VENDOR_FEE);
    assert_eq!(world.balance(&world.custodian(0)), 2 * CUSTODIAN_FEE);
}

#[test]
fn a_new_deposit_replaces_an_unconfirmed_one_and_keeps_its_fee() {
    let world = World::opened();
    world.deposit(1);
    world.confirm(0, 1);
    world.deposit(2);
    assert_eq!(world.agreement().reserved, 110);
    assert_eq!(world.agreement().funds, FUNDS - 110);
    let stale = world.client.try_confirm(&world.custodian(1), &1, &1);
    assert_eq!(error!(stale), Error::WrongDeposit);
    world.confirm(1, 2);
    assert_eq!(world.agreement().protected, 0);
    world.confirm(0, 2);
    assert_eq!(world.balance(&world.vendor), VENDOR_FEE);
}

#[test]
fn a_deposit_without_money_is_protected_but_not_paid() {
    let world = World::new();
    world.client.open(&world.terms(), &0);
    world.deposit(1);
    world.confirm(0, 1);
    world.confirm(1, 1);
    assert_eq!(world.stage(), Stage::Protected);
    assert_eq!(world.balance(&world.vendor), 0);

    // Money that arrives later pays for the next deposit.
    world.client.fund(&world.customer, &1, &110);
    world.deposit(2);
    world.confirm(0, 2);
    world.confirm(1, 2);
    assert_eq!(world.balance(&world.vendor), VENDOR_FEE);
    assert_eq!(world.agreement().funds, 0);
}

#[test]
fn bad_deposits_are_refused() {
    let world = World::opened();
    let deposit = |number: u32, release: &Release, shares: &Vec<SealedShare>| {
        error!(world.client.try_deposit(&1, &number, release, shares))
    };
    let release = world.release();
    let shares = world.shares();
    assert_eq!(deposit(0, &release, &shares), Error::WrongDeposit);
    assert_eq!(deposit(2, &release, &shares), Error::WrongDeposit);

    let mut unnamed = release.clone();
    unnamed.version = String::from_str(&world.env, "");
    assert_eq!(deposit(1, &unnamed, &shares), Error::InvalidRelease);

    let mut too_few = shares.clone();
    too_few.pop_back();
    assert_eq!(deposit(1, &release, &too_few), Error::InvalidShares);

    let mut empty = shares.clone();
    let mut share = empty.get_unchecked(0);
    share.sealed = Bytes::new(&world.env);
    empty.set(0, share);
    assert_eq!(deposit(1, &release, &empty), Error::InvalidShares);

    world.client.publish_key(&world.custodian(1), &world.key(2));
    assert_eq!(deposit(1, &release, &shares), Error::KeyReplaced);
}

#[test]
fn a_custodian_needs_a_key() {
    let world = World::new();
    let mut terms = world.terms();
    terms.custodians.set(2, Address::generate(&world.env));
    world.client.open(&terms, &FUNDS);
    let result = world
        .client
        .try_deposit(&1, &1, &world.release(), &world.shares());
    assert_eq!(error!(result), Error::NoEncryptionKey);
}

#[test]
fn only_custodians_confirm_and_only_once() {
    let world = World::opened();
    let early = world.client.try_confirm(&world.custodian(0), &1, &0);
    assert_eq!(error!(early), Error::WrongDeposit);
    world.deposit(1);
    let outsider = world.client.try_confirm(&world.customer, &1, &1);
    assert_eq!(error!(outsider), Error::NotACustodian);
    world.confirm(0, 1);
    let again = world.client.try_confirm(&world.custodian(0), &1, &1);
    assert_eq!(error!(again), Error::AlreadyDone);
}

#[test]
fn a_silent_vendor_leads_to_a_release() {
    let world = World::protected();
    world.wait(30 * DAY);
    let early = world.client.try_request_release(&1);
    assert_eq!(error!(early), Error::VendorNotOverdue);
    world.wait(1);
    world.client.request_release(&1);
    assert_eq!(world.stage(), Stage::ReleaseRequested);
    let twice = world.client.try_request_release(&1);
    assert_eq!(error!(twice), Error::AlreadyDone);

    world.wait(7 * DAY - 1);
    let hand_over = || {
        world
            .client
            .try_hand_over(&world.custodian(0), &1, &world.key_id(1), &world.sealed())
    };
    assert_eq!(error!(hand_over()), Error::ReleaseNotOpen);
    world.wait(1);
    assert_eq!(world.stage(), Stage::Released);
    assert!(hand_over().is_ok());
    let share = world.client.handed_share(&1, &world.custodian(0));
    assert_eq!(share, Some(world.sealed()));

    let late = world.client.try_check_in(&1);
    assert_eq!(error!(late), Error::AlreadyReleased);
}

#[test]
fn a_check_in_or_a_deposit_cancels_a_request() {
    let world = World::protected();
    world.wait(31 * DAY);
    world.client.request_release(&1);
    world.wait(6 * DAY);
    world.client.check_in(&1);
    assert_eq!(world.stage(), Stage::Protected);
    world.wait(7 * DAY);
    assert_eq!(world.stage(), Stage::Protected);

    world.wait(24 * DAY);
    world.client.request_release(&1);
    world.deposit(2);
    assert_eq!(world.stage(), Stage::Protected);
}

#[test]
fn nothing_is_released_before_a_deposit_is_protected() {
    let world = World::opened();
    world.deposit(1);
    world.confirm(0, 1);
    world.wait(31 * DAY);
    let request = world.client.try_request_release(&1);
    assert_eq!(error!(request), Error::NothingProtected);
    let order = world.client.try_order_release(&1);
    assert_eq!(error!(order), Error::NothingProtected);
}

#[test]
fn the_arbiter_opens_a_release_at_once() {
    let world = World::protected();
    world.client.order_release(&1);
    assert_eq!(world.env.auths()[0].0, world.arbiter);
    assert_eq!(world.stage(), Stage::Released);
    world.hand_over(0);
}

#[test]
fn custodians_up_to_the_threshold_are_paid_for_a_release() {
    let world = World::released();
    world.hand_over(0);
    world.hand_over(0); // sending it again is allowed but not paid again
    assert_eq!(world.agreement().release_reserve, 5);
    world.hand_over(2);
    world.hand_over(1);
    assert_eq!(world.agreement().release_reserve, 0);
    assert_eq!(world.balance(&world.custodian(0)), 2 * CUSTODIAN_FEE);
    assert_eq!(world.balance(&world.custodian(2)), CUSTODIAN_FEE);
    assert_eq!(world.balance(&world.custodian(1)), CUSTODIAN_FEE);

    let outsider = world
        .client
        .try_hand_over(&world.vendor, &1, &world.key_id(1), &world.sealed());
    assert_eq!(error!(outsider), Error::NotACustodian);
    let old_key =
        world
            .client
            .try_hand_over(&world.custodian(0), &1, &world.key_id(2), &world.sealed());
    assert_eq!(error!(old_key), Error::KeyReplaced);
}

#[test]
fn closing_returns_all_the_money() {
    let world = World::opened();
    world.deposit(1);
    world.client.close(&1);
    assert_eq!(world.balance(&world.customer), 1_000);
    assert_eq!(world.stage(), Stage::Closed);
    let confirm = world.client.try_confirm(&world.custodian(0), &1, &1);
    assert_eq!(error!(confirm), Error::AgreementClosed);
    let again = world.client.try_close(&1);
    assert_eq!(error!(again), Error::AgreementClosed);
}

#[test]
fn withdrawing_leaves_what_is_set_aside() {
    let world = World::opened();
    world.deposit(1);
    assert_eq!(world.client.withdraw(&1), FUNDS - 110);
    world.confirm(0, 1);
    world.confirm(1, 1);
    assert_eq!(world.balance(&world.vendor), VENDOR_FEE);
    assert_eq!(world.client.withdraw(&1), 0);
}

#[test]
fn after_a_release_only_the_custodians_fees_stay() {
    let world = World::protected();
    world.wait(90 * DAY);
    world.deposit(2); // sets a fee aside but is never confirmed
    world.client.order_release(&1);
    assert_eq!(error!(world.client.try_close(&1)), Error::AlreadyReleased);
    assert_eq!(world.client.withdraw(&1), FUNDS - 110);
    let contract = &world.client.address;
    assert_eq!(world.balance(contract), RELEASE_RESERVE);
    world.hand_over(0);
    world.hand_over(1);
    assert_eq!(world.balance(contract), 0);
}

#[test]
fn every_party_must_sign_its_own_calls() {
    let world = World::protected();
    let signer = || world.env.auths()[0].0.clone();
    world.client.check_in(&1);
    assert_eq!(signer(), world.vendor);
    world.deposit(2);
    assert_eq!(signer(), world.vendor);
    world.confirm(0, 2);
    assert_eq!(signer(), world.custodian(0));
    world.wait(31 * DAY);
    world.client.request_release(&1);
    assert_eq!(signer(), world.customer);

    world.env.set_auths(&[]);
    let client = &world.client;
    assert!(client.try_check_in(&1).is_err());
    assert!(client.try_order_release(&1).is_err());
    assert!(client.try_withdraw(&1).is_err());
    assert!(client.try_close(&1).is_err());
    assert!(client.try_confirm(&world.custodian(1), &1, &2).is_err());
    assert!(client.try_open(&world.terms(), &0).is_err());
    assert!(client
        .try_publish_key(&world.vendor, &world.key(3))
        .is_err());
    assert!(client
        .try_deposit(&1, &3, &world.release(), &world.shares())
        .is_err());
}
