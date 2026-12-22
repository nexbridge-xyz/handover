use soroban_sdk::{contracterror, contracttype, Address, Bytes, BytesN, String, Vec};

/// X-Wing public key: ML-KEM-768 (1184 bytes) followed by X25519 (32 bytes).
pub type EncryptionKey = BytesN<1216>;
/// ML-DSA-65 public key and signature (FIPS 204).
pub type SigningKey = BytesN<1952>;
pub type Signature = BytesN<3309>;

/// Ten years, in seconds.
pub const MAX_PERIOD: u64 = 315_360_000;

/// What others need to know to send something secret to an address.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Profile {
    /// Goes up by one with each change, starting from 1.
    pub revision: u32,
    pub encryption_key: EncryptionKey,
    /// Must sign the next change of this profile.
    pub signing_key: SigningKey,
    /// Where a custodian's service answers. Empty for everyone else.
    pub service: String,
}

/// What has to have built a deposit. The contract only records this: the
/// custodians check it before they confirm, and the customer can check it too.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Origin {
    /// GitHub's number for the vendor's repository. Outsiders cannot look up the
    /// name of a private repository with it.
    pub repository: u64,
    /// The published workflow that builds and seals deposits, at a fixed commit:
    /// `owner/repository/.github/workflows/deposit.yml@<commit>`.
    pub workflow: String,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Terms {
    pub vendor: Address,
    pub customer: Address,
    /// May order a release, for example a law firm.
    pub arbiter: Address,
    pub custodians: Vec<Address>,
    /// How many custodians it takes, together with the customer, to open a deposit.
    pub threshold: u32,
    pub origin: Origin,
    pub token: Address,
    /// Paid to the vendor for a protected deposit, at most once per `fee_every`.
    pub vendor_fee: i128,
    /// Paid to each custodian that counts towards the threshold, for a deposit
    /// that pays the vendor and for a release.
    pub custodian_fee: i128,
    /// The periods are in seconds.
    pub fee_every: u64,
    pub check_in_every: u64,
    /// How long the vendor has to answer a release request.
    pub answer_period: u64,
    /// Unix time in seconds. Nobody can ask for a release from then on.
    pub ends_at: u64,
}

impl Terms {
    /// What a release costs in custodian fees.
    pub(crate) fn release_cost(&self) -> Result<i128, Error> {
        self.custodian_fee
            .checked_mul(self.threshold as i128)
            .ok_or(Error::InvalidAmount)
    }

    pub(crate) fn deposit_cost(&self) -> Result<i128, Error> {
        self.release_cost()?
            .checked_add(self.vendor_fee)
            .ok_or(Error::InvalidAmount)
    }
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Agreement {
    pub terms: Terms,
    pub accepted: bool,
    pub closed: bool,
    /// Money for fees. The customer can take back what is not spent.
    pub funds: i128,
    /// Money for the custodians' fees in a release.
    pub release_reserve: i128,
    /// Unix time in seconds, here and below. 0 means never.
    pub last_paid_at: u64,
    pub last_check_in: u64,
    /// Number of deposits, which is also the number of the latest one.
    pub deposits: u32,
    /// The latest deposit that enough custodians confirmed. 0 means none.
    pub protected: u32,
    /// The deposit that the customer wants. 0 means none.
    pub requested: u32,
    pub requested_at: u64,
    /// The arbiter ordered the release.
    pub ordered: bool,
    /// Custodians that were paid for the release.
    pub paid_for_release: Vec<Address>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Release {
    pub version: String,
    /// SHA-256 of the encrypted source archive.
    pub archive_hash: BytesN<32>,
    /// SHA-256 of the encrypted evidence that the archive builds.
    pub evidence_hash: BytesN<32>,
}

/// Something that only the holder of a key can read.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Sealed {
    /// SHA-256 of the encryption key that it was sealed to.
    pub key_id: BytesN<32>,
    pub data: Bytes,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Share {
    /// SHA-256 of the share. The custodian confirms that it has the share, and the
    /// contract takes no other one from it later.
    pub commitment: BytesN<32>,
    pub sealed: Sealed,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Deposit {
    pub release: Release,
    /// One for each custodian, in the order of the terms.
    pub shares: Vec<Share>,
    /// The part of the key that only the customer holds.
    pub customer_part: Sealed,
    pub confirmed: Vec<Address>,
    pub deposited_at: u64,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Stage {
    /// The vendor has not accepted the terms yet.
    Proposed = 0,
    AwaitingDeposit = 1,
    Protected = 2,
    ReleaseRequested = 3,
    Released = 4,
    /// Closed by the customer, or past its end date.
    Ended = 5,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// There is no agreement with this number.
    NoAgreement = 1,
    /// The vendor has not accepted the terms.
    NotAccepted = 2,
    /// The agreement has ended.
    AgreementEnded = 3,
    /// The release to the customer is already open.
    AlreadyReleased = 4,
    /// The amount is negative, zero or too large.
    InvalidAmount = 5,
    /// Vendor, customer and arbiter must be three different addresses.
    InvalidParties = 6,
    /// There must be 2 to 7 different custodians, none of them the vendor or the customer, and a threshold of at least 2.
    InvalidCustodians = 7,
    /// Periods must be longer than zero and at most ten years, and the end date in the future.
    InvalidPeriod = 8,
    /// A text is missing or longer than 256 bytes.
    InvalidText = 9,
    /// There must be one share for each custodian, and nothing sealed may be longer than 2,048 bytes.
    InvalidShares = 10,
    /// These are not the terms of the agreement.
    DifferentTerms = 11,
    /// This address has not published its keys.
    NoProfile = 12,
    /// A new profile must carry the next revision number.
    WrongRevision = 13,
    /// This was sealed to a key that its reader has since replaced.
    KeyReplaced = 14,
    /// This address is not a custodian of the agreement.
    NotACustodian = 15,
    /// This was already done.
    AlreadyDone = 16,
    /// There is no such deposit, or it is not the one that the customer wants.
    WrongDeposit = 17,
    /// Not enough custodians have confirmed this deposit.
    NotProtected = 18,
    /// The vendor's next check-in is not overdue.
    VendorNotOverdue = 19,
    /// The release is not open.
    ReleaseNotOpen = 20,
    /// This is not the share that the deposit promises.
    WrongShare = 21,
}
