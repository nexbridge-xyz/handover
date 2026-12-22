extern crate std;

use fips204::ml_dsa_65;
use fips204::traits::{KeyGen, SerDes, Signer};
use soroban_sdk::{
    testutils::{
        storage::Persistent, Address as _, Events, IssuerFlags, Ledger, StellarAssetContract,
    },
    token::{StellarAssetClient, TokenClient},
    vec, Address, Bytes, BytesN, Env, String, Vec,
};

use crate::storage::{DataKey, TTL_EXTEND_TO, TTL_THRESHOLD};
use crate::*;

const NOW: u64 = 1_800_000_000;
const DAY: u64 = 86_400;
const VENDOR_FEE: i128 = 100;
const CUSTODIAN_FEE: i128 = 5;
/// The customer starts with 1,000 and opens the agreement with 500.
const FUNDS: i128 = 500;
/// Two custodians and the customer open a deposit.
const RELEASE_RESERVE: i128 = 10;
const DEPOSIT_COST: i128 = VENDOR_FEE + 2 * CUSTODIAN_FEE;

struct World {
    env: Env,
    client: HandoverClient<'static>,
    asset: StellarAssetContract,
    token: TokenClient<'static>,
    vendor: Address,
    customer: Address,
    arbiter: Address,
    custodians: Vec<Address>,
}

impl World {
    /// The customer and the custodians have published profile 1. No agreement yet.
    fn new() -> Self {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(NOW);
        let asset = env.register_stellar_asset_contract_v2(Address::generate(&env));
        asset.issuer().set_flag(IssuerFlags::RevocableFlag);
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
            asset,
            customer,
            env,
        };
        for custodian in world.custodians.iter() {
            world.client.publish_profile(&custodian, &world.profile(1));
        }
        world
            .client
            .publish_profile(&world.customer, &world.profile(1));
        world
    }

    /// Agreement 1 is open, funded and accepted.
    fn accepted() -> Self {
        let world = World::new();
        assert_eq!(world.client.open(&world.terms(), &FUNDS), 1);
        world.client.accept(&1, &world.terms());
        world
    }

    /// Deposit 1 is confirmed by custodians 0 and 1.
    fn protected() -> Self {
        let world = World::accepted();
        world.protect(1);
        world
    }

    /// The vendor went silent and did not answer the request.
    fn released() -> Self {
        let world = World::protected();
        world.wait(30 * DAY + 1);
        world.client.request_release(&1, &1);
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
            origin: Origin {
                repository: 1_234_567,
                workflow: self.text("owner/handover/.github/workflows/deposit.yml@c0ffee"),
            },
            token: self.token.address.clone(),
            vendor_fee: VENDOR_FEE,
            custodian_fee: CUSTODIAN_FEE,
            fee_every: 90 * DAY,
            check_in_every: 30 * DAY,
            answer_period: 7 * DAY,
            ends_at: NOW + 3_650 * DAY,
        }
    }

    fn text(&self, text: &str) -> String {
        String::from_str(&self.env, text)
    }

    /// The encryption key and the signing key depend on the revision.
    fn profile(&self, revision: u32) -> Profile {
        Profile {
            revision,
            encryption_key: BytesN::from_array(&self.env, &[revision as u8; 1216]),
            signing_key: PqKey::new(revision).public(&self.env),
            service: self.text(""),
        }
    }

    fn replace_profile(&self, owner: &Address, revision: u32, signer: &PqKey) -> bool {
        let profile = self.profile(revision);
        let signature = signer.sign(&self.env, &self.message(owner, &profile), PROFILE_CONTEXT);
        let result = self.client.try_replace_profile(owner, &profile, &signature);
        result.is_ok()
    }

    fn message(&self, owner: &Address, profile: &Profile) -> Bytes {
        self.env.as_contract(&self.client.address, || {
            profile_message(&self.env, owner, profile)
        })
    }

    /// Something sealed to the key of profile `revision`.
    fn sealed(&self, revision: u32) -> Sealed {
        let key = self.profile(revision).encryption_key;
        Sealed {
            key_id: self.env.crypto().sha256(key.as_ref()).to_bytes(),
            data: Bytes::from_slice(&self.env, &[9; 1_201]),
        }
    }

    fn release(&self, archive: u8) -> Release {
        Release {
            version: self.text("1.0.0"),
            archive_hash: BytesN::from_array(&self.env, &[archive; 32]),
            evidence_hash: BytesN::from_array(&self.env, &[8; 32]),
        }
    }

    /// What a custodian finds when it opens its sealed share.
    fn share(&self, custodian: u32) -> Bytes {
        Bytes::from_slice(&self.env, &[custodian as u8; 33])
    }

    fn shares(&self) -> Vec<Share> {
        let mut shares = Vec::new(&self.env);
        for custodian in 0..self.custodians.len() {
            let commitment = self.env.crypto().sha256(&self.share(custodian)).to_bytes();
            let sealed = self.sealed(1);
            shares.push_back(Share { commitment, sealed });
        }
        shares
    }

    /// Custodian 0 passes on an archive whose hash is this byte repeated.
    fn deposit(&self, archive: u8) -> u32 {
        let release = self.release(archive);
        self.client.deposit(
            &self.custodian(0),
            &1,
            &release,
            &self.shares(),
            &self.sealed(1),
        )
    }

    fn confirm(&self, custodian: u32, number: u32) {
        self.client.confirm(&self.custodian(custodian), &1, &number);
    }

    /// Custodian 0 makes deposit `number`, and custodian 1 confirms it.
    fn protect(&self, number: u32) {
        assert_eq!(self.deposit(number as u8), number);
        self.confirm(1, number);
    }

    fn hand_over(&self, custodian: u32, number: u32) {
        let share = self.share(custodian);
        self.client
            .hand_over(&self.custodian(custodian), &1, &number, &share);
    }

    fn custodian(&self, index: u32) -> Address {
        self.custodians.get_unchecked(index)
    }

    /// A frozen account cannot receive the token.
    fn freeze(&self, address: &Address, frozen: bool) {
        StellarAssetClient::new(&self.env, &self.asset.address()).set_authorized(address, &!frozen);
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

struct PqKey(ml_dsa_65::PrivateKey, [u8; 1952]);

impl PqKey {
    fn new(seed: u32) -> Self {
        let (public, private) = ml_dsa_65::KG::keygen_from_seed(&[seed as u8; 32]);
        PqKey(private, public.into_bytes())
    }

    fn public(&self, env: &Env) -> SigningKey {
        BytesN::from_array(env, &self.1)
    }

    fn sign(&self, env: &Env, message: &Bytes, context: &[u8]) -> Signature {
        let message: std::vec::Vec<u8> = message.iter().collect();
        let signature = self.0.try_sign_with_seed(&[7; 32], &message, context);
        BytesN::from_array(env, &signature.unwrap())
    }
}

/// The contract's error from a `try_` call.
macro_rules! error {
    ($call:expr) => {
        $call.err().expect("the call succeeded").unwrap()
    };
}

// --- Profiles ---

#[test]
fn a_profile_change_needs_the_current_signing_key() {
    let world = World::new();
    let owner = &world.customer;
    let current = PqKey::new(1);
    assert!(!world.replace_profile(owner, 2, &PqKey::new(2)));

    // Signed for another purpose, or for another owner.
    let profile = world.profile(2);
    let message = world.message(owner, &profile);
    let other_purpose = current.sign(&world.env, &message, b"something else");
    let message = world.message(&world.custodian(0), &profile);
    let other_owner = current.sign(&world.env, &message, PROFILE_CONTEXT);
    for signature in [other_purpose, other_owner] {
        let result = world
            .client
            .try_replace_profile(owner, &profile, &signature);
        assert!(result.is_err());
    }
    assert_eq!(world.client.profile(owner), Some(world.profile(1)));

    assert!(world.replace_profile(owner, 2, &current));
    assert_eq!(world.client.profile(owner), Some(world.profile(2)));
    assert!(!world.replace_profile(owner, 3, &current));
    assert!(world.replace_profile(owner, 3, &PqKey::new(2)));
}

#[test]
fn a_profile_change_cannot_be_skipped_or_repeated() {
    let world = World::new();
    let owner = &world.customer;
    let signer = PqKey::new(1);
    let change = |revision: u32| {
        // The signing key stays the same, so only the revision tells them apart.
        let profile = Profile {
            signing_key: signer.public(&world.env),
            ..world.profile(revision)
        };
        let signature = signer.sign(&world.env, &world.message(owner, &profile), PROFILE_CONTEXT);
        world
            .client
            .try_replace_profile(owner, &profile, &signature)
    };
    assert_eq!(error!(change(3)), Error::WrongRevision);
    assert!(change(2).is_ok());
    assert!(change(3).is_ok());
    assert_eq!(error!(change(2)), Error::WrongRevision);
}

#[test]
fn a_profile_is_published_once_and_changed_after_that() {
    let world = World::new();
    let again = world
        .client
        .try_publish_profile(&world.customer, &world.profile(1));
    assert_eq!(error!(again), Error::AlreadyDone);

    let publish =
        |profile: &Profile| error!(world.client.try_publish_profile(&world.vendor, profile));
    assert_eq!(publish(&world.profile(2)), Error::WrongRevision);
    let mut long = world.profile(1);
    long.service = world.text(core::str::from_utf8(&[b'a'; 257]).unwrap());
    assert_eq!(publish(&long), Error::InvalidText);

    let nobody = world.client.try_replace_profile(
        &world.vendor,
        &world.profile(2),
        &BytesN::from_array(&world.env, &[0; 3309]),
    );
    assert_eq!(error!(nobody), Error::NoProfile);
}

/// `test/identity.test.ts` holds the same digest for the same input.
#[test]
fn the_signed_message_matches_the_typescript_client() {
    let env = Env::default();
    let passphrase = Bytes::from_slice(&env, b"Test SDF Network ; September 2015");
    let network = env.crypto().sha256(&passphrase).to_array();
    env.ledger().set_network_id(network);
    let contract = Address::from_str(
        &env,
        "CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526",
    );
    env.register_at(&contract, Handover, ());
    let owner = Address::from_str(
        &env,
        "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7",
    );
    let profile = Profile {
        revision: 2,
        encryption_key: BytesN::from_array(&env, &[3; 1216]),
        signing_key: BytesN::from_array(&env, &[4; 1952]),
        service: String::from_str(&env, "https://custodian.example"),
    };
    let message = env.as_contract(&contract, || profile_message(&env, &owner, &profile));
    let digest = env.crypto().sha256(&message).to_array();
    let hex: std::vec::Vec<_> = digest.iter().map(|b| std::format!("{b:02x}")).collect();
    assert_eq!(
        hex.concat(),
        "1d08bc4c74af2dc69447c10b00a5ca0cd0797a14decb67872276bcfcc7a7f511"
    );
}

// --- Opening ---

#[test]
fn opening_takes_the_funds_and_the_release_reserve() {
    let world = World::new();
    assert_eq!(world.client.open(&world.terms(), &FUNDS), 1);
    assert_eq!(
        world.balance(&world.customer),
        1_000 - FUNDS - RELEASE_RESERVE
    );
    assert_eq!(world.agreement().funds, FUNDS);
    assert_eq!(world.agreement().release_reserve, RELEASE_RESERVE);
    assert_eq!(world.stage(), Stage::Proposed);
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
    let add_custodians = |terms: &mut Terms, count: u32| {
        for _ in 0..count {
            terms.custodians.push_back(Address::generate(&world.env));
        }
    };
    let custodians = Error::InvalidCustodians;
    assert_eq!(refused(&|t| t.threshold = 1), custodians);
    assert_eq!(refused(&|t| t.threshold = 4), custodians);
    assert_eq!(refused(&|t| add_custodians(t, 5)), custodians);
    let vendor_too = |t: &mut Terms| t.custodians.push_back(t.vendor.clone());
    assert_eq!(refused(&vendor_too), custodians);
    let customer_too = |t: &mut Terms| t.custodians.push_back(t.customer.clone());
    assert_eq!(refused(&customer_too), custodians);
    let twice = |t: &mut Terms| t.custodians.push_back(t.custodians.get_unchecked(0));
    assert_eq!(refused(&twice), custodians);

    let parties = Error::InvalidParties;
    assert_eq!(refused(&|t| t.arbiter = t.vendor.clone()), parties);
    assert_eq!(refused(&|t| t.arbiter = t.customer.clone()), parties);
    assert_eq!(refused(&|t| t.vendor = t.customer.clone()), parties);

    let amount = Error::InvalidAmount;
    assert_eq!(refused(&|t| t.vendor_fee = -1), amount);
    assert_eq!(refused(&|t| t.custodian_fee = -1), amount);
    assert_eq!(refused(&|t| t.custodian_fee = i128::MAX), amount);
    assert_eq!(refused(&|t| t.vendor_fee = i128::MAX), amount);
    let negative = world.client.try_open(&world.terms(), &-1);
    assert_eq!(error!(negative), amount);

    let period = Error::InvalidPeriod;
    assert_eq!(refused(&|t| t.fee_every = 0), period);
    assert_eq!(refused(&|t| t.answer_period = 0), period);
    assert_eq!(refused(&|t| t.check_in_every = u64::MAX), period);
    assert_eq!(refused(&|t| t.ends_at = NOW), period);

    let empty = world.text("");
    let no_workflow = |t: &mut Terms| t.origin.workflow = empty.clone();
    assert_eq!(refused(&no_workflow), Error::InvalidText);
}

#[test]
fn the_limits_themselves_are_allowed() {
    let world = World::new();
    let longest = world.text(&"x".repeat(MAX_TEXT_BYTES as usize));
    let mut terms = world.terms();
    let mut profile = world.profile(1);
    profile.service = longest.clone();
    while terms.custodians.len() < MAX_CUSTODIANS {
        let custodian = Address::generate(&world.env);
        world.client.publish_profile(&custodian, &profile);
        terms.custodians.push_back(custodian);
    }
    terms.threshold = MAX_CUSTODIANS;
    terms.origin.workflow = longest.clone();
    (terms.vendor_fee, terms.custodian_fee) = (0, 0);
    (terms.fee_every, terms.check_in_every) = (MAX_PERIOD, MAX_PERIOD);
    world.client.open(&terms, &0);
    let (_, call) = &world.env.auths()[0];
    assert!(call.sub_invocations.is_empty(), "there is nothing to pay");
    world.client.accept(&1, &terms);

    let mut release = world.release(1);
    release.version = longest;
    let mut part = world.sealed(1);
    part.data = Bytes::from_slice(&world.env, &[1; MAX_SEALED_BYTES as usize]);
    let mut shares = world.shares();
    while shares.len() < MAX_CUSTODIANS {
        shares.push_back(shares.get_unchecked(0));
    }
    let first = world.custodian(0);
    world.client.deposit(&first, &1, &release, &shares, &part);
}

#[test]
fn the_vendor_accepts_the_exact_terms_first() {
    let world = World::new();
    world.client.open(&world.terms(), &FUNDS);
    let deposit = world.client.try_deposit(
        &world.custodian(0),
        &1,
        &world.release(1),
        &world.shares(),
        &world.sealed(1),
    );
    assert_eq!(error!(deposit), Error::NotAccepted);
    assert_eq!(error!(world.client.try_check_in(&1)), Error::NotAccepted);

    let mut shorter = world.terms();
    shorter.answer_period = 1;
    let accept = |terms: &Terms| world.client.try_accept(&1, terms);
    assert_eq!(error!(accept(&shorter)), Error::DifferentTerms);

    // The time until the first check-in runs from here.
    world.wait(100 * DAY);
    assert!(accept(&world.terms()).is_ok());
    assert_eq!(world.env.auths()[0].0, world.vendor);
    assert_eq!(world.agreement().last_check_in, NOW + 100 * DAY);
    assert_eq!(world.stage(), Stage::AwaitingDeposit);
    assert_eq!(error!(accept(&world.terms())), Error::AlreadyDone);
}

// --- Deposits ---

#[test]
fn the_vendor_is_paid_when_enough_custodians_confirm() {
    let world = World::accepted();
    world.deposit(1);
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
    assert_eq!(world.agreement().funds, FUNDS - DEPOSIT_COST);
}

#[test]
fn a_fee_is_paid_once_per_period() {
    let world = World::protected();
    world.protect(2);
    assert_eq!(world.agreement().protected, 2);
    assert_eq!(world.balance(&world.vendor), VENDOR_FEE);

    world.wait(90 * DAY);
    world.protect(3);
    assert_eq!(world.balance(&world.vendor), 2 * VENDOR_FEE);
    assert_eq!(world.balance(&world.custodian(0)), 2 * CUSTODIAN_FEE);
}

#[test]
fn a_deposit_without_money_is_protected_but_not_paid() {
    let world = World::protected();
    world.client.withdraw(&1);
    world.wait(90 * DAY);
    world.protect(2);
    assert_eq!(world.agreement().protected, 2);
    assert_eq!(world.balance(&world.vendor), VENDOR_FEE);

    // Money that arrives later pays for the next deposit.
    world.client.fund(&world.customer, &1, &DEPOSIT_COST);
    world.protect(3);
    assert_eq!(world.balance(&world.vendor), 2 * VENDOR_FEE);
    assert_eq!(world.agreement().funds, 0);
}

#[test]
fn an_account_that_cannot_be_paid_does_not_hold_up_the_others() {
    let world = World::accepted();
    world.freeze(&world.vendor, true);
    world.freeze(&world.custodian(0), true);
    world.protect(1);
    assert_eq!(world.stage(), Stage::Protected);
    assert_eq!(world.balance(&world.vendor), 0);
    assert_eq!(world.balance(&world.custodian(0)), 0);
    assert_eq!(world.balance(&world.custodian(1)), CUSTODIAN_FEE);
    assert_eq!(world.agreement().funds, FUNDS - CUSTODIAN_FEE);

    // It counts as paid, or every deposit would cost the customer fees.
    world.protect(2);
    assert_eq!(world.agreement().funds, FUNDS - CUSTODIAN_FEE);
}

#[test]
fn deposits_can_be_confirmed_in_any_order() {
    let world = World::accepted();
    world.deposit(1);
    world.deposit(2);
    world.confirm(1, 2);
    assert_eq!(world.agreement().protected, 2);
    world.confirm(1, 1);
    assert_eq!(world.agreement().protected, 2);
    let first = world.client.get_deposit(&1, &1).unwrap();
    assert_eq!(first.confirmed.len(), 2);
}

#[test]
fn bad_deposits_are_refused() {
    let world = World::accepted();
    let deposit = |from: &Address, release: &Release, shares: &Vec<Share>, part: &Sealed| {
        error!(world.client.try_deposit(from, &1, release, shares, part))
    };
    let from = &world.custodian(2);
    let release = world.release(1);
    let shares = world.shares();
    let part = world.sealed(1);
    assert_eq!(
        deposit(&world.vendor, &release, &shares, &part),
        Error::NotACustodian
    );
    let mut unnamed = release.clone();
    unnamed.version = world.text("");
    assert_eq!(deposit(from, &unnamed, &shares, &part), Error::InvalidText);

    let mut too_few = shares.clone();
    too_few.pop_back();
    assert_eq!(
        deposit(from, &release, &too_few, &part),
        Error::InvalidShares
    );
    let mut empty = part.clone();
    empty.data = Bytes::new(&world.env);
    assert_eq!(
        deposit(from, &release, &shares, &empty),
        Error::InvalidShares
    );
    let mut long = part.clone();
    long.data = Bytes::from_slice(&world.env, &[1; 2_049]);
    assert_eq!(
        deposit(from, &release, &shares, &long),
        Error::InvalidShares
    );

    // Sealed to a key that its reader does not have, or no longer has.
    let other_key = world.sealed(2);
    assert_eq!(
        deposit(from, &release, &shares, &other_key),
        Error::KeyReplaced
    );
    assert!(world.replace_profile(&world.custodian(1), 2, &PqKey::new(1)));
    assert_eq!(deposit(from, &release, &shares, &part), Error::KeyReplaced);
}

#[test]
fn passing_on_the_same_release_twice_makes_one_deposit() {
    let world = World::accepted();
    let (release, shares, part) = (world.release(1), world.shares(), world.sealed(1));
    let deposit = |release: &Release, shares: &Vec<Share>, part: &Sealed| {
        world
            .client
            .try_deposit(&world.custodian(1), &1, release, shares, part)
    };
    assert_eq!(world.deposit(1), 1);
    let again = deposit(&release, &shares, &part);
    assert_eq!(error!(again), Error::AlreadyDone);

    // Each part counts: a spoiled copy must not keep out the genuine release.
    let mut spoiled_release = release.clone();
    spoiled_release.evidence_hash = BytesN::from_array(&world.env, &[0; 32]);
    let mut spoiled_shares = shares.clone();
    spoiled_shares.pop_front();
    spoiled_shares.push_front(Share {
        commitment: BytesN::from_array(&world.env, &[0; 32]),
        sealed: world.sealed(1),
    });
    let mut spoiled_part = part.clone();
    spoiled_part.data.push_back(0);
    for (i, spoiled) in [
        deposit(&spoiled_release, &shares, &part),
        deposit(&release, &spoiled_shares, &part),
        deposit(&release, &shares, &spoiled_part),
        deposit(&release, &shares, &part),
    ]
    .into_iter()
    .enumerate()
    {
        assert_eq!(spoiled, Ok(Ok(2 + i as u32)));
    }
}

#[test]
fn every_reader_needs_a_profile() {
    let world = World::new();
    let mut terms = world.terms();
    terms.custodians.set(2, Address::generate(&world.env));
    world.client.open(&terms, &FUNDS);
    world.client.accept(&1, &terms);
    let result = world.client.try_deposit(
        &world.custodian(0),
        &1,
        &world.release(1),
        &world.shares(),
        &world.sealed(1),
    );
    assert_eq!(error!(result), Error::NoProfile);
}

#[test]
fn only_custodians_confirm_and_only_once() {
    let world = World::accepted();
    let confirm = |custodian: &Address| world.client.try_confirm(custodian, &1, &1);
    assert_eq!(error!(confirm(&world.custodian(0))), Error::WrongDeposit);
    world.deposit(1);
    assert_eq!(error!(confirm(&world.customer)), Error::NotACustodian);
    // Its deposit was its confirmation.
    assert_eq!(error!(confirm(&world.custodian(0))), Error::AlreadyDone);
    assert!(confirm(&world.custodian(1)).is_ok());
    assert_eq!(error!(confirm(&world.custodian(1))), Error::AlreadyDone);
}

// --- Releases ---

#[test]
fn a_silent_vendor_leads_to_a_release() {
    let world = World::protected();
    let request = || world.client.try_request_release(&1, &1);
    world.wait(30 * DAY);
    assert_eq!(error!(request()), Error::VendorNotOverdue);
    world.wait(1);
    assert!(request().is_ok());
    assert_eq!(world.stage(), Stage::ReleaseRequested);
    assert_eq!(error!(request()), Error::AlreadyDone);

    world.wait(7 * DAY - 1);
    let (custodian, share) = (world.custodian(0), world.share(0));
    let hand_over = || world.client.try_hand_over(&custodian, &1, &1, &share);
    assert_eq!(error!(hand_over()), Error::ReleaseNotOpen);
    world.wait(1);
    assert_eq!(world.stage(), Stage::Released);
    assert!(hand_over().is_ok());
    assert_eq!(world.client.handed_share(&1, &1, &custodian), Some(share));

    let late = world.client.try_check_in(&1);
    assert_eq!(error!(late), Error::AlreadyReleased);
}

#[test]
fn a_check_in_cancels_a_request_and_a_deposit_does_not() {
    let world = World::protected();
    world.wait(31 * DAY);
    world.client.request_release(&1, &1);
    world.wait(6 * DAY);
    world.client.check_in(&1);
    assert_eq!(world.stage(), Stage::Protected);
    world.wait(7 * DAY);
    assert_eq!(world.stage(), Stage::Protected);

    // A build server can go on for a long time after the last person has left.
    world.wait(24 * DAY);
    world.client.request_release(&1, &1);
    world.deposit(2);
    assert_eq!(world.stage(), Stage::ReleaseRequested);
}

#[test]
fn only_a_protected_deposit_is_released() {
    let world = World::accepted();
    world.deposit(1);
    world.wait(31 * DAY);
    let request = |number: u32| error!(world.client.try_request_release(&1, &number));
    let order = |number: u32| error!(world.client.try_order_release(&1, &number));
    assert_eq!(request(1), Error::NotProtected);
    assert_eq!(order(1), Error::NotProtected);
    assert_eq!(request(2), Error::WrongDeposit);
    assert_eq!(order(2), Error::WrongDeposit);
}

#[test]
fn the_arbiter_opens_a_release_at_once() {
    let world = World::protected();
    world.client.order_release(&1, &1);
    assert_eq!(world.env.auths()[0].0, world.arbiter);
    assert_eq!(world.stage(), Stage::Released);
    world.hand_over(0, 1);
}

#[test]
fn the_customer_chooses_the_version() {
    let world = World::protected();
    world.protect(2);
    world.deposit(3);
    let another = |number: u32| world.client.try_request_version(&1, &number);
    assert_eq!(error!(another(2)), Error::ReleaseNotOpen);
    world.client.order_release(&1, &1);

    let too_new = world
        .client
        .try_hand_over(&world.custodian(0), &1, &2, &world.share(0));
    assert_eq!(error!(too_new), Error::WrongDeposit);
    world.hand_over(0, 1);
    world.hand_over(1, 1);

    assert_eq!(error!(another(3)), Error::NotProtected);
    assert!(another(2).is_ok());
    world.hand_over(0, 2);
    let share = |number: u32| world.client.handed_share(&1, &number, &world.custodian(0));
    assert!(share(1).is_some() && share(2).is_some());
}

#[test]
fn custodians_up_to_the_threshold_are_paid_for_a_release() {
    let world = World::released();
    world.hand_over(0, 1);
    world.hand_over(0, 1); // sending it again is allowed but not paid again
    assert_eq!(world.agreement().release_reserve, CUSTODIAN_FEE);
    world.hand_over(2, 1);
    world.hand_over(1, 1);
    assert_eq!(world.agreement().release_reserve, 0);
    // Custodians 0 and 1 were also paid for the deposit.
    assert_eq!(world.balance(&world.custodian(0)), 2 * CUSTODIAN_FEE);
    assert_eq!(world.balance(&world.custodian(2)), CUSTODIAN_FEE);
    assert_eq!(world.balance(&world.custodian(1)), CUSTODIAN_FEE);
}

#[test]
fn a_custodian_gets_nothing_for_a_wrong_share() {
    let world = World::released();
    let hand_over =
        |from: &Address, share: &Bytes| error!(world.client.try_hand_over(from, &1, &1, share));
    let made_up = Bytes::from_slice(&world.env, &[42; 33]);
    let custodian = world.custodian(2);
    assert_eq!(hand_over(&custodian, &made_up), Error::WrongShare);
    // Another custodian's share, which everyone can see once it is handed over.
    assert_eq!(hand_over(&custodian, &world.share(0)), Error::WrongShare);
    assert_eq!(
        hand_over(&world.vendor, &world.share(0)),
        Error::NotACustodian
    );
    assert_eq!(world.balance(&custodian), 0);
    assert_eq!(world.client.handed_share(&1, &1, &custodian), None);
    world.hand_over(2, 1);
    assert_eq!(world.balance(&custodian), CUSTODIAN_FEE);
}

#[test]
fn a_custodian_that_could_not_be_paid_can_try_again() {
    let world = World::released();
    let custodian = world.custodian(2);
    world.freeze(&custodian, true);
    world.hand_over(2, 1);
    assert!(world.client.handed_share(&1, &1, &custodian).is_some());
    assert_eq!(world.agreement().release_reserve, RELEASE_RESERVE);
    world.freeze(&custodian, false);
    world.hand_over(2, 1);
    assert_eq!(world.balance(&custodian), CUSTODIAN_FEE);
}

// --- The end ---

#[test]
fn closing_returns_all_the_money() {
    let world = World::accepted();
    world.deposit(1);
    world.client.close(&1);
    assert_eq!(world.balance(&world.customer), 1_000);
    assert_eq!(world.stage(), Stage::Ended);
    let confirm = world.client.try_confirm(&world.custodian(1), &1, &1);
    assert_eq!(error!(confirm), Error::AgreementEnded);
    let again = world.client.try_close(&1);
    assert_eq!(error!(again), Error::AlreadyDone);
}

#[test]
fn a_proposal_can_be_withdrawn() {
    let world = World::new();
    world.client.open(&world.terms(), &FUNDS);
    world.client.close(&1);
    assert_eq!(world.balance(&world.customer), 1_000);
    let accept = world.client.try_accept(&1, &world.terms());
    assert_eq!(error!(accept), Error::AgreementEnded);
}

#[test]
fn after_a_release_only_the_custodians_fees_stay() {
    let world = World::released();
    assert_eq!(error!(world.client.try_close(&1)), Error::AlreadyReleased);
    assert_eq!(world.client.withdraw(&1), FUNDS - DEPOSIT_COST);
    assert_eq!(world.client.withdraw(&1), 0);
    assert!(world.env.events().all().events().is_empty());
    let contract = &world.client.address;
    assert_eq!(world.balance(contract), RELEASE_RESERVE);
    world.hand_over(0, 1);
    world.hand_over(1, 1);
    assert_eq!(world.balance(contract), 0);
}

#[test]
fn a_released_agreement_can_be_closed_after_its_end_date() {
    let world = World::released();
    world.hand_over(0, 1);
    world.wait(3_650 * DAY);
    assert_eq!(world.stage(), Stage::Released);
    world.client.close(&1);
    assert_eq!(world.balance(&world.client.address), 0);
    assert_eq!(world.stage(), Stage::Ended);
}

#[test]
fn nobody_can_ask_for_a_release_after_the_end_date() {
    let world = World::protected();
    world.wait(3_650 * DAY);
    assert_eq!(world.stage(), Stage::Ended);
    let request = world.client.try_request_release(&1, &1);
    assert_eq!(error!(request), Error::AgreementEnded);
    let order = world.client.try_order_release(&1, &1);
    assert_eq!(error!(order), Error::AgreementEnded);
    world.client.close(&1);
    assert_eq!(world.balance(&world.customer), 1_000 - DEPOSIT_COST);
}

#[test]
fn a_request_made_before_the_end_date_goes_on() {
    let world = World::protected();
    world.wait(3_649 * DAY);
    world.client.request_release(&1, &1);
    world.wait(6 * DAY);
    assert_eq!(world.stage(), Stage::ReleaseRequested);
    world.wait(DAY);
    assert_eq!(world.stage(), Stage::Released);

    let answered = World::protected();
    answered.wait(3_649 * DAY);
    answered.client.request_release(&1, &1);
    answered.wait(6 * DAY);
    answered.client.check_in(&1);
    assert_eq!(answered.stage(), Stage::Ended);
}

#[test]
fn every_party_must_sign_its_own_calls() {
    let world = World::protected();
    let signer = || world.env.auths()[0].0.clone();
    world.client.check_in(&1);
    assert_eq!(signer(), world.vendor);
    world.deposit(2);
    assert_eq!(signer(), world.custodian(0));
    world.confirm(1, 2);
    assert_eq!(signer(), world.custodian(1));
    world.wait(31 * DAY);
    world.client.request_release(&1, &1);
    assert_eq!(signer(), world.customer);
    world.wait(7 * DAY);
    world.client.request_version(&1, &1);
    assert_eq!(signer(), world.customer);
    world.hand_over(2, 1);
    assert_eq!(signer(), world.custodian(2));
}

#[test]
fn a_check_in_keeps_the_protected_deposit_alive() {
    let world = World::protected();
    let ledgers_left = |key: &DataKey| {
        world.env.as_contract(&world.client.address, || {
            world.env.storage().persistent().get_ttl(key)
        })
    };
    let (agreement, deposit) = (DataKey::Agreement(1), DataKey::Deposit(1, 1));
    assert_eq!(ledgers_left(&deposit), TTL_EXTEND_TO);
    let halfway = TTL_EXTEND_TO - TTL_THRESHOLD;
    world.env.ledger().set_sequence_number(halfway + 1);
    assert_eq!(ledgers_left(&deposit), TTL_THRESHOLD - 1);
    world.client.check_in(&1);
    assert_eq!(ledgers_left(&agreement), TTL_EXTEND_TO);
    assert_eq!(ledgers_left(&deposit), TTL_EXTEND_TO);
}

/// The host refused the call, and not the contract with one of its errors.
macro_rules! assert_unsigned {
    ($($call:expr),+ $(,)?) => {
        $(assert!(matches!($call, Err(Err(_))), stringify!($call));)+
    };
}

#[test]
fn nothing_happens_without_a_signature() {
    let world = World::new();
    world.client.open(&world.terms(), &FUNDS);
    world.env.set_auths(&[]);
    let client = &world.client;
    assert_unsigned!(
        client.try_accept(&1, &world.terms()),
        client.try_open(&world.terms(), &0),
        client.try_publish_profile(&world.vendor, &world.profile(1)),
    );
    assert!(!world.replace_profile(&world.customer, 2, &PqKey::new(1)));

    let world = World::protected();
    world.wait(31 * DAY);
    world.env.set_auths(&[]);
    let (client, custodian) = (&world.client, world.custodian(2));
    let (release, shares, part) = (world.release(2), world.shares(), world.sealed(1));
    assert_unsigned!(
        client.try_deposit(&custodian, &1, &release, &shares, &part),
        client.try_confirm(&custodian, &1, &1),
        client.try_fund(&world.customer, &1, &1),
        client.try_check_in(&1),
        client.try_request_release(&1, &1),
        client.try_order_release(&1, &1),
        client.try_withdraw(&1),
        client.try_close(&1),
    );

    let world = World::released();
    world.env.set_auths(&[]);
    let client = &world.client;
    assert_unsigned!(
        client.try_hand_over(&world.custodian(2), &1, &1, &world.share(2)),
        client.try_request_version(&1, &1),
    );
}
